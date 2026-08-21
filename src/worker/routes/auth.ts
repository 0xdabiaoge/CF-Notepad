import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import * as OTPAuth from 'otpauth';
import { z } from 'zod';
import type { AppEnv } from '../lib/auth';
import {
  checkRateLimit,
  createSession,
  deviceCookieName,
  hasRecentStepUp,
  logAuthEvent,
  readSession,
  requireAuth,
  requireCsrf,
  sessionCookieName
} from '../lib/auth';
import {
  constantTimeStringEqual,
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  hashPassword,
  randomToken,
  sha256,
  verifyPassword
} from '../lib/crypto';
import { addDays, addMinutes, apiError, clientIp, deviceNameFromUserAgent, nowIso, userAgent } from '../lib/http';

const auth = new Hono<AppEnv>();

const credentialsSchema = z.object({
  username: z.string().trim().min(3).max(64),
  password: z.string().min(12).max(256)
});

const setupStartSchema = credentialsSchema.extend({ setupSecret: z.string().min(16).max(512) });
const otpSchema = z.string().regex(/^\d{6}$/u);

function totpFor(secret: string, username: string) {
  return new OTPAuth.TOTP({
    issuer: 'CF Notepad',
    label: username,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret)
  });
}

function totpCounter(secret: string, username: string, token: string): number | null {
  const delta = totpFor(secret, username).validate({ token, window: 1 });
  return delta === null ? null : OTPAuth.TOTP.counter() + delta;
}

async function verifyTotp(secret: string, username: string, token: string): Promise<boolean> {
  return totpCounter(secret, username, token) !== null;
}

async function authenticatorSecret(env: Env, userId: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT secret_cipher, secret_iv FROM authenticators WHERE user_id = ?')
    .bind(userId).first<{ secret_cipher: string; secret_iv: string }>();
  return row ? decryptSecret(row.secret_cipher, row.secret_iv, env.ENCRYPTION_KEY) : null;
}

async function consumeUserTotp(env: Env, userId: string, username: string, token: string): Promise<boolean> {
  const secret = await authenticatorSecret(env, userId);
  if (!secret) return false;
  const counter = totpCounter(secret, username, token);
  if (counter === null) return false;
  const result = await env.DB.prepare(
    'UPDATE authenticators SET last_used_counter = ? WHERE user_id = ? AND (last_used_counter IS NULL OR last_used_counter < ?)'
  ).bind(counter, userId, counter).run();
  return result.meta.changes === 1;
}

async function replaceRecoveryCodes(env: Env, userId: string): Promise<string[]> {
  const codes = generateRecoveryCodes();
  const now = nowIso();
  const statements = [env.DB.prepare('DELETE FROM recovery_codes WHERE user_id = ?').bind(userId)];
  for (const code of codes) {
    statements.push(env.DB.prepare('INSERT INTO recovery_codes (id, user_id, code_hash, created_at) VALUES (?, ?, ?, ?)')
      .bind(crypto.randomUUID(), userId, await sha256(code.replaceAll('-', '').toUpperCase()), now));
  }
  await env.DB.batch(statements);
  return codes;
}

async function createTrustedDevice(c: Parameters<typeof createSession>[0], userId: string, requestedName?: string) {
  const rawToken = randomToken();
  const tokenHash = await sha256(rawToken);
  const now = new Date();
  const days = Number(c.env.TRUSTED_DEVICE_DAYS || '90');
  const agent = userAgent(c);
  const name = (requestedName?.trim() || deviceNameFromUserAgent(agent)).slice(0, 80);
  await c.env.DB.prepare(
    `INSERT INTO trusted_devices (token_hash, user_id, name, user_agent, ip_prefix, created_at, last_used_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(tokenHash, userId, name, agent, clientIp(c), now.toISOString(), now.toISOString(), addDays(now, days)).run();
  setCookie(c, deviceCookieName(c.env), rawToken, {
    httpOnly: true,
    secure: c.env.ENVIRONMENT !== 'development',
    sameSite: 'Strict',
    path: '/',
    maxAge: days * 86_400
  });
  return tokenHash;
}

auth.get('/status', async (c) => {
  const initialized = Boolean(await c.env.DB.prepare("SELECT value FROM app_meta WHERE key = 'initialized'").first());
  const session = initialized ? await readSession(c) : null;
  return c.json({ initialized, authenticated: Boolean(session), user: session ? { id: session.id, username: session.username, csrfToken: session.csrfToken } : null });
});

auth.post('/setup/start', async (c) => {
  if (!(await checkRateLimit(c, 'setup', 5, 30))) return apiError(c, 429, 'RATE_LIMITED', '尝试次数过多，请稍后再试');
  if (await c.env.DB.prepare("SELECT value FROM app_meta WHERE key = 'initialized'").first()) {
    return apiError(c, 409, 'ALREADY_INITIALIZED', '系统已经完成初始化');
  }
  const parsed = setupStartSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_INPUT', '账号至少3个字符，密码至少12个字符');
  if (!(await constantTimeStringEqual(parsed.data.setupSecret, c.env.SETUP_SECRET))) {
    await logAuthEvent(c, 'setup_secret_failed', false);
    return apiError(c, 403, 'SETUP_DENIED', '初始化凭证无效');
  }
  const token = randomToken();
  const tokenHash = await sha256(token);
  const secret = new OTPAuth.Secret({ size: 20 }).base32;
  const encrypted = await encryptSecret(secret, c.env.ENCRYPTION_KEY);
  const passwordHash = await hashPassword(parsed.data.password);
  const now = new Date();
  await c.env.DB.prepare('DELETE FROM setup_attempts').run();
  await c.env.DB.prepare(
    `INSERT INTO setup_attempts (token_hash, username, password_hash, secret_cipher, secret_iv, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(tokenHash, parsed.data.username, passwordHash, encrypted.cipher, encrypted.iv, addMinutes(now, 10), now.toISOString()).run();
  const uri = totpFor(secret, parsed.data.username).toString();
  return c.json({ setupToken: token, totpSecret: secret, otpauthUri: uri, expiresAt: addMinutes(now, 10) });
});

auth.post('/setup/complete', async (c) => {
  const parsed = z.object({ setupToken: z.string().min(32), code: otpSchema }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_INPUT', '请输入6位验证码');
  if (await c.env.DB.prepare("SELECT value FROM app_meta WHERE key = 'initialized'").first()) {
    return apiError(c, 409, 'ALREADY_INITIALIZED', '系统已经完成初始化');
  }
  const tokenHash = await sha256(parsed.data.setupToken);
  const attempt = await c.env.DB.prepare('SELECT * FROM setup_attempts WHERE token_hash = ? AND expires_at > ?')
    .bind(tokenHash, nowIso()).first<{ username: string; password_hash: string; secret_cipher: string; secret_iv: string }>();
  if (!attempt) return apiError(c, 410, 'SETUP_EXPIRED', '初始化会话已过期，请重新开始');
  const secret = await decryptSecret(attempt.secret_cipher, attempt.secret_iv, c.env.ENCRYPTION_KEY);
  const setupCounter = totpCounter(secret, attempt.username, parsed.data.code);
  if (setupCounter === null) {
    await logAuthEvent(c, 'setup_totp_failed', false);
    return apiError(c, 401, 'INVALID_TOTP', '验证码不正确');
  }
  const userId = crypto.randomUUID();
  const authenticatorId = crypto.randomUUID();
  const inboxId = crypto.randomUUID();
  const now = nowIso();
  const codes = generateRecoveryCodes();
  const deviceRaw = randomToken();
  const deviceHash = await sha256(deviceRaw);
  const sessionRaw = randomToken();
  const sessionHash = await sha256(sessionRaw);
  const csrfToken = randomToken();
  const deviceDays = Number(c.env.TRUSTED_DEVICE_DAYS || '90');
  const sessionIdleDays = Number(c.env.SESSION_IDLE_DAYS || '7');
  const sessionAbsoluteDays = Number(c.env.SESSION_ABSOLUTE_DAYS || '30');
  const agent = userAgent(c);
  const ip = clientIp(c);
  const builtInTemplates = [
    ['空白笔记', '从一张干净的页面开始', JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] })],
    ['每日记录', '记录今天发生的事情', JSON.stringify({ type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '今天的重点' }] }, { type: 'paragraph' }, { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '随手记录' }] }, { type: 'paragraph' }] })],
    ['会议记录', '整理一次重要谈话', JSON.stringify({ type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '参与者与时间' }] }, { type: 'paragraph' }, { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '讨论内容' }] }, { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph' }] }] }, { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '下一步' }] }, { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph' }] }] }] })],
    ['项目记录', '持续跟踪一个个人项目', JSON.stringify({ type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '目标' }] }, { type: 'paragraph' }, { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '进展' }] }, { type: 'paragraph' }, { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '待办' }] }, { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph' }] }] }] })],
    ['读书笔记', '沉淀一本书的观点', JSON.stringify({ type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '书名与作者' }] }, { type: 'paragraph' }, { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '核心观点' }] }, { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph' }] }] }, { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '我的思考' }] }, { type: 'paragraph' }] })],
    ['待办清单', '把想法变成可执行事项', JSON.stringify({ type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '待办事项' }] }, { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph' }] }, { type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph' }] }] }] })]
  ];
  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare('INSERT INTO users (id, username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(userId, attempt.username, attempt.password_hash, now, now),
    c.env.DB.prepare('INSERT INTO authenticators (id, user_id, secret_cipher, secret_iv, label, created_at, updated_at, last_used_counter) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(authenticatorId, userId, attempt.secret_cipher, attempt.secret_iv, attempt.username, now, now, setupCounter),
    c.env.DB.prepare('INSERT INTO notebooks (id, name, color, sort_order, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)')
      .bind(inboxId, '收件箱', '#2563eb', now, now),
    c.env.DB.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES ('initialized', 'true', ?)").bind(now),
    c.env.DB.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES ('inbox_id', ?, ?)").bind(inboxId, now),
    c.env.DB.prepare("INSERT INTO app_settings (key, value_json, updated_at) VALUES ('preferences', ?, ?)")
      .bind(JSON.stringify({ theme: 'system', timezone: 'Asia/Shanghai', listDensity: 'standard', autoSaveMs: 800 }), now),
    c.env.DB.prepare(
      `INSERT INTO trusted_devices (token_hash, user_id, name, user_agent, ip_prefix, created_at, last_used_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(deviceHash, userId, deviceNameFromUserAgent(agent), agent, ip, now, now, addDays(new Date(now), deviceDays)),
    c.env.DB.prepare(
      `INSERT INTO sessions (token_hash, user_id, csrf_token, user_agent, ip_prefix, created_at, last_seen_at, idle_expires_at, absolute_expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(sessionHash, userId, csrfToken, agent, ip, now, now, addDays(new Date(now), sessionIdleDays), addDays(new Date(now), sessionAbsoluteDays)),
    c.env.DB.prepare('DELETE FROM setup_attempts')
  ];
  for (const [templateName, description, contentJson] of builtInTemplates) {
    statements.push(c.env.DB.prepare(
      `INSERT INTO templates (id, name, description, content_json, tag_ids_json, is_builtin, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, '[]', 1, ?, ?, ?)`
    ).bind(crypto.randomUUID(), templateName, description, contentJson, statements.length, now, now));
  }
  for (const code of codes) {
    statements.push(c.env.DB.prepare('INSERT INTO recovery_codes (id, user_id, code_hash, created_at) VALUES (?, ?, ?, ?)')
      .bind(crypto.randomUUID(), userId, await sha256(code.replaceAll('-', '').toUpperCase()), now));
  }
  await c.env.DB.batch(statements);
  setCookie(c, deviceCookieName(c.env), deviceRaw, { httpOnly: true, secure: c.env.ENVIRONMENT !== 'development', sameSite: 'Strict', path: '/', maxAge: deviceDays * 86_400 });
  setCookie(c, sessionCookieName(c.env), sessionRaw, { httpOnly: true, secure: c.env.ENVIRONMENT !== 'development', sameSite: 'Strict', path: '/', maxAge: sessionAbsoluteDays * 86_400 });
  await logAuthEvent(c, 'setup_completed', true);
  return c.json({ recoveryCodes: codes, user: { id: userId, username: attempt.username, csrfToken } }, 201);
});

auth.post('/login', async (c) => {
  if (!(await checkRateLimit(c, 'login', 8, 15))) return apiError(c, 429, 'RATE_LIMITED', '登录尝试过多，请稍后再试');
  const parsed = credentialsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 401, 'INVALID_CREDENTIALS', '账号或密码不正确');
  const user = await c.env.DB.prepare('SELECT id, username, password_hash FROM users WHERE username = ? COLLATE NOCASE')
    .bind(parsed.data.username).first<{ id: string; username: string; password_hash: string }>();
  if (!user || !(await verifyPassword(user.password_hash, parsed.data.password))) {
    await logAuthEvent(c, 'login_password_failed', false);
    return apiError(c, 401, 'INVALID_CREDENTIALS', '账号或密码不正确');
  }
  const deviceRaw = getCookie(c, deviceCookieName(c.env));
  const deviceHash = deviceRaw ? await sha256(deviceRaw) : null;
  const device = deviceHash ? await c.env.DB.prepare(
    'SELECT token_hash FROM trusted_devices WHERE token_hash = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?'
  ).bind(deviceHash, user.id, nowIso()).first<{ token_hash: string }>() : null;
  if (device) {
    const now = new Date();
    await c.env.DB.prepare('UPDATE trusted_devices SET last_used_at = ?, expires_at = ?, ip_prefix = ? WHERE token_hash = ?')
      .bind(now.toISOString(), addDays(now, Number(c.env.TRUSTED_DEVICE_DAYS || '90')), clientIp(c), device.token_hash).run();
    const session = await createSession(c, user.id);
    await logAuthEvent(c, 'login_trusted_device', true);
    return c.json({ requiresTotp: false, user: { id: user.id, username: user.username, csrfToken: session.csrfToken } });
  }
  const challenge = randomToken();
  await c.env.DB.prepare(
    'INSERT INTO login_challenges (token_hash, user_id, attempts, expires_at, created_at) VALUES (?, ?, 0, ?, ?)'
  ).bind(await sha256(challenge), user.id, addMinutes(new Date(), 5), nowIso()).run();
  return c.json({ requiresTotp: true, challenge, expiresIn: 300 });
});

auth.post('/login/totp', async (c) => {
  if (!(await checkRateLimit(c, 'totp', 8, 15))) return apiError(c, 429, 'RATE_LIMITED', '验证尝试过多，请稍后再试');
  const parsed = z.object({ challenge: z.string().min(32), code: otpSchema, deviceName: z.string().max(80).optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_INPUT', '请输入6位验证码');
  const challengeHash = await sha256(parsed.data.challenge);
  const row = await c.env.DB.prepare(
    `SELECT lc.user_id, lc.attempts, u.username FROM login_challenges lc JOIN users u ON u.id = lc.user_id
     WHERE lc.token_hash = ? AND lc.expires_at > ?`
  ).bind(challengeHash, nowIso()).first<{ user_id: string; attempts: number; username: string }>();
  if (!row || row.attempts >= 5) return apiError(c, 401, 'CHALLENGE_EXPIRED', '登录验证已过期，请重新登录');
  if (!(await consumeUserTotp(c.env, row.user_id, row.username, parsed.data.code))) {
    await c.env.DB.prepare('UPDATE login_challenges SET attempts = attempts + 1 WHERE token_hash = ?').bind(challengeHash).run();
    await logAuthEvent(c, 'login_totp_failed', false);
    return apiError(c, 401, 'INVALID_TOTP', '验证码不正确');
  }
  await c.env.DB.prepare('DELETE FROM login_challenges WHERE token_hash = ?').bind(challengeHash).run();
  await createTrustedDevice(c, row.user_id, parsed.data.deviceName);
  const session = await createSession(c, row.user_id);
  await logAuthEvent(c, 'login_new_device', true);
  return c.json({ user: { id: row.user_id, username: row.username, csrfToken: session.csrfToken } });
});

auth.use('/secure/*', requireAuth, requireCsrf);

auth.get('/secure/session', (c) => {
  const user = c.get('user');
  return c.json({ user: { id: user.id, username: user.username, csrfToken: user.csrfToken }, stepUpValid: hasRecentStepUp(user) });
});

auth.post('/secure/logout', async (c) => {
  const user = c.get('user');
  const body: { forgetDevice?: boolean } = await c.req.json<{ forgetDevice?: boolean }>().catch(() => ({}));
  await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ?').bind(nowIso(), user.sessionHash).run();
  if (body.forgetDevice) {
    const raw = getCookie(c, deviceCookieName(c.env));
    if (raw) await c.env.DB.prepare('UPDATE trusted_devices SET revoked_at = ? WHERE token_hash = ?').bind(nowIso(), await sha256(raw)).run();
    deleteCookie(c, deviceCookieName(c.env), { path: '/' });
  }
  deleteCookie(c, sessionCookieName(c.env), { path: '/' });
  return c.json({ ok: true });
});

auth.post('/secure/reauth', async (c) => {
  const user = c.get('user');
  const parsed = z.object({ password: z.string().min(1), code: z.string().min(6).max(32) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_INPUT', '请输入密码和验证码');
  const account = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first<{ password_hash: string }>();
  if (!account || !(await verifyPassword(account.password_hash, parsed.data.password))) {
    await logAuthEvent(c, 'step_up_failed', false, 'password');
    return apiError(c, 401, 'INVALID_CREDENTIALS', '验证失败');
  }
  const compactCode = parsed.data.code.replaceAll('-', '').toUpperCase();
  let valid = false;
  if (/^\d{6}$/u.test(compactCode)) {
    valid = await consumeUserTotp(c.env, user.id, user.username, compactCode);
  } else {
    const codeHash = await sha256(compactCode);
    const recovery = await c.env.DB.prepare('SELECT id FROM recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL')
      .bind(user.id, codeHash).first<{ id: string }>();
    if (recovery) {
      valid = true;
      await c.env.DB.prepare('UPDATE recovery_codes SET used_at = ? WHERE id = ?').bind(nowIso(), recovery.id).run();
      await logAuthEvent(c, 'recovery_code_used', true);
    }
  }
  if (!valid) {
    await logAuthEvent(c, 'step_up_failed', false, 'otp');
    return apiError(c, 401, 'INVALID_TOTP', '验证失败');
  }
  const now = nowIso();
  await c.env.DB.prepare('UPDATE sessions SET step_up_at = ? WHERE token_hash = ?').bind(now, user.sessionHash).run();
  await logAuthEvent(c, 'step_up_completed', true);
  return c.json({ ok: true, validUntil: addMinutes(new Date(), 10) });
});

auth.get('/secure/devices', async (c) => {
  const user = c.get('user');
  const currentRaw = getCookie(c, deviceCookieName(c.env));
  const currentHash = currentRaw ? await sha256(currentRaw) : '';
  const rows = await c.env.DB.prepare(
    `SELECT token_hash, name, user_agent, ip_prefix, created_at, last_used_at, expires_at
     FROM trusted_devices WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_used_at DESC`
  ).bind(user.id, nowIso()).all<Record<string, string>>();
  return c.json({ devices: rows.results.map((row) => ({
    tokenHash: row.token_hash, name: row.name, userAgent: row.user_agent, ipPrefix: row.ip_prefix,
    createdAt: row.created_at, lastUsedAt: row.last_used_at, expiresAt: row.expires_at, current: row.token_hash === currentHash
  })) });
});

auth.delete('/secure/devices/:tokenHash', async (c) => {
  const user = c.get('user');
  if (!hasRecentStepUp(user)) return apiError(c, 403, 'STEP_UP_REQUIRED', '此操作需要重新验证身份');
  const tokenHash = c.req.param('tokenHash');
  await c.env.DB.prepare('UPDATE trusted_devices SET revoked_at = ? WHERE token_hash = ? AND user_id = ?')
    .bind(nowIso(), tokenHash, user.id).run();
  const currentRaw = getCookie(c, deviceCookieName(c.env));
  if (currentRaw && await sha256(currentRaw) === tokenHash) deleteCookie(c, deviceCookieName(c.env), { path: '/' });
  await logAuthEvent(c, 'trusted_device_revoked', true);
  return c.json({ ok: true });
});

auth.get('/secure/sessions', async (c) => {
  const user = c.get('user');
  const rows = await c.env.DB.prepare(
    `SELECT token_hash, user_agent, ip_prefix, created_at, last_seen_at, absolute_expires_at
     FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND absolute_expires_at > ? ORDER BY last_seen_at DESC`
  ).bind(user.id, nowIso()).all<Record<string, string>>();
  return c.json({ sessions: rows.results.map((row) => ({ ...row, current: row.token_hash === user.sessionHash })) });
});

auth.post('/secure/sessions/revoke-others', async (c) => {
  const user = c.get('user');
  if (!hasRecentStepUp(user)) return apiError(c, 403, 'STEP_UP_REQUIRED', '此操作需要重新验证身份');
  await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND token_hash != ? AND revoked_at IS NULL')
    .bind(nowIso(), user.id, user.sessionHash).run();
  await logAuthEvent(c, 'other_sessions_revoked', true);
  return c.json({ ok: true });
});

auth.get('/secure/events', async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT id, event_type, success, user_agent, ip_prefix, detail, created_at FROM auth_events ORDER BY created_at DESC LIMIT 200'
  ).all<Record<string, string | number>>();
  return c.json({ events: rows.results.map((row) => ({ ...row, success: Boolean(row.success) })) });
});

auth.post('/secure/password', async (c) => {
  const user = c.get('user');
  if (!hasRecentStepUp(user)) return apiError(c, 403, 'STEP_UP_REQUIRED', '此操作需要重新验证身份');
  const parsed = z.object({ newPassword: z.string().min(12).max(256) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_INPUT', '新密码至少需要12个字符');
  await c.env.DB.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
    .bind(await hashPassword(parsed.data.newPassword), nowIso(), user.id).run();
  await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND token_hash != ? AND revoked_at IS NULL')
    .bind(nowIso(), user.id, user.sessionHash).run();
  await c.env.DB.prepare('UPDATE trusted_devices SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(nowIso(), user.id).run();
  deleteCookie(c, deviceCookieName(c.env), { path: '/' });
  await logAuthEvent(c, 'password_changed', true);
  return c.json({ ok: true });
});

auth.post('/secure/authenticator/start', async (c) => {
  const user = c.get('user');
  if (!hasRecentStepUp(user)) return apiError(c, 403, 'STEP_UP_REQUIRED', '此操作需要重新验证身份');
  const token = randomToken();
  const secret = new OTPAuth.Secret({ size: 20 }).base32;
  const encrypted = await encryptSecret(secret, c.env.ENCRYPTION_KEY);
  await c.env.DB.prepare('DELETE FROM authenticator_changes WHERE user_id = ?').bind(user.id).run();
  await c.env.DB.prepare(
    'INSERT INTO authenticator_changes (token_hash, user_id, secret_cipher, secret_iv, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(await sha256(token), user.id, encrypted.cipher, encrypted.iv, addMinutes(new Date(), 10), nowIso()).run();
  return c.json({ changeToken: token, totpSecret: secret, otpauthUri: totpFor(secret, user.username).toString(), expiresAt: addMinutes(new Date(), 10) });
});

auth.post('/secure/authenticator/complete', async (c) => {
  const user = c.get('user');
  if (!hasRecentStepUp(user)) return apiError(c, 403, 'STEP_UP_REQUIRED', '此操作需要重新验证身份');
  const parsed = z.object({ changeToken: z.string().min(32), code: otpSchema }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return apiError(c, 422, 'INVALID_INPUT', '请输入新身份验证器的6位验证码');
  const row = await c.env.DB.prepare(
    'SELECT secret_cipher, secret_iv FROM authenticator_changes WHERE token_hash = ? AND user_id = ? AND expires_at > ?'
  ).bind(await sha256(parsed.data.changeToken), user.id, nowIso()).first<{ secret_cipher: string; secret_iv: string }>();
  if (!row) return apiError(c, 404, 'CHANGE_EXPIRED', '更换会话已经过期');
  const secret = await decryptSecret(row.secret_cipher, row.secret_iv, c.env.ENCRYPTION_KEY);
  const newCounter = totpCounter(secret, user.username, parsed.data.code);
  if (newCounter === null) return apiError(c, 401, 'INVALID_TOTP', '验证码不正确');
  const now = nowIso();
  await c.env.DB.prepare('UPDATE authenticators SET secret_cipher = ?, secret_iv = ?, label = ?, updated_at = ?, last_used_counter = ? WHERE user_id = ?')
    .bind(row.secret_cipher, row.secret_iv, user.username, now, newCounter, user.id).run();
  await c.env.DB.prepare('DELETE FROM authenticator_changes WHERE user_id = ?').bind(user.id).run();
  const codes = await replaceRecoveryCodes(c.env, user.id);
  await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND token_hash != ? AND revoked_at IS NULL')
    .bind(now, user.id, user.sessionHash).run();
  await c.env.DB.prepare('UPDATE trusted_devices SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(now, user.id).run();
  deleteCookie(c, deviceCookieName(c.env), { path: '/' });
  await logAuthEvent(c, 'authenticator_changed', true);
  return c.json({ ok: true, recoveryCodes: codes });
});

auth.post('/secure/recovery-codes', async (c) => {
  const user = c.get('user');
  if (!hasRecentStepUp(user)) return apiError(c, 403, 'STEP_UP_REQUIRED', '此操作需要重新验证身份');
  const codes = await replaceRecoveryCodes(c.env, user.id);
  await logAuthEvent(c, 'recovery_codes_regenerated', true);
  return c.json({ recoveryCodes: codes });
});

export default auth;
