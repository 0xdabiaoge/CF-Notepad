import { encryptSecret, sha256 } from './crypto';
import { nowIso } from './http';

const backupColumns: Record<string, string[]> = {
  notebooks: ['id', 'parent_id', 'name', 'color', 'sort_order', 'is_archived', 'created_at', 'updated_at'],
  notes: ['id', 'notebook_id', 'title', 'content_json', 'content_text', 'source', 'note_date', 'is_favorite', 'is_pinned', 'is_archived', 'deleted_at', 'manual_order', 'version', 'created_at', 'updated_at'],
  note_revisions: ['id', 'note_id', 'title', 'content_json', 'content_text', 'note_version', 'source', 'device_summary', 'is_kept', 'created_at'],
  tags: ['id', 'name', 'color', 'created_at', 'updated_at'],
  note_tags: ['note_id', 'tag_id'],
  attachments: ['id', 'note_id', 'object_key', 'file_name', 'media_type', 'byte_size', 'sha256', 'created_at', 'deleted_at'],
  templates: ['id', 'name', 'description', 'content_json', 'notebook_id', 'tag_ids_json', 'is_builtin', 'sort_order', 'created_at', 'updated_at'],
  tasks: ['id', 'note_id', 'block_id', 'text', 'is_completed', 'due_at', 'priority', 'position', 'updated_at'],
  reminders: ['id', 'note_id', 'task_id', 'remind_at', 'repeat_rule', 'status', 'snoozed_until', 'created_at', 'updated_at'],
  saved_views: ['id', 'name', 'filters_json', 'sort_order', 'created_at', 'updated_at'],
  app_settings: ['key', 'value_json', 'updated_at']
};

export interface BackupPayload {
  format: 'cf-notepad-backup';
  version: 1;
  createdAt: string;
  tables: Record<string, Record<string, unknown>[]>;
}

export async function collectBackup(db: D1Database): Promise<BackupPayload> {
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const [table, columns] of Object.entries(backupColumns)) {
    const rows = await db.prepare(`SELECT ${columns.join(', ')} FROM ${table}`).all<Record<string, unknown>>();
    tables[table] = rows.results;
  }
  return { format: 'cf-notepad-backup', version: 1, createdAt: nowIso(), tables };
}

export function validateBackup(value: unknown): value is BackupPayload {
  if (!value || typeof value !== 'object') return false;
  const payload = value as Partial<BackupPayload>;
  if (payload.format !== 'cf-notepad-backup' || payload.version !== 1 || !payload.tables) return false;
  return Object.keys(backupColumns).every((table) => Array.isArray(payload.tables?.[table]));
}

export async function createEncryptedBackup(env: Env, reason = 'scheduled'): Promise<{ id: string; objectKey: string; bytes: number }> {
  const id = crypto.randomUUID();
  const started = nowIso();
  await env.DB.prepare("INSERT INTO backup_runs (id, status, started_at) VALUES (?, 'running', ?)").bind(id, started).run();
  try {
    const payload = await collectBackup(env.DB);
    const encrypted = await encryptSecret(JSON.stringify(payload), env.BACKUP_KEY);
    const envelope = JSON.stringify({ format: 'cf-notepad-encrypted-backup', version: 1, algorithm: 'AES-256-GCM', reason, createdAt: payload.createdAt, ...encrypted });
    const objectKey = `backups/${payload.createdAt.slice(0, 10)}/${id}.json`;
    await env.FILES.put(objectKey, envelope, { httpMetadata: { contentType: 'application/json' } });
    const checksum = await sha256(envelope);
    await env.DB.prepare("UPDATE backup_runs SET object_key = ?, status = 'completed', byte_size = ?, checksum = ?, completed_at = ? WHERE id = ?")
      .bind(objectKey, envelope.length, checksum, nowIso(), id).run();
    return { id, objectKey, bytes: envelope.length };
  } catch (error) {
    await env.DB.prepare("UPDATE backup_runs SET status = 'failed', error_code = ?, completed_at = ? WHERE id = ?")
      .bind(error instanceof Error ? error.name.slice(0, 80) : 'UnknownError', nowIso(), id).run();
    throw error;
  }
}

export async function restoreBackup(db: D1Database, payload: BackupPayload): Promise<void> {
  const deletionOrder = ['reminders', 'tasks', 'note_tags', 'attachments', 'note_revisions', 'notes', 'tags', 'templates', 'saved_views', 'notebooks', 'app_settings'];
  const statements: D1PreparedStatement[] = deletionOrder.map((table) => db.prepare(`DELETE FROM ${table}`));
  statements.push(db.prepare('DELETE FROM notes_fts'));
  const insertionOrder = ['notebooks', 'tags', 'notes', 'note_tags', 'note_revisions', 'attachments', 'templates', 'tasks', 'reminders', 'saved_views', 'app_settings'];
  for (const table of insertionOrder) {
    const columns = backupColumns[table];
    for (const row of payload.tables[table]) {
      statements.push(db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
        .bind(...columns.map((column) => row[column] ?? null)));
    }
  }
  for (const note of payload.tables.notes) {
    statements.push(db.prepare('INSERT INTO notes_fts (note_id, title, content_text) VALUES (?, ?, ?)')
      .bind(note.id, note.title, note.content_text));
  }
  await db.batch(statements);
}

export async function runRetention(env: Env): Promise<void> {
  const trashBefore = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const deletedAttachments = await env.DB.prepare(
    `SELECT a.object_key FROM attachments a JOIN notes n ON n.id = a.note_id
     WHERE n.deleted_at IS NOT NULL AND n.deleted_at < ?`
  ).bind(trashBefore).all<{ object_key: string }>();
  await Promise.all(deletedAttachments.results.map((row) => env.FILES.delete(row.object_key)));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM notes_fts WHERE note_id IN (SELECT id FROM notes WHERE deleted_at IS NOT NULL AND deleted_at < ?)').bind(trashBefore),
    env.DB.prepare('DELETE FROM notes WHERE deleted_at IS NOT NULL AND deleted_at < ?').bind(trashBefore),
    env.DB.prepare("DELETE FROM note_revisions WHERE is_kept = 0 AND created_at < datetime('now', '-365 days')"),
    env.DB.prepare("DELETE FROM note_revisions WHERE is_kept = 0 AND source = 'autosave' AND created_at < datetime('now', '-30 days') AND id NOT IN (SELECT MIN(id) FROM note_revisions GROUP BY note_id, date(created_at))"),
    env.DB.prepare("DELETE FROM sessions WHERE COALESCE(revoked_at, absolute_expires_at) < datetime('now', '-30 days')"),
    env.DB.prepare("DELETE FROM login_challenges WHERE expires_at < datetime('now')"),
    env.DB.prepare("DELETE FROM setup_attempts WHERE expires_at < datetime('now')"),
    env.DB.prepare("DELETE FROM authenticator_changes WHERE expires_at < datetime('now')"),
    env.DB.prepare("DELETE FROM auth_events WHERE created_at < datetime('now', '-365 days')")
  ]);
}

