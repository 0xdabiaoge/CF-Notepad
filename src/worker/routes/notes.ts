import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../lib/auth';
import { hasRecentStepUp, requireAuth, requireCsrf } from '../lib/auth';
import { apiError, deviceNameFromUserAgent, nowIso, userAgent } from '../lib/http';

const notes = new Hono<AppEnv>();
notes.use('*', requireAuth, requireCsrf);

const emptyDocument = { type: 'doc', content: [{ type: 'paragraph' }] };

const noteInput = z.object({
  title: z.string().max(500).default(''),
  content: z.record(z.string(), z.unknown()).default(emptyDocument),
  contentText: z.string().max(2_000_000).default(''),
  notebookId: z.string().uuid().nullable().optional(),
  tagIds: z.array(z.string().uuid()).max(50).default([]),
  source: z.string().max(500).default(''),
  noteDate: z.string().date().nullable().optional(),
  isFavorite: z.boolean().optional(),
  isPinned: z.boolean().optional(),
  isArchived: z.boolean().optional(),
  version: z.number().int().positive().optional(),
  saveSource: z.enum(['autosave', 'manual', 'restore', 'import']).default('autosave'),
  tasks: z.array(z.object({
    id: z.string().min(1).max(100),
    text: z.string().max(2000),
    completed: z.boolean(),
    dueAt: z.string().datetime().nullable().optional(),
    priority: z.enum(['low', 'normal', 'high']).default('normal'),
    position: z.number().int().nonnegative()
  })).max(1000).default([])
});

interface NoteRow extends Record<string, unknown> {
  id: string;
  notebook_id: string | null;
  title: string;
  content_json: string;
  content_text: string;
  source: string;
  note_date: string | null;
  is_favorite: number;
  is_pinned: number;
  is_archived: number;
  deleted_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  attachment_count?: number;
  open_task_count?: number;
}

function mapSummary(row: NoteRow, tags: unknown[] = []) {
  return {
    id: row.id,
    notebookId: row.notebook_id,
    title: row.title,
    excerpt: row.content_text.slice(0, 220),
    isFavorite: Boolean(row.is_favorite),
    isPinned: Boolean(row.is_pinned),
    isArchived: Boolean(row.is_archived),
    deletedAt: row.deleted_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    tags,
    attachmentCount: Number(row.attachment_count ?? 0),
    openTaskCount: Number(row.open_task_count ?? 0)
  };
}

async function tagsForNotes(db: D1Database, noteIds: string[]): Promise<Map<string, unknown[]>> {
  const result = new Map<string, unknown[]>();
  if (!noteIds.length) return result;
  const placeholders = noteIds.map(() => '?').join(',');
  const rows = await db.prepare(
    `SELECT nt.note_id, t.id, t.name, t.color FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
     WHERE nt.note_id IN (${placeholders}) ORDER BY t.name COLLATE NOCASE`
  ).bind(...noteIds).all<{ note_id: string; id: string; name: string; color: string }>();
  for (const row of rows.results) {
    const list = result.get(row.note_id) ?? [];
    list.push({ id: row.id, name: row.name, color: row.color });
    result.set(row.note_id, list);
  }
  return result;
}

async function getNote(db: D1Database, noteId: string) {
  const row = await db.prepare(
    `SELECT n.*,
      (SELECT COUNT(*) FROM attachments a WHERE a.note_id = n.id AND a.deleted_at IS NULL) attachment_count,
      (SELECT COUNT(*) FROM tasks x WHERE x.note_id = n.id AND x.is_completed = 0) open_task_count
     FROM notes n WHERE n.id = ?`
  ).bind(noteId).first<NoteRow>();
  if (!row) return null;
  const tagMap = await tagsForNotes(db, [noteId]);
  const attachments = await db.prepare(
    `SELECT id, note_id, file_name, media_type, byte_size, sha256, created_at FROM attachments
     WHERE note_id = ? AND deleted_at IS NULL ORDER BY created_at`
  ).bind(noteId).all<Record<string, string | number>>();
  return {
    ...mapSummary(row, tagMap.get(noteId) ?? []),
    content: JSON.parse(row.content_json) as Record<string, unknown>,
    contentText: row.content_text,
    source: row.source,
    noteDate: row.note_date,
    attachments: attachments.results.map((item) => ({
      id: item.id, noteId: item.note_id, fileName: item.file_name, mediaType: item.media_type,
      byteSize: item.byte_size, sha256: item.sha256, createdAt: item.created_at
    }))
  };
}

async function replaceFts(db: D1Database, noteId: string, title: string, contentText: string) {
  await db.batch([
    db.prepare('DELETE FROM notes_fts WHERE note_id = ?').bind(noteId),
    db.prepare('INSERT INTO notes_fts (note_id, title, content_text) VALUES (?, ?, ?)').bind(noteId, title, contentText)
  ]);
}

async function replaceTags(db: D1Database, noteId: string, tagIds: string[]) {
  const statements = [db.prepare('DELETE FROM note_tags WHERE note_id = ?').bind(noteId)];
  for (const tagId of [...new Set(tagIds)]) {
    statements.push(db.prepare('INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)').bind(noteId, tagId));
  }
  await db.batch(statements);
}

async function replaceTasks(db: D1Database, noteId: string, taskInputs: z.infer<typeof noteInput>['tasks']) {
  const statements = [db.prepare('DELETE FROM tasks WHERE note_id = ?').bind(noteId)];
  for (const task of taskInputs) {
    statements.push(db.prepare(
      `INSERT INTO tasks (id, note_id, block_id, text, is_completed, due_at, priority, position, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(crypto.randomUUID(), noteId, task.id, task.text, task.completed ? 1 : 0, task.dueAt ?? null, task.priority, task.position, nowIso()));
  }
  await db.batch(statements);
}

notes.get('/', async (c) => {
  const query = c.req.query();
  const page = Math.max(1, Number(query.page || '1'));
  const limit = Math.min(100, Math.max(10, Number(query.limit || '50')));
  const conditions: string[] = [];
  const values: unknown[] = [];
  const view = query.view || 'all';
  if (view === 'trash') conditions.push('n.deleted_at IS NOT NULL');
  else {
    conditions.push('n.deleted_at IS NULL');
    if (view === 'archived') conditions.push('n.is_archived = 1');
    else conditions.push('n.is_archived = 0');
  }
  if (view === 'favorite') conditions.push('n.is_favorite = 1');
  if (view === 'pinned') conditions.push('n.is_pinned = 1');
  if (view === 'daily') conditions.push('n.note_date IS NOT NULL');
  if (query.notebookId) { conditions.push('n.notebook_id = ?'); values.push(query.notebookId); }
  if (query.tagId) { conditions.push('EXISTS (SELECT 1 FROM note_tags fnt WHERE fnt.note_id = n.id AND fnt.tag_id = ?)'); values.push(query.tagId); }
  if (query.hasAttachment === 'true') conditions.push('EXISTS (SELECT 1 FROM attachments fa WHERE fa.note_id = n.id AND fa.deleted_at IS NULL)');
  if (query.q?.trim()) {
    const search = `%${query.q.trim().replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;
    conditions.push("(n.title LIKE ? ESCAPE '\\' OR n.content_text LIKE ? ESCAPE '\\')");
    values.push(search, search);
  }
  const sortMap: Record<string, string> = {
    created: 'n.created_at DESC', title: 'n.title COLLATE NOCASE ASC', manual: 'n.manual_order ASC, n.updated_at DESC'
  };
  const order = sortMap[query.sort] ?? 'n.is_pinned DESC, n.updated_at DESC';
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const total = await c.env.DB.prepare(`SELECT COUNT(*) count FROM notes n ${where}`).bind(...values).first<{ count: number }>();
  const rows = await c.env.DB.prepare(
    `SELECT n.*,
      (SELECT COUNT(*) FROM attachments a WHERE a.note_id = n.id AND a.deleted_at IS NULL) attachment_count,
      (SELECT COUNT(*) FROM tasks x WHERE x.note_id = n.id AND x.is_completed = 0) open_task_count
     FROM notes n ${where} ORDER BY ${order} LIMIT ? OFFSET ?`
  ).bind(...values, limit, (page - 1) * limit).all<NoteRow>();
  const tagMap = await tagsForNotes(c.env.DB, rows.results.map((row) => row.id));
  return c.json({ notes: rows.results.map((row) => mapSummary(row, tagMap.get(row.id) ?? [])), total: total?.count ?? 0, page, limit });
});

notes.post('/', async (c) => {
  const parsed = noteInput.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return apiError(c, 422, 'INVALID_NOTE', '笔记内容无效');
  const inbox = await c.env.DB.prepare("SELECT value FROM app_meta WHERE key = 'inbox_id'").first<{ value: string }>();
  const id = crypto.randomUUID();
  const now = nowIso();
  const notebookId = parsed.data.notebookId === undefined ? inbox?.value ?? null : parsed.data.notebookId;
  await c.env.DB.prepare(
    `INSERT INTO notes (id, notebook_id, title, content_json, content_text, source, note_date, is_favorite, is_pinned, is_archived, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).bind(id, notebookId, parsed.data.title, JSON.stringify(parsed.data.content), parsed.data.contentText, parsed.data.source,
    parsed.data.noteDate ?? null, parsed.data.isFavorite ? 1 : 0, parsed.data.isPinned ? 1 : 0, parsed.data.isArchived ? 1 : 0, now, now).run();
  await Promise.all([
    replaceFts(c.env.DB, id, parsed.data.title, parsed.data.contentText),
    replaceTags(c.env.DB, id, parsed.data.tagIds),
    replaceTasks(c.env.DB, id, parsed.data.tasks)
  ]);
  return c.json({ note: await getNote(c.env.DB, id) }, 201);
});

notes.post('/daily', async (c) => {
  const parsed = z.object({ date: z.string().date(), templateId: z.string().uuid().optional() }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_DATE', '日期无效');
  const existing = await c.env.DB.prepare('SELECT id FROM notes WHERE note_date = ? AND deleted_at IS NULL LIMIT 1')
    .bind(parsed.data.date).first<{ id: string }>();
  if (existing) return c.json({ note: await getNote(c.env.DB, existing.id), created: false });
  let content = emptyDocument;
  let title = parsed.data.date;
  if (parsed.data.templateId) {
    const template = await c.env.DB.prepare('SELECT content_json FROM templates WHERE id = ?').bind(parsed.data.templateId).first<{ content_json: string }>();
    if (template) content = JSON.parse(template.content_json) as typeof emptyDocument;
  }
  const inbox = await c.env.DB.prepare("SELECT value FROM app_meta WHERE key = 'inbox_id'").first<{ value: string }>();
  const id = crypto.randomUUID();
  const now = nowIso();
  await c.env.DB.prepare(
    `INSERT INTO notes (id, notebook_id, title, content_json, content_text, note_date, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', ?, 1, ?, ?)`
  ).bind(id, inbox?.value ?? null, title, JSON.stringify(content), parsed.data.date, now, now).run();
  await replaceFts(c.env.DB, id, title, '');
  return c.json({ note: await getNote(c.env.DB, id), created: true }, 201);
});

notes.post('/bulk', async (c) => {
  const parsed = z.object({
    ids: z.array(z.string().uuid()).min(1).max(200),
    action: z.enum(['trash', 'restore', 'archive', 'unarchive', 'favorite', 'unfavorite', 'move']),
    notebookId: z.string().uuid().nullable().optional()
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_INPUT', '批量操作无效');
  const placeholders = parsed.data.ids.map(() => '?').join(',');
  const now = nowIso();
  const updates: Record<string, [string, unknown]> = {
    trash: ['deleted_at = ?', now], restore: ['deleted_at = ?', null], archive: ['is_archived = ?', 1],
    unarchive: ['is_archived = ?', 0], favorite: ['is_favorite = ?', 1], unfavorite: ['is_favorite = ?', 0],
    move: ['notebook_id = ?', parsed.data.notebookId ?? null]
  };
  const [setSql, value] = updates[parsed.data.action];
  await c.env.DB.prepare(`UPDATE notes SET ${setSql}, updated_at = ? WHERE id IN (${placeholders})`)
    .bind(value, now, ...parsed.data.ids).run();
  return c.json({ ok: true, count: parsed.data.ids.length });
});

notes.get('/:id', async (c) => {
  const note = await getNote(c.env.DB, c.req.param('id'));
  return note ? c.json({ note }) : apiError(c, 404, 'NOTE_NOT_FOUND', '笔记不存在');
});

notes.put('/:id', async (c) => {
  const id = c.req.param('id');
  const parsed = noteInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || parsed.data.version === undefined) return apiError(c, 422, 'INVALID_NOTE', '笔记内容或版本无效');
  const current = await c.env.DB.prepare('SELECT * FROM notes WHERE id = ?').bind(id).first<NoteRow>();
  if (!current) return apiError(c, 404, 'NOTE_NOT_FOUND', '笔记不存在');
  if (current.version !== parsed.data.version) {
    return c.json({ error: { code: 'VERSION_CONFLICT', message: '笔记已在其他位置更新', details: { serverNote: await getNote(c.env.DB, id) } } }, 409);
  }
  const now = nowIso();
  const nextVersion = current.version + 1;
  const contentChanged = current.title !== parsed.data.title || current.content_json !== JSON.stringify(parsed.data.content);
  const statements: D1PreparedStatement[] = [];
  if (contentChanged) {
    statements.push(c.env.DB.prepare(
      `INSERT INTO note_revisions (id, note_id, title, content_json, content_text, note_version, source, device_summary, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ? != 'autosave' OR NOT EXISTS (
         SELECT 1 FROM note_revisions WHERE note_id = ? AND created_at > ?
       )`
    ).bind(crypto.randomUUID(), id, current.title, current.content_json, current.content_text, current.version,
      parsed.data.saveSource, deviceNameFromUserAgent(userAgent(c)), now, parsed.data.saveSource, id, new Date(Date.now() - 300_000).toISOString()));
  }
  statements.push(c.env.DB.prepare(
    `UPDATE notes SET notebook_id = ?, title = ?, content_json = ?, content_text = ?, source = ?, note_date = ?,
      is_favorite = ?, is_pinned = ?, is_archived = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?`
  ).bind(parsed.data.notebookId ?? current.notebook_id, parsed.data.title, JSON.stringify(parsed.data.content), parsed.data.contentText,
    parsed.data.source, parsed.data.noteDate ?? null, parsed.data.isFavorite ? 1 : 0, parsed.data.isPinned ? 1 : 0,
    parsed.data.isArchived ? 1 : 0, nextVersion, now, id, current.version));
  await c.env.DB.batch(statements);
  await Promise.all([
    replaceFts(c.env.DB, id, parsed.data.title, parsed.data.contentText),
    replaceTags(c.env.DB, id, parsed.data.tagIds),
    replaceTasks(c.env.DB, id, parsed.data.tasks)
  ]);
  return c.json({ note: await getNote(c.env.DB, id) });
});

notes.delete('/:id', async (c) => {
  const id = c.req.param('id');
  const result = await c.env.DB.prepare('UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
    .bind(nowIso(), nowIso(), id).run();
  return result.meta.changes ? c.json({ ok: true }) : apiError(c, 404, 'NOTE_NOT_FOUND', '笔记不存在');
});

notes.post('/:id/restore', async (c) => {
  const result = await c.env.DB.prepare('UPDATE notes SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL')
    .bind(nowIso(), c.req.param('id')).run();
  return result.meta.changes ? c.json({ note: await getNote(c.env.DB, c.req.param('id')) }) : apiError(c, 404, 'NOTE_NOT_FOUND', '回收站中没有这篇笔记');
});

notes.delete('/:id/permanent', async (c) => {
  const user = c.get('user');
  if (!hasRecentStepUp(user)) return apiError(c, 403, 'STEP_UP_REQUIRED', '永久删除需要重新验证身份');
  const id = c.req.param('id');
  const objects = await c.env.DB.prepare('SELECT object_key FROM attachments WHERE note_id = ?').bind(id).all<{ object_key: string }>();
  await Promise.all(objects.results.map((item) => c.env.FILES.delete(item.object_key)));
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM notes_fts WHERE note_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM notes WHERE id = ? AND deleted_at IS NOT NULL').bind(id)
  ]);
  return c.json({ ok: true });
});

notes.get('/:id/revisions', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT id, note_version, source, device_summary, is_kept, created_at, title, substr(content_text, 1, 240) excerpt
     FROM note_revisions WHERE note_id = ? ORDER BY created_at DESC LIMIT 200`
  ).bind(c.req.param('id')).all<Record<string, unknown>>();
  return c.json({ revisions: rows.results });
});

notes.get('/:id/revisions/:revisionId', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM note_revisions WHERE id = ? AND note_id = ?')
    .bind(c.req.param('revisionId'), c.req.param('id')).first<Record<string, unknown>>();
  return row ? c.json({ revision: { ...row, content: JSON.parse(row.content_json as string) } }) : apiError(c, 404, 'REVISION_NOT_FOUND', '历史版本不存在');
});

notes.post('/:id/revisions/:revisionId/restore', async (c) => {
  const noteId = c.req.param('id');
  const revision = await c.env.DB.prepare('SELECT * FROM note_revisions WHERE id = ? AND note_id = ?')
    .bind(c.req.param('revisionId'), noteId).first<NoteRow & { note_version: number }>();
  const current = await c.env.DB.prepare('SELECT * FROM notes WHERE id = ?').bind(noteId).first<NoteRow>();
  if (!revision || !current) return apiError(c, 404, 'REVISION_NOT_FOUND', '历史版本不存在');
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(
      'INSERT INTO note_revisions (id, note_id, title, content_json, content_text, note_version, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(crypto.randomUUID(), noteId, current.title, current.content_json, current.content_text, current.version, 'before_restore', now),
    c.env.DB.prepare('UPDATE notes SET title = ?, content_json = ?, content_text = ?, version = version + 1, updated_at = ? WHERE id = ?')
      .bind(revision.title, revision.content_json, revision.content_text, now, noteId)
  ]);
  await replaceFts(c.env.DB, noteId, revision.title, revision.content_text);
  return c.json({ note: await getNote(c.env.DB, noteId) });
});

notes.patch('/:id/revisions/:revisionId', async (c) => {
  const parsed = z.object({ keep: z.boolean() }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_INPUT', '历史版本设置无效');
  await c.env.DB.prepare('UPDATE note_revisions SET is_kept = ? WHERE id = ? AND note_id = ?')
    .bind(parsed.data.keep ? 1 : 0, c.req.param('revisionId'), c.req.param('id')).run();
  return c.json({ ok: true });
});

export { emptyDocument, getNote };
export default notes;

