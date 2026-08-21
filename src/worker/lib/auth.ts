import type { Context, Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { addDays, clientIp, nowIso, userAgent } from './http';
import { randomToken, sha256 } from './crypto';

export interface AuthUser {
  id: string;
  username: string;
  csrfToken: string;
  sessionHash: string;
  stepUpAt: string | null;
}

export type AppVariables = { user: AuthUser };
export type AppEnv = { Bindings: Env; Variables: AppVariables };

interface SessionRow {
  token_hash: string;
  user_id: string;
  username: string;
  csrf_token: string;
  idle_expires_at: string;
  absolute_expires_at: string;
  step_up_at: string | null;
  revoked_at: string | null;
}

export function sessionCookieName(env: Env): string {
  return env.ENVIRONMENT === 'development' ? 'cfnp_session' : '__Host-cfnp_session';
}

export function deviceCookieName(env: Env): string {
  return env.ENVIRONMENT === 'development' ? 'cfnp_device' : '__Host-cfnp_device';
}

export async function readSession(c: Context<AppEnv>): Promise<AuthUser | null> {
  const token = getCookie(c, sessionCookieName(c.env));
  if (!token) return null;
  const tokenHash = await sha256(token);
  const row = await c.env.DB.prepare(
    `SELECT s.token_hash, s.user_id, u.username, s.csrf_token, s.idle_expires_at,
            s.absolute_expires_at, s.step_up_at, s.revoked_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`
  ).bind(tokenHash).first<SessionRow>();
  const now = nowIso();
  if (!row || row.revoked_at || row.idle_expires_at <= now || row.absolute_expires_at <= now) return null;
  const idleDays = Number(c.env.SESSION_IDLE_DAYS || '7');
  await c.env.DB.prepare('UPDATE sessions SET last_seen_at = ?, idle_expires_at = ? WHERE token_hash = ?')
    .bind(now, addDays(new Date(), idleDays), tokenHash).run();
  return { id: row.user_id, username: row.username, csrfToken: row.csrf_token, sessionHash: tokenHash, stepUpAt: row.step_up_at };
}

export async function requireAuth(c: Context<AppEnv>, next: Next) {
  const user = await readSession(c);
  if (!user) return c.json({ error: { code: 'UNAUTHORIZED', message: '请先登录' } }, 401);
  c.set('user', user);
  return next();
}

export async function requireCsrf(c: Context<AppEnv>, next: Next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return next();
  const user = c.get('user');
  if (c.req.header('X-CSRF-Token') !== user.csrfToken) {
    return c.json({ error: { code: 'CSRF_FAILED', message: '请求验证失败，请刷新页面后重试' } }, 403);
  }
  return next();
}

export function hasRecentStepUp(user: AuthUser, minutes = 10): boolean {
  if (!user.stepUpAt) return false;
  return Date.now() - new Date(user.stepUpAt).getTime() <= minutes * 60_000;
}

export async function createSession(c: Context<AppEnv>, userId: string): Promise<{ csrfToken: string }> {
  const rawToken = randomToken();
  const tokenHash = await sha256(rawToken);
  const csrfToken = randomToken();
  const now = new Date();
  const idleDays = Number(c.env.SESSION_IDLE_DAYS || '7');
  const absoluteDays = Number(c.env.SESSION_ABSOLUTE_DAYS || '30');
  await c.env.DB.prepare(
    `INSERT INTO sessions (token_hash, user_id, csrf_token, user_agent, ip_prefix, created_at,
      last_seen_at, idle_expires_at, absolute_expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(tokenHash, userId, csrfToken, userAgent(c), clientIp(c), now.toISOString(), now.toISOString(), addDays(now, idleDays), addDays(now, absoluteDays)).run();
  setCookie(c, sessionCookieName(c.env), rawToken, {
    httpOnly: true,
    secure: c.env.ENVIRONMENT !== 'development',
    sameSite: 'Strict',
    path: '/',
    maxAge: absoluteDays * 86_400
  });
  return { csrfToken };
}

export async function revokeAllSessions(c: Context<AppEnv>, userId: string): Promise<void> {
  await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
    .bind(nowIso(), userId).run();
  deleteCookie(c, sessionCookieName(c.env), { path: '/' });
}

export async function logAuthEvent(c: Context<AppEnv>, eventType: string, success: boolean, detail = ''): Promise<void> {
  await c.env.DB.prepare(
    'INSERT INTO auth_events (id, event_type, success, user_agent, ip_prefix, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).bind(crypto.randomUUID(), eventType, success ? 1 : 0, userAgent(c), clientIp(c), detail.slice(0, 120), nowIso()).run();
}

export async function checkRateLimit(c: Context<AppEnv>, scope: string, limit = 8, windowMinutes = 15): Promise<boolean> {
  const key = `${scope}:${clientIp(c)}`;
  const row = await c.env.DB.prepare('SELECT count, window_started_at, blocked_until FROM rate_limits WHERE key = ?')
    .bind(key).first<{ count: number; window_started_at: string; blocked_until: string | null }>();
  const now = new Date();
  if (row?.blocked_until && row.blocked_until > now.toISOString()) return false;
  if (!row || now.getTime() - new Date(row.window_started_at).getTime() > windowMinutes * 60_000) {
    await c.env.DB.prepare('INSERT OR REPLACE INTO rate_limits (key, count, window_started_at, blocked_until) VALUES (?, 1, ?, NULL)')
      .bind(key, now.toISOString()).run();
    return true;
  }
  const nextCount = row.count + 1;
  await c.env.DB.prepare('UPDATE rate_limits SET count = ?, blocked_until = ? WHERE key = ?')
    .bind(nextCount, nextCount > limit ? addDays(now, 1 / 96) : null, key).run();
  return nextCount <= limit;
}
