import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { AppEnv } from '../lib/auth';
import {
  checkRateLimit,
  createSession,
  logAuthEvent,
  readSession,
  requireAuth,
  requireCsrf,
  revokeAllSessions,
  sessionCookieName
} from '../lib/auth';
import {
  constantTimeStringEqual,
  hashAnswer,
  hashPassword,
  randomToken,
  sha256,
  verifyAnswer,
  verifyPassword
} from '../lib/crypto';
import { addMinutes, apiError, clientIp, nowIso, userAgent } from '../lib/http';

const auth = new Hono<AppEnv>();

const credentialsSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(6).max(256)
});

const questionItemSchema = z.object({
  question: z.string().trim().min(2, '问题至少2个字').max(100, '问题最多100字'),
  answer: z.string().trim().min(1, '答案不能为空').max(100, '答案最多100字')
});

const setupSchema = credentialsSchema.extend({
  setupSecret: z.string().min(1).max(1024),
  questions: z.array(questionItemSchema).min(3, '至少设置3个安全问题').max(5, '最多设置5个安全问题')
});

const updateQuestionsSchema = z.object({
  password: z.string().min(1),
  questions: z.array(questionItemSchema).min(3, '至少设置3个安全问题').max(5, '最多设置5个安全问题')
});

const updatePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(6).max(256)
});

auth.get('/status', async (c) => {
  const initialized = Boolean(await c.env.DB.prepare("SELECT value FROM app_meta WHERE key = 'initialized'").first());
  const session = initialized ? await readSession(c) : null;
  return c.json({
    initialized,
    authenticated: Boolean(session),
    user: session ? { id: session.id, username: session.username, csrfToken: session.csrfToken } : null
  });
});

auth.post('/setup', async (c) => {
  if (!(await checkRateLimit(c, 'setup', 5, 30))) {
    return apiError(c, 429, 'RATE_LIMITED', '尝试次数过多，请稍后再试');
  }
  if (await c.env.DB.prepare("SELECT value FROM app_meta WHERE key = 'initialized'").first()) {
    return apiError(c, 409, 'ALREADY_INITIALIZED', '系统已经完成初始化');
  }

  const parsed = setupSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    const errorMsg = parsed.error.issues[0]?.message || '输入参数有误';
    return apiError(c, 422, 'INVALID_INPUT', errorMsg);
  }

  if (!(await constantTimeStringEqual(parsed.data.setupSecret, c.env.SETUP_SECRET))) {
    await logAuthEvent(c, 'setup_secret_failed', false);
    return apiError(c, 403, 'SETUP_DENIED', '初始化口令无效');
  }

  // Ensure all questions are distinct
  const uniqueQuestions = new Set(parsed.data.questions.map((q) => q.question.trim().toLowerCase()));
  if (uniqueQuestions.size !== parsed.data.questions.length) {
    return apiError(c, 422, 'DUPLICATE_QUESTIONS', '安全问题不能重复');
  }

  const userId = crypto.randomUUID();
  const passwordHash = await hashPassword(parsed.data.password);
  const now = nowIso();
  const inboxId = crypto.randomUUID();

  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare('INSERT INTO users (id, username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(userId, parsed.data.username, passwordHash, now, now),
    c.env.DB.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES ('initialized', 'true', ?)")
      .bind(now),
    c.env.DB.prepare("INSERT INTO notebooks (id, parent_id, name, color, sort_order, is_archived, created_at, updated_at) VALUES (?, NULL, '收件箱', '#2563eb', 0, 0, ?, ?)")
      .bind(inboxId, now, now)
  ];

  for (let i = 0; i < parsed.data.questions.length; i++) {
    const q = parsed.data.questions[i];
    const qId = crypto.randomUUID();
    const ansHash = await hashAnswer(q.answer);
    statements.push(
      c.env.DB.prepare('INSERT INTO security_questions (id, user_id, question, answer_hash, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(qId, userId, q.question.trim(), ansHash, i, now, now)
    );
  }

  await c.env.DB.batch(statements);
  await logAuthEvent(c, 'system_initialized', true);

  const { csrfToken } = await createSession(c, userId);
  return c.json({ user: { id: userId, username: parsed.data.username, csrfToken } }, 201);
});

auth.post('/login', async (c) => {
  if (!(await checkRateLimit(c, 'login', 10, 15))) {
    return apiError(c, 429, 'RATE_LIMITED', '尝试登录过于频繁，请稍后再试');
  }

  const parsed = credentialsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return apiError(c, 422, 'INVALID_INPUT', '请输入账号和密码');
  }

  const user = await c.env.DB.prepare('SELECT id, username, password_hash FROM users WHERE username = ? COLLATE NOCASE')
    .bind(parsed.data.username).first<{ id: string; username: string; password_hash: string }>();

  if (!user || !(await verifyPassword(user.password_hash, parsed.data.password))) {
    await logAuthEvent(c, 'login_password_failed', false, parsed.data.username);
    return apiError(c, 401, 'INVALID_CREDENTIALS', '账号或密码不正确');
  }

  // Get user's security questions
  const questions = await c.env.DB.prepare('SELECT id, question FROM security_questions WHERE user_id = ? ORDER BY sort_order')
    .bind(user.id).all<{ id: string; question: string }>();

  if (!questions.results || questions.results.length === 0) {
    // If no security questions configured, login directly
    const { csrfToken } = await createSession(c, user.id);
    await logAuthEvent(c, 'login_success', true);
    return c.json({ requiresQuestion: false, user: { id: user.id, username: user.username, csrfToken } });
  }

  // Pick a random question
  const randomIndex = Math.floor(Math.random() * questions.results.length);
  const chosen = questions.results[randomIndex];

  const challengeToken = randomToken();
  const tokenHash = await sha256(challengeToken);
  const now = new Date();

  await c.env.DB.prepare('DELETE FROM login_challenges WHERE user_id = ? OR expires_at <= ?')
    .bind(user.id, now.toISOString()).run();

  await c.env.DB.prepare(
    'INSERT INTO login_challenges (token_hash, user_id, question_id, attempts, expires_at, created_at) VALUES (?, ?, ?, 0, ?, ?)'
  ).bind(tokenHash, user.id, chosen.id, addMinutes(now, 10), now.toISOString()).run();

  return c.json({
    requiresQuestion: true,
    challengeToken,
    question: { id: chosen.id, question: chosen.question }
  });
});

auth.post('/login/challenge', async (c) => {
  if (!(await checkRateLimit(c, 'challenge', 10, 15))) {
    return apiError(c, 429, 'RATE_LIMITED', '验证尝试过于频繁，请稍后再试');
  }

  const parsed = z.object({
    challengeToken: z.string().min(10),
    questionId: z.string().min(1),
    answer: z.string().trim().min(1, '请输入答案')
  }).safeParse(await c.req.json().catch(() => null));

  if (!parsed.success) {
    return apiError(c, 422, 'INVALID_INPUT', '请输入安全问题答案');
  }

  const tokenHash = await sha256(parsed.data.challengeToken);
  const challenge = await c.env.DB.prepare(
    `SELECT c.token_hash, c.user_id, c.attempts, q.answer_hash, u.username
       FROM login_challenges c
       JOIN security_questions q ON q.id = c.question_id
       JOIN users u ON u.id = c.user_id
      WHERE c.token_hash = ? AND c.expires_at > ?`
  ).bind(tokenHash, nowIso()).first<{
    token_hash: string;
    user_id: string;
    attempts: number;
    answer_hash: string;
    username: string;
  }>();

  if (!challenge) {
    return apiError(c, 410, 'CHALLENGE_EXPIRED', '验证会话已过期，请重新登录');
  }

  if (challenge.attempts >= 5) {
    await c.env.DB.prepare('DELETE FROM login_challenges WHERE token_hash = ?').bind(tokenHash).run();
    await logAuthEvent(c, 'challenge_locked', false);
    return apiError(c, 429, 'TOO_MANY_ATTEMPTS', '安全问题错误次数过多，请重新登录');
  }

  const answerCorrect = await verifyAnswer(challenge.answer_hash, parsed.data.answer);
  if (!answerCorrect) {
    await c.env.DB.prepare('UPDATE login_challenges SET attempts = attempts + 1 WHERE token_hash = ?')
      .bind(tokenHash).run();
    await logAuthEvent(c, 'login_answer_failed', false);
    return apiError(c, 401, 'INVALID_ANSWER', '安全问题答案不正确');
  }

  // Answer verified!
  await c.env.DB.prepare('DELETE FROM login_challenges WHERE token_hash = ?').bind(tokenHash).run();
  const { csrfToken } = await createSession(c, challenge.user_id);
  await logAuthEvent(c, 'login_success', true);

  return c.json({
    user: { id: challenge.user_id, username: challenge.username, csrfToken }
  });
});

auth.post('/logout', async (c) => {
  const token = getCookie(c, sessionCookieName(c.env));
  if (token) {
    const tokenHash = await sha256(token);
    await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ?').bind(nowIso(), tokenHash).run();
  }
  deleteCookie(c, sessionCookieName(c.env), { path: '/' });
  return c.json({ ok: true });
});

// Secure management routes (require authentication + CSRF check)
const secure = new Hono<AppEnv>();
secure.use('*', requireAuth);
secure.use('*', requireCsrf);

// Get current questions list (questions text only, without answers)
secure.get('/questions', async (c) => {
  const user = c.get('user');
  const questions = await c.env.DB.prepare(
    'SELECT id, question, sort_order, created_at FROM security_questions WHERE user_id = ? ORDER BY sort_order'
  ).bind(user.id).all();
  return c.json({ questions: questions.results || [] });
});

// Update security questions -> FORCE LOGOUT ALL SESSIONS
secure.put('/questions', async (c) => {
  const user = c.get('user');
  const parsed = updateQuestionsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    const errorMsg = parsed.error.issues[0]?.message || '输入参数有误';
    return apiError(c, 422, 'INVALID_INPUT', errorMsg);
  }

  // Verify current password
  const row = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?')
    .bind(user.id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(row.password_hash, parsed.data.password))) {
    await logAuthEvent(c, 'questions_update_password_failed', false);
    return apiError(c, 401, 'INVALID_PASSWORD', '当前密码不正确，无法修改安全问题');
  }

  const uniqueQuestions = new Set(parsed.data.questions.map((q) => q.question.trim().toLowerCase()));
  if (uniqueQuestions.size !== parsed.data.questions.length) {
    return apiError(c, 422, 'DUPLICATE_QUESTIONS', '安全问题不能重复');
  }

  const now = nowIso();
  const statements: D1PreparedStatement[] = [
    c.env.DB.prepare('DELETE FROM security_questions WHERE user_id = ?').bind(user.id)
  ];

  for (let i = 0; i < parsed.data.questions.length; i++) {
    const q = parsed.data.questions[i];
    const qId = crypto.randomUUID();
    const ansHash = await hashAnswer(q.answer);
    statements.push(
      c.env.DB.prepare(
        'INSERT INTO security_questions (id, user_id, question, answer_hash, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).bind(qId, user.id, q.question.trim(), ansHash, i, now, now)
    );
  }

  await c.env.DB.batch(statements);
  await logAuthEvent(c, 'security_questions_updated', true);

  // Force revoke all active sessions for this user!
  await revokeAllSessions(c, user.id);

  return c.json({
    success: true,
    message: '安全问题设置成功，已强制退出所有会话，请使用新问题重新登录'
  });
});

// Update password -> FORCE LOGOUT ALL SESSIONS
secure.post('/password', async (c) => {
  const user = c.get('user');
  const parsed = updatePasswordSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return apiError(c, 422, 'INVALID_INPUT', '新密码至少6个字符');
  }

  const row = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?')
    .bind(user.id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(row.password_hash, parsed.data.currentPassword))) {
    await logAuthEvent(c, 'password_change_failed', false);
    return apiError(c, 401, 'INVALID_PASSWORD', '当前密码不正确');
  }

  const newHash = await hashPassword(parsed.data.newPassword);
  await c.env.DB.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
    .bind(newHash, nowIso(), user.id).run();
  await logAuthEvent(c, 'password_changed', true);

  // Force revoke all sessions
  await revokeAllSessions(c, user.id);

  return c.json({
    success: true,
    message: '密码已修改，已注销所有会话，请重新登录'
  });
});

// Get active sessions
secure.get('/sessions', async (c) => {
  const user = c.get('user');
  const rows = await c.env.DB.prepare(
    `SELECT token_hash, user_agent, ip_prefix, created_at, last_seen_at
       FROM sessions
      WHERE user_id = ? AND revoked_at IS NULL AND absolute_expires_at > ?
      ORDER BY last_seen_at DESC`
  ).bind(user.id, nowIso()).all<{
    token_hash: string;
    user_agent: string;
    ip_prefix: string;
    created_at: string;
    last_seen_at: string;
  }>();

  const sessions = (rows.results || []).map((s) => ({
    tokenHash: s.token_hash,
    userAgent: s.user_agent,
    ipPrefix: s.ip_prefix,
    createdAt: s.created_at,
    lastSeenAt: s.last_seen_at,
    current: s.token_hash === user.sessionHash
  }));

  return c.json({ sessions });
});

// Revoke all other sessions
secure.post('/sessions/revoke-others', async (c) => {
  const user = c.get('user');
  await c.env.DB.prepare(
    'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND token_hash != ? AND revoked_at IS NULL'
  ).bind(nowIso(), user.id, user.sessionHash).run();
  await logAuthEvent(c, 'sessions_revoked_others', true);
  return c.json({ success: true, message: '其他设备会话已全部注销' });
});

// Step-up authentication for sensitive operations (Export, Backup)
secure.post('/reauth', async (c) => {
  const user = c.get('user');
  const parsed = z.object({ password: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return apiError(c, 422, 'INVALID_INPUT', '请输入管理员密码');
  }

  const row = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?')
    .bind(user.id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(row.password_hash, parsed.data.password))) {
    await logAuthEvent(c, 'reauth_failed', false);
    return apiError(c, 401, 'INVALID_PASSWORD', '密码不正确');
  }

  const now = nowIso();
  await c.env.DB.prepare('UPDATE sessions SET step_up_at = ? WHERE token_hash = ?')
    .bind(now, user.sessionHash).run();
  await logAuthEvent(c, 'reauth_success', true);
  return c.json({ ok: true });
});

// Security audit events
secure.get('/events', async (c) => {
  const events = await c.env.DB.prepare(
    'SELECT id, event_type, success, user_agent, ip_prefix, detail, created_at FROM auth_events ORDER BY created_at DESC LIMIT 50'
  ).all();
  return c.json({ events: events.results || [] });
});

auth.route('/secure', secure);

export default auth;
