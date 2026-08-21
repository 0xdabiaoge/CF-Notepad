import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../lib/auth';
import { requireAuth, requireCsrf } from '../lib/auth';
import { apiError, nowIso } from '../lib/http';
import { emptyDocument, getNote } from './notes';

const organize = new Hono<AppEnv>();
organize.use('*', requireAuth, requireCsrf);

organize.get('/notebooks', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT n.*, (SELECT COUNT(*) FROM notes x WHERE x.notebook_id = n.id AND x.deleted_at IS NULL) note_count
     FROM notebooks n ORDER BY n.sort_order, n.name COLLATE NOCASE`
  ).all<Record<string, string | number | null>>();
  return c.json({ notebooks: rows.results.map((row) => ({
    id: row.id, parentId: row.parent_id, name: row.name, color: row.color, sortOrder: row.sort_order,
    isArchived: Boolean(row.is_archived), noteCount: row.note_count, createdAt: row.created_at, updatedAt: row.updated_at
  })) });
});

organize.post('/notebooks', async (c) => {
  const parsed = z.object({
    name: z.string().trim().min(1).max(100),
    parentId: z.string().uuid().nullable().default(null),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/u).default('#64748b')
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_NOTEBOOK', '笔记本信息无效');
  if (parsed.data.parentId) {
    const depth = await c.env.DB.prepare(
      `WITH RECURSIVE parents(id, parent_id, depth) AS (
        SELECT id, parent_id, 1 FROM notebooks WHERE id = ?
        UNION ALL SELECT n.id, n.parent_id, p.depth + 1 FROM notebooks n JOIN parents p ON n.id = p.parent_id
      ) SELECT MAX(depth) depth FROM parents`
    ).bind(parsed.data.parentId).first<{ depth: number }>();
    if (!depth?.depth) return apiError(c, 404, 'PARENT_NOT_FOUND', '上级笔记本不存在');
    if (depth.depth >= 3) return apiError(c, 422, 'MAX_DEPTH', '笔记本最多支持三级');
  }
  const id = crypto.randomUUID();
  const now = nowIso();
  const order = await c.env.DB.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 next_order FROM notebooks WHERE parent_id IS ?')
    .bind(parsed.data.parentId).first<{ next_order: number }>();
  await c.env.DB.prepare(
    'INSERT INTO notebooks (id, parent_id, name, color, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).bind(id, parsed.data.parentId, parsed.data.name, parsed.data.color, order?.next_order ?? 0, now, now).run();
  return c.json({ id, ...parsed.data, sortOrder: order?.next_order ?? 0, isArchived: false, noteCount: 0, createdAt: now, updatedAt: now }, 201);
});

organize.put('/notebooks/:id', async (c) => {
  const id = c.req.param('id');
  const parsed = z.object({ name: z.string().trim().min(1).max(100), color: z.string().regex(/^#[0-9a-fA-F]{6}$/u), parentId: z.string().uuid().nullable(), isArchived: z.boolean(), sortOrder: z.number().int() })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || parsed.data.parentId === id) return apiError(c, 422, 'INVALID_NOTEBOOK', '笔记本信息无效');
  if (parsed.data.parentId) {
    const descendants = await c.env.DB.prepare(
      `WITH RECURSIVE children(id) AS (SELECT id FROM notebooks WHERE parent_id = ? UNION ALL SELECT n.id FROM notebooks n JOIN children c ON n.parent_id = c.id)
       SELECT id FROM children WHERE id = ?`
    ).bind(id, parsed.data.parentId).first();
    if (descendants) return apiError(c, 422, 'CYCLE', '不能把笔记本移动到自己的子目录');
  }
  const result = await c.env.DB.prepare('UPDATE notebooks SET name = ?, color = ?, parent_id = ?, is_archived = ?, sort_order = ?, updated_at = ? WHERE id = ?')
    .bind(parsed.data.name, parsed.data.color, parsed.data.parentId, parsed.data.isArchived ? 1 : 0, parsed.data.sortOrder, nowIso(), id).run();
  return result.meta.changes ? c.json({ ok: true }) : apiError(c, 404, 'NOTEBOOK_NOT_FOUND', '笔记本不存在');
});

organize.delete('/notebooks/:id', async (c) => {
  const id = c.req.param('id');
  const parsed = z.object({ strategy: z.enum(['inbox', 'trash']), recursive: z.boolean().default(false) }).safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return apiError(c, 422, 'INVALID_INPUT', '请选择笔记处理方式');
  const inbox = await c.env.DB.prepare("SELECT value FROM app_meta WHERE key = 'inbox_id'").first<{ value: string }>();
  if (inbox?.value === id) return apiError(c, 422, 'INBOX_PROTECTED', '默认收件箱不能删除');
  const child = await c.env.DB.prepare('SELECT id FROM notebooks WHERE parent_id = ? LIMIT 1').bind(id).first();
  if (child && !parsed.data.recursive) return apiError(c, 409, 'HAS_CHILDREN', '该笔记本包含子笔记本');
  const ids = await c.env.DB.prepare(
    `WITH RECURSIVE tree(id) AS (SELECT id FROM notebooks WHERE id = ? UNION ALL SELECT n.id FROM notebooks n JOIN tree t ON n.parent_id = t.id) SELECT id FROM tree`
  ).bind(id).all<{ id: string }>();
  const placeholders = ids.results.map(() => '?').join(',');
  if (!placeholders) return apiError(c, 404, 'NOTEBOOK_NOT_FOUND', '笔记本不存在');
  if (parsed.data.strategy === 'trash') {
    await c.env.DB.prepare(`UPDATE notes SET deleted_at = ?, updated_at = ? WHERE notebook_id IN (${placeholders})`).bind(nowIso(), nowIso(), ...ids.results.map((item) => item.id)).run();
  } else {
    await c.env.DB.prepare(`UPDATE notes SET notebook_id = ?, updated_at = ? WHERE notebook_id IN (${placeholders})`).bind(inbox?.value ?? null, nowIso(), ...ids.results.map((item) => item.id)).run();
  }
  await c.env.DB.prepare(`DELETE FROM notebooks WHERE id IN (${placeholders})`).bind(...ids.results.map((item) => item.id)).run();
  return c.json({ ok: true });
});

organize.get('/tags', async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT t.*, (SELECT COUNT(*) FROM note_tags nt JOIN notes n ON n.id = nt.note_id WHERE nt.tag_id = t.id AND n.deleted_at IS NULL) note_count FROM tags t ORDER BY t.name COLLATE NOCASE'
  ).all<Record<string, string | number>>();
  return c.json({ tags: rows.results.map((row) => ({ id: row.id, name: row.name, color: row.color, noteCount: row.note_count })) });
});

organize.post('/tags', async (c) => {
  const parsed = z.object({ name: z.string().trim().min(1).max(60), color: z.string().regex(/^#[0-9a-fA-F]{6}$/u).default('#64748b') })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_TAG', '标签信息无效');
  const existing = await c.env.DB.prepare('SELECT id, name, color FROM tags WHERE name = ? COLLATE NOCASE').bind(parsed.data.name).first();
  if (existing) return c.json({ tag: existing });
  const id = crypto.randomUUID();
  const now = nowIso();
  await c.env.DB.prepare('INSERT INTO tags (id, name, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, parsed.data.name, parsed.data.color, now, now).run();
  return c.json({ tag: { id, ...parsed.data, noteCount: 0 } }, 201);
});

organize.put('/tags/:id', async (c) => {
  const parsed = z.object({ name: z.string().trim().min(1).max(60), color: z.string().regex(/^#[0-9a-fA-F]{6}$/u) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_TAG', '标签信息无效');
  try {
    const result = await c.env.DB.prepare('UPDATE tags SET name = ?, color = ?, updated_at = ? WHERE id = ?')
      .bind(parsed.data.name, parsed.data.color, nowIso(), c.req.param('id')).run();
    return result.meta.changes ? c.json({ ok: true }) : apiError(c, 404, 'TAG_NOT_FOUND', '标签不存在');
  } catch {
    return apiError(c, 409, 'TAG_EXISTS', '同名标签已经存在');
  }
});

organize.post('/tags/:id/merge', async (c) => {
  const parsed = z.object({ targetId: z.string().uuid() }).safeParse(await c.req.json().catch(() => null));
  const sourceId = c.req.param('id');
  if (!parsed.success || parsed.data.targetId === sourceId) return apiError(c, 422, 'INVALID_INPUT', '目标标签无效');
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT OR IGNORE INTO note_tags (note_id, tag_id) SELECT note_id, ? FROM note_tags WHERE tag_id = ?').bind(parsed.data.targetId, sourceId),
    c.env.DB.prepare('DELETE FROM tags WHERE id = ?').bind(sourceId)
  ]);
  return c.json({ ok: true });
});

organize.delete('/tags/:id', async (c) => {
  const result = await c.env.DB.prepare('DELETE FROM tags WHERE id = ?').bind(c.req.param('id')).run();
  return result.meta.changes ? c.json({ ok: true }) : apiError(c, 404, 'TAG_NOT_FOUND', '标签不存在');
});

organize.get('/templates', async (c) => {
  const rows = await c.env.DB.prepare('SELECT * FROM templates ORDER BY is_builtin DESC, sort_order, name COLLATE NOCASE').all<Record<string, unknown>>();
  return c.json({ templates: rows.results.map((row) => ({ ...row, content: JSON.parse(row.content_json as string), tagIds: JSON.parse(row.tag_ids_json as string) })) });
});

organize.post('/templates', async (c) => {
  const parsed = z.object({ name: z.string().trim().min(1).max(100), description: z.string().max(500).default(''), content: z.record(z.string(), z.unknown()).default(emptyDocument), notebookId: z.string().uuid().nullable().default(null), tagIds: z.array(z.string().uuid()).max(50).default([]) })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_TEMPLATE', '模板信息无效');
  const id = crypto.randomUUID();
  const now = nowIso();
  await c.env.DB.prepare(
    `INSERT INTO templates (id, name, description, content_json, notebook_id, tag_ids_json, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM templates), ?, ?)`
  ).bind(id, parsed.data.name, parsed.data.description, JSON.stringify(parsed.data.content), parsed.data.notebookId, JSON.stringify(parsed.data.tagIds), now, now).run();
  return c.json({ id, ...parsed.data }, 201);
});

organize.put('/templates/:id', async (c) => {
  const parsed = z.object({ name: z.string().trim().min(1).max(100), description: z.string().max(500), content: z.record(z.string(), z.unknown()), notebookId: z.string().uuid().nullable(), tagIds: z.array(z.string().uuid()).max(50), sortOrder: z.number().int() })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_TEMPLATE', '模板信息无效');
  const result = await c.env.DB.prepare(
    'UPDATE templates SET name = ?, description = ?, content_json = ?, notebook_id = ?, tag_ids_json = ?, sort_order = ?, updated_at = ? WHERE id = ? AND is_builtin = 0'
  ).bind(parsed.data.name, parsed.data.description, JSON.stringify(parsed.data.content), parsed.data.notebookId, JSON.stringify(parsed.data.tagIds), parsed.data.sortOrder, nowIso(), c.req.param('id')).run();
  return result.meta.changes ? c.json({ ok: true }) : apiError(c, 404, 'TEMPLATE_NOT_FOUND', '模板不存在或不可修改');
});

organize.delete('/templates/:id', async (c) => {
  const result = await c.env.DB.prepare('DELETE FROM templates WHERE id = ? AND is_builtin = 0').bind(c.req.param('id')).run();
  return result.meta.changes ? c.json({ ok: true }) : apiError(c, 404, 'TEMPLATE_NOT_FOUND', '模板不存在或不可删除');
});

organize.post('/templates/:id/use', async (c) => {
  const template = await c.env.DB.prepare('SELECT * FROM templates WHERE id = ?').bind(c.req.param('id')).first<Record<string, string>>();
  if (!template) return apiError(c, 404, 'TEMPLATE_NOT_FOUND', '模板不存在');
  const id = crypto.randomUUID();
  const now = nowIso();
  const inbox = await c.env.DB.prepare("SELECT value FROM app_meta WHERE key = 'inbox_id'").first<{ value: string }>();
  await c.env.DB.prepare(
    `INSERT INTO notes (id, notebook_id, title, content_json, content_text, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', 1, ?, ?)`
  ).bind(id, template.notebook_id || inbox?.value || null, template.name, template.content_json, now, now).run();
  const tagIds = JSON.parse(template.tag_ids_json || '[]') as string[];
  if (tagIds.length) await c.env.DB.batch(tagIds.map((tagId) => c.env.DB.prepare('INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)').bind(id, tagId)));
  await c.env.DB.prepare('INSERT INTO notes_fts (note_id, title, content_text) VALUES (?, ?, ?)').bind(id, template.name, '').run();
  return c.json({ note: await getNote(c.env.DB, id) }, 201);
});

organize.get('/tasks', async (c) => {
  const filter = c.req.query('filter') || 'open';
  const now = nowIso();
  const conditions = ['n.deleted_at IS NULL'];
  const values: unknown[] = [];
  if (filter === 'completed') conditions.push('t.is_completed = 1');
  else conditions.push('t.is_completed = 0');
  if (filter === 'today') { conditions.push("date(t.due_at) = date(?)"); values.push(now); }
  if (filter === 'overdue') { conditions.push('t.due_at < ?'); values.push(now); }
  if (filter === 'upcoming') { conditions.push("t.due_at >= ? AND t.due_at < datetime(?, '+7 days')"); values.push(now, now); }
  if (filter === 'undated') conditions.push('t.due_at IS NULL');
  const rows = await c.env.DB.prepare(
    `SELECT t.*, n.title note_title FROM tasks t JOIN notes n ON n.id = t.note_id
     WHERE ${conditions.join(' AND ')} ORDER BY t.is_completed, CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, t.due_at, t.position LIMIT 500`
  ).bind(...values).all<Record<string, unknown>>();
  return c.json({ tasks: rows.results.map((row) => ({ ...row, is_completed: Boolean(row.is_completed) })) });
});

organize.patch('/tasks/:id', async (c) => {
  const parsed = z.object({ completed: z.boolean().optional(), dueAt: z.string().datetime().nullable().optional(), priority: z.enum(['low', 'normal', 'high']).optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_TASK', '待办信息无效');
  const current = await c.env.DB.prepare('SELECT * FROM tasks WHERE id = ?').bind(c.req.param('id')).first<Record<string, unknown>>();
  if (!current) return apiError(c, 404, 'TASK_NOT_FOUND', '待办不存在');
  await c.env.DB.prepare('UPDATE tasks SET is_completed = ?, due_at = ?, priority = ?, updated_at = ? WHERE id = ?')
    .bind(parsed.data.completed === undefined ? current.is_completed : parsed.data.completed ? 1 : 0,
      parsed.data.dueAt === undefined ? current.due_at : parsed.data.dueAt,
      parsed.data.priority ?? current.priority, nowIso(), c.req.param('id')).run();
  return c.json({ ok: true });
});

organize.get('/reminders', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT r.*, n.title note_title, t.text task_text FROM reminders r
     LEFT JOIN notes n ON n.id = r.note_id LEFT JOIN tasks t ON t.id = r.task_id
     WHERE r.status != 'cancelled' ORDER BY COALESCE(r.snoozed_until, r.remind_at) LIMIT 300`
  ).all<Record<string, unknown>>();
  return c.json({ reminders: rows.results });
});

organize.post('/reminders', async (c) => {
  const parsed = z.object({ noteId: z.string().uuid().nullable().default(null), taskId: z.string().uuid().nullable().default(null), remindAt: z.string().datetime(), repeatRule: z.string().max(200).nullable().default(null) })
    .refine((value) => value.noteId || value.taskId).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_REMINDER', '提醒信息无效');
  const id = crypto.randomUUID();
  const now = nowIso();
  await c.env.DB.prepare(
    'INSERT INTO reminders (id, note_id, task_id, remind_at, repeat_rule, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(id, parsed.data.noteId, parsed.data.taskId, parsed.data.remindAt, parsed.data.repeatRule, 'pending', now, now).run();
  return c.json({ id, ...parsed.data, status: 'pending', createdAt: now }, 201);
});

organize.patch('/reminders/:id', async (c) => {
  const parsed = z.object({ action: z.enum(['complete', 'cancel', 'snooze']), snoozedUntil: z.string().datetime().optional() }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || (parsed.data.action === 'snooze' && !parsed.data.snoozedUntil)) return apiError(c, 422, 'INVALID_REMINDER', '提醒操作无效');
  const status = parsed.data.action === 'complete' ? 'completed' : parsed.data.action === 'cancel' ? 'cancelled' : 'pending';
  await c.env.DB.prepare('UPDATE reminders SET status = ?, snoozed_until = ?, updated_at = ? WHERE id = ?')
    .bind(status, parsed.data.action === 'snooze' ? parsed.data.snoozedUntil : null, nowIso(), c.req.param('id')).run();
  return c.json({ ok: true });
});

organize.get('/saved-views', async (c) => {
  const rows = await c.env.DB.prepare('SELECT * FROM saved_views ORDER BY sort_order, name COLLATE NOCASE').all<Record<string, unknown>>();
  return c.json({ views: rows.results.map((row) => ({ ...row, filters: JSON.parse(row.filters_json as string) })) });
});

organize.post('/saved-views', async (c) => {
  const parsed = z.object({ name: z.string().trim().min(1).max(100), filters: z.record(z.string(), z.unknown()) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_VIEW', '智能视图无效');
  const id = crypto.randomUUID();
  const now = nowIso();
  await c.env.DB.prepare("INSERT INTO saved_views (id, name, filters_json, sort_order, created_at, updated_at) VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM saved_views), ?, ?)")
    .bind(id, parsed.data.name, JSON.stringify(parsed.data.filters), now, now).run();
  return c.json({ id, ...parsed.data }, 201);
});

organize.delete('/saved-views/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM saved_views WHERE id = ?').bind(c.req.param('id')).run();
  return c.json({ ok: true });
});

organize.get('/settings', async (c) => {
  const rows = await c.env.DB.prepare('SELECT key, value_json FROM app_settings').all<{ key: string; value_json: string }>();
  return c.json({ settings: Object.fromEntries(rows.results.map((row) => [row.key, JSON.parse(row.value_json)])) });
});

organize.put('/settings/:key', async (c) => {
  const key = c.req.param('key');
  if (!['preferences', 'editor', 'daily', 'retention'].includes(key)) return apiError(c, 422, 'INVALID_SETTING', '设置项无效');
  const value = await c.req.json().catch(() => null);
  if (!value || typeof value !== 'object') return apiError(c, 422, 'INVALID_SETTING', '设置内容无效');
  await c.env.DB.prepare(
    'INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at'
  ).bind(key, JSON.stringify(value), nowIso()).run();
  return c.json({ ok: true });
});

export default organize;

