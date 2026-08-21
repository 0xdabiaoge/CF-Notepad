import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../lib/auth';
import { requireAuth, requireCsrf } from '../lib/auth';
import { bytesToBase64Url } from '../lib/crypto';
import { apiError, nowIso } from '../lib/http';

const attachments = new Hono<AppEnv>();
attachments.use('*', requireAuth, requireCsrf);

const blockedMediaTypes = new Set(['text/html', 'image/svg+xml', 'application/xhtml+xml', 'application/javascript', 'text/javascript']);

function safeFileName(value: string): string {
  return value.replace(/[\r\n"\\/]/gu, '_').slice(0, 240) || 'attachment';
}

attachments.post('/notes/:noteId', async (c) => {
  const noteId = c.req.param('noteId');
  if (!await c.env.DB.prepare('SELECT id FROM notes WHERE id = ? AND deleted_at IS NULL').bind(noteId).first()) {
    return apiError(c, 404, 'NOTE_NOT_FOUND', '笔记不存在');
  }
  const form = await c.req.formData();
  const upload = form.get('file');
  if (!(upload instanceof File)) return apiError(c, 422, 'FILE_REQUIRED', '请选择文件');
  const maxBytes = Number(c.env.MAX_ATTACHMENT_BYTES || '26214400');
  if (upload.size > maxBytes) return apiError(c, 413, 'FILE_TOO_LARGE', `文件不能超过 ${Math.round(maxBytes / 1_048_576)} MB`);
  const mediaType = (upload.type || 'application/octet-stream').toLowerCase();
  if (blockedMediaTypes.has(mediaType)) return apiError(c, 422, 'UNSAFE_FILE_TYPE', '不支持可能执行脚本的文件类型');
  const bytes = await upload.arrayBuffer();
  const sha256 = bytesToBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
  const id = crypto.randomUUID();
  const objectKey = `attachments/${noteId}/${id}`;
  await c.env.FILES.put(objectKey, bytes, { httpMetadata: { contentType: mediaType }, customMetadata: { attachmentId: id } });
  const now = nowIso();
  try {
    await c.env.DB.prepare(
      'INSERT INTO attachments (id, note_id, object_key, file_name, media_type, byte_size, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(id, noteId, objectKey, safeFileName(upload.name), mediaType, upload.size, sha256, now).run();
  } catch (error) {
    await c.env.FILES.delete(objectKey);
    throw error;
  }
  return c.json({ attachment: { id, noteId, fileName: safeFileName(upload.name), mediaType, byteSize: upload.size, sha256, createdAt: now } }, 201);
});

attachments.get('/:id', async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT a.object_key, a.file_name, a.media_type FROM attachments a JOIN notes n ON n.id = a.note_id
     WHERE a.id = ? AND a.deleted_at IS NULL AND n.deleted_at IS NULL`
  ).bind(c.req.param('id')).first<{ object_key: string; file_name: string; media_type: string }>();
  if (!row) return apiError(c, 404, 'ATTACHMENT_NOT_FOUND', '附件不存在');
  const object = await c.env.FILES.get(row.object_key);
  if (!object) return apiError(c, 404, 'ATTACHMENT_NOT_FOUND', '附件文件不存在');
  const disposition = c.req.query('download') === '1' ? 'attachment' : 'inline';
  const headers = new Headers();
  headers.set('Content-Type', blockedMediaTypes.has(row.media_type) ? 'application/octet-stream' : row.media_type);
  headers.set('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(safeFileName(row.file_name))}`);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  if (object.size !== undefined) headers.set('Content-Length', String(object.size));
  return new Response(object.body, { headers });
});

attachments.patch('/:id', async (c) => {
  const parsed = z.object({ fileName: z.string().trim().min(1).max(240) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_FILE_NAME', '文件名无效');
  const result = await c.env.DB.prepare('UPDATE attachments SET file_name = ? WHERE id = ? AND deleted_at IS NULL')
    .bind(safeFileName(parsed.data.fileName), c.req.param('id')).run();
  return result.meta.changes ? c.json({ ok: true }) : apiError(c, 404, 'ATTACHMENT_NOT_FOUND', '附件不存在');
});

attachments.delete('/:id', async (c) => {
  const result = await c.env.DB.prepare('UPDATE attachments SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL')
    .bind(nowIso(), c.req.param('id')).run();
  return result.meta.changes ? c.json({ ok: true }) : apiError(c, 404, 'ATTACHMENT_NOT_FOUND', '附件不存在');
});

attachments.get('/stats/usage', async (c) => {
  const totals = await c.env.DB.prepare(
    `SELECT COUNT(*) file_count, COALESCE(SUM(byte_size), 0) total_bytes FROM attachments WHERE deleted_at IS NULL`
  ).first<{ file_count: number; total_bytes: number }>();
  const types = await c.env.DB.prepare(
    `SELECT CASE WHEN media_type LIKE 'image/%' THEN 'image' WHEN media_type = 'application/pdf' THEN 'pdf' ELSE 'other' END type,
     COUNT(*) count, SUM(byte_size) bytes FROM attachments WHERE deleted_at IS NULL GROUP BY type`
  ).all();
  return c.json({ ...totals, types: types.results });
});

export default attachments;
