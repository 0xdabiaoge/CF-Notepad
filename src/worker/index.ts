import { Hono } from 'hono';
import type { AppEnv } from './lib/auth';
import { apiError } from './lib/http';
import { createEncryptedBackup, runRetention } from './lib/maintenance';
import attachments from './routes/attachments';
import auth from './routes/auth';
import data from './routes/data';
import notes from './routes/notes';
import organize from './routes/organize';

const app = new Hono<AppEnv>();

app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  const origin = c.req.header('Origin');
  if (c.req.path.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && origin) {
    const allowedLocal = c.env.ENVIRONMENT === 'development' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/u.test(origin);
    if (origin !== url.origin && !allowedLocal) return apiError(c, 403, 'ORIGIN_DENIED', '请求来源无效');
  }
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  c.header('Cross-Origin-Opener-Policy', 'same-origin');
  c.header('Cross-Origin-Resource-Policy', 'same-origin');
  c.header('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; media-src 'self' blob:; worker-src 'self'");
  if (c.req.path.startsWith('/api/')) c.header('Cache-Control', 'private, no-store');
});

app.route('/api/auth', auth);
app.route('/api/notes', notes);
app.route('/api/organize', organize);
app.route('/api/attachments', attachments);
app.route('/api/data', data);

app.get('/api/health', (c) => c.json({ ok: true, service: 'cf-notepad' }));
app.all('/api/*', (c) => apiError(c, 404, 'NOT_FOUND', '接口不存在'));

app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

app.onError((error, c) => {
  console.error('Request failed', c.env.ENVIRONMENT === 'development'
    ? { name: error.name, message: error.message, path: c.req.path }
    : { name: error.name, path: c.req.path });
  return apiError(c, 500, 'INTERNAL_ERROR', '服务器处理请求时出现错误');
});

export default {
  fetch: app.fetch,
  async scheduled(controller: ScheduledController, env: Env, context: ExecutionContext) {
    if (controller.cron === '15 3 * * *') {
      context.waitUntil(Promise.all([createEncryptedBackup(env, 'scheduled'), runRetention(env)]));
    } else {
      context.waitUntil(runRetention(env));
    }
  }
};
