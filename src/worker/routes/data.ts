import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../lib/auth';
import { hasRecentStepUp, logAuthEvent, requireAuth, requireCsrf } from '../lib/auth';
import { apiError, nowIso } from '../lib/http';
import { collectBackup, createEncryptedBackup, restoreBackup, validateBackup } from '../lib/maintenance';

const data = new Hono<AppEnv>();
data.use('*', requireAuth, requireCsrf);

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function downloadHeaders(fileName: string, contentType: string) {
  return {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    'Cache-Control': 'private, no-store'
  };
}

data.get('/export', async (c) => {
  const user = c.get('user');
  if (!hasRecentStepUp(user)) return apiError(c, 403, 'STEP_UP_REQUIRED', '导出全部数据需要重新验证身份');
  const format = c.req.query('format') || 'json';
  const noteId = c.req.query('noteId');
  if (format === 'json') {
    const payload = await collectBackup(c.env.DB);
    await logAuthEvent(c, 'data_exported', true, 'json');
    return new Response(JSON.stringify(payload, null, 2), { headers: downloadHeaders(`cf-notepad-${payload.createdAt.slice(0, 10)}.json`, 'application/json; charset=utf-8') });
  }
  const rows = noteId
    ? await c.env.DB.prepare('SELECT title, content_text, created_at, updated_at FROM notes WHERE id = ? AND deleted_at IS NULL').bind(noteId).all<Record<string, string>>()
    : await c.env.DB.prepare('SELECT title, content_text, created_at, updated_at FROM notes WHERE deleted_at IS NULL ORDER BY updated_at DESC').all<Record<string, string>>();
  if (format === 'markdown') {
    const body = rows.results.map((note) => `# ${note.title || '无标题'}\n\n${note.content_text}\n`).join('\n---\n\n');
    await logAuthEvent(c, 'data_exported', true, 'markdown');
    return new Response(body, { headers: downloadHeaders('cf-notepad.md', 'text/markdown; charset=utf-8') });
  }
  if (format === 'text') {
    const body = rows.results.map((note) => `${note.title || '无标题'}\n${'='.repeat(Math.min(60, note.title.length || 3))}\n\n${note.content_text}`).join('\n\n');
    return new Response(body, { headers: downloadHeaders('cf-notepad.txt', 'text/plain; charset=utf-8') });
  }
  if (format === 'html') {
    const body = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>CF Notepad 导出</title><body>${rows.results.map((note) => `<article><h1>${escapeHtml(note.title || '无标题')}</h1><pre>${escapeHtml(note.content_text)}</pre></article>`).join('<hr>')}</body></html>`;
    return new Response(body, { headers: downloadHeaders('cf-notepad.html', 'text/html; charset=utf-8') });
  }
  return apiError(c, 422, 'INVALID_FORMAT', '不支持的导出格式');
});

data.post('/import', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (validateBackup(body)) {
    const strategy = c.req.query('strategy') || 'merge';
    if (strategy === 'replace') {
      const user = c.get('user');
      if (!hasRecentStepUp(user)) return apiError(c, 403, 'STEP_UP_REQUIRED', '替换全部数据需要重新验证身份');
      await createEncryptedBackup(c.env, 'before_import');
      await restoreBackup(c.env.DB, body);
      await logAuthEvent(c, 'backup_imported', true, 'replace');
      return c.json({ ok: true, imported: body.tables.notes.length });
    }
    const existingIds = new Set((await c.env.DB.prepare('SELECT id FROM notes').all<{ id: string }>()).results.map((row) => row.id));
    let imported = 0;
    for (const source of body.tables.notes) {
      const id = existingIds.has(String(source.id)) ? crypto.randomUUID() : String(source.id);
      const now = nowIso();
      await c.env.DB.prepare(
        `INSERT INTO notes (id, notebook_id, title, content_json, content_text, source, note_date, is_favorite, is_pinned, is_archived, version, created_at, updated_at)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      ).bind(id, source.title ?? '', source.content_json ?? JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] }), source.content_text ?? '',
        source.source ?? 'import', source.note_date ?? null, source.is_favorite ?? 0, source.is_pinned ?? 0, source.is_archived ?? 0, now, now).run();
      await c.env.DB.prepare('INSERT INTO notes_fts (note_id, title, content_text) VALUES (?, ?, ?)').bind(id, source.title ?? '', source.content_text ?? '').run();
      imported += 1;
    }
    return c.json({ ok: true, imported });
  }
  const parsed = z.object({ documents: z.array(z.object({ title: z.string().max(500), content: z.string().max(2_000_000), source: z.string().max(500).optional() })).min(1).max(500) })
    .safeParse(body);
  if (!parsed.success) return apiError(c, 422, 'INVALID_IMPORT', '导入文件格式无效');
  const inbox = await c.env.DB.prepare("SELECT value FROM app_meta WHERE key = 'inbox_id'").first<{ value: string }>();
  let imported = 0;
  for (const document of parsed.data.documents) {
    const id = crypto.randomUUID();
    const now = nowIso();
    const contentJson = JSON.stringify({ type: 'doc', content: document.content.split(/\n{2,}/u).map((text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : undefined })) });
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO notes (id, notebook_id, title, content_json, content_text, source, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)')
        .bind(id, inbox?.value ?? null, document.title, contentJson, document.content, document.source ?? 'import', now, now),
      c.env.DB.prepare('INSERT INTO notes_fts (note_id, title, content_text) VALUES (?, ?, ?)').bind(id, document.title, document.content)
    ]);
    imported += 1;
  }
  return c.json({ ok: true, imported }, 201);
});

data.post('/backup', async (c) => {
  const user = c.get('user');
  if (!hasRecentStepUp(user)) return apiError(c, 403, 'STEP_UP_REQUIRED', '创建完整备份需要重新验证身份');
  const backup = await createEncryptedBackup(c.env, 'manual');
  await logAuthEvent(c, 'backup_created', true);
  return c.json({ backup }, 201);
});

data.get('/backups', async (c) => {
  const rows = await c.env.DB.prepare('SELECT id, object_key, status, byte_size, checksum, error_code, started_at, completed_at FROM backup_runs ORDER BY started_at DESC LIMIT 100').all();
  return c.json({ backups: rows.results });
});

data.post('/restore/validate', async (c) => {
  const payload = await c.req.json().catch(() => null);
  if (!validateBackup(payload)) return apiError(c, 422, 'INVALID_BACKUP', '备份格式或版本无效');
  return c.json({ valid: true, createdAt: payload.createdAt, counts: Object.fromEntries(Object.entries(payload.tables).map(([table, rows]) => [table, rows.length])) });
});

data.post('/restore', async (c) => {
  const user = c.get('user');
  if (!hasRecentStepUp(user)) return apiError(c, 403, 'STEP_UP_REQUIRED', '恢复备份需要重新验证身份');
  const payload = await c.req.json().catch(() => null);
  if (!validateBackup(payload)) return apiError(c, 422, 'INVALID_BACKUP', '备份格式或版本无效');
  await createEncryptedBackup(c.env, 'before_restore');
  await restoreBackup(c.env.DB, payload);
  await logAuthEvent(c, 'backup_restored', true);
  return c.json({ ok: true });
});

data.post('/search/rebuild', async (c) => {
  const rows = await c.env.DB.prepare('SELECT id, title, content_text FROM notes').all<{ id: string; title: string; content_text: string }>();
  const statements = [c.env.DB.prepare('DELETE FROM notes_fts')];
  for (const row of rows.results) statements.push(c.env.DB.prepare('INSERT INTO notes_fts (note_id, title, content_text) VALUES (?, ?, ?)').bind(row.id, row.title, row.content_text));
  await c.env.DB.batch(statements);
  return c.json({ ok: true, indexed: rows.results.length });
});

data.delete('/trash', async (c) => {
  const user = c.get('user');
  if (!hasRecentStepUp(user)) return apiError(c, 403, 'STEP_UP_REQUIRED', '清空回收站需要重新验证身份');
  const objects = await c.env.DB.prepare('SELECT a.object_key FROM attachments a JOIN notes n ON n.id = a.note_id WHERE n.deleted_at IS NOT NULL').all<{ object_key: string }>();
  await Promise.all(objects.results.map((row) => c.env.FILES.delete(row.object_key)));
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM notes_fts WHERE note_id IN (SELECT id FROM notes WHERE deleted_at IS NOT NULL)'),
    c.env.DB.prepare('DELETE FROM notes WHERE deleted_at IS NOT NULL')
  ]);
  await logAuthEvent(c, 'trash_emptied', true);
  return c.json({ ok: true });
});

export default data;

