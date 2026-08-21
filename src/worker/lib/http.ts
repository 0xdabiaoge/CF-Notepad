import type { Context } from 'hono';

export function apiError(c: Context, status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 422 | 429 | 500, code: string, message: string) {
  return c.json({ error: { code, message } }, status);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function addDays(date: Date, days: number): string {
  return new Date(date.getTime() + days * 86_400_000).toISOString();
}

export function addMinutes(date: Date, minutes: number): string {
  return new Date(date.getTime() + minutes * 60_000).toISOString();
}

export function clientIp(c: Context): string {
  const raw = c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ?? '';
  if (raw.includes(':')) return raw.split(':').slice(0, 4).join(':');
  const parts = raw.split('.');
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}.0/24` : raw.slice(0, 48);
}

export function userAgent(c: Context): string {
  return (c.req.header('User-Agent') ?? '').slice(0, 240);
}

export function deviceNameFromUserAgent(value: string): string {
  const browser = value.includes('Edg/') ? 'Edge' : value.includes('Firefox/') ? 'Firefox' : value.includes('Chrome/') ? 'Chrome' : value.includes('Safari/') ? 'Safari' : '浏览器';
  const system = value.includes('Windows') ? 'Windows' : value.includes('Android') ? 'Android' : /iPhone|iPad/u.test(value) ? 'iOS' : value.includes('Macintosh') ? 'macOS' : value.includes('Linux') ? 'Linux' : '设备';
  return `${system} · ${browser}`;
}
