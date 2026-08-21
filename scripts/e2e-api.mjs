import * as OTPAuth from 'otpauth';

const base = process.env.CFNP_E2E_BASE || 'http://127.0.0.1:8793';
const setupSecret = process.env.CFNP_E2E_SETUP_SECRET || 'local-development-setup-only';
const username = 'e2e-admin';
const password = 'E2e-Only-Password-2026!';

class CookieJar {
  values = new Map();
  capture(response) {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const separator = pair.indexOf('=');
      this.values.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
  }
  header() { return [...this.values].map(([key, value]) => `${key}=${value}`).join('; '); }
}

async function request(path, { jar, csrf, body, form, method = 'GET', expect = 200 } = {}) {
  const headers = new Headers();
  if (jar?.header()) headers.set('Cookie', jar.header());
  if (csrf) headers.set('X-CSRF-Token', csrf);
  if (method !== 'GET') headers.set('Origin', base);
  if (body !== undefined) headers.set('Content-Type', 'application/json; charset=utf-8');
  const response = await fetch(`${base}${path}`, { method, headers, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) });
  jar?.capture(response);
  const data = response.headers.get('Content-Type')?.includes('application/json') ? await response.json() : await response.text();
  if (response.status !== expect) throw new Error(`${method} ${path}: expected ${expect}, received ${response.status}: ${JSON.stringify(data)}`);
  return data;
}

function code(secret, offset = 0) {
  return new OTPAuth.TOTP({ issuer: 'CF Notepad', label: username, secret: OTPAuth.Secret.fromBase32(secret) }).generate({ timestamp: Date.now() + offset });
}

function assert(condition, message) { if (!condition) throw new Error(message); }

const jar = new CookieJar();
const status = await request('/api/auth/status', { jar });
assert(!status.initialized, 'database must be fresh');
const setup = await request('/api/auth/setup/start', { jar, method: 'POST', body: { setupSecret, username, password } });
const completed = await request('/api/auth/setup/complete', { jar, method: 'POST', expect: 201, body: { setupToken: setup.setupToken, code: code(setup.totpSecret, -30_000) } });
assert(completed.recoveryCodes.length === 10, 'must generate ten recovery codes');
let csrf = completed.user.csrfToken;

const notebook = await request('/api/organize/notebooks', { jar, csrf, method: 'POST', expect: 201, body: { name: '工作记录', parentId: null, color: '#0f766e' } });
const tagResult = await request('/api/organize/tags', { jar, csrf, method: 'POST', expect: 201, body: { name: '重要', color: '#dc2626' } });
const noteResult = await request('/api/notes', { jar, csrf, method: 'POST', expect: 201, body: {
  title: '中文端到端测试', notebookId: notebook.id, tagIds: [tagResult.tag.id],
  content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cloudflare 私人笔记正文' }] }] },
  contentText: 'Cloudflare 私人笔记正文', tasks: [{ id: 'task-1', text: '完成测试', completed: false, dueAt: null, priority: 'high', position: 0 }]
} });
const note = noteResult.note;
const search = await request(`/api/notes?q=${encodeURIComponent('私人笔记')}`, { jar });
assert(search.total === 1 && search.notes[0].title === '中文端到端测试', 'UTF-8 search must find the note');

const updatePayload = {
  title: '中文端到端测试已更新', content: note.content, contentText: note.contentText, notebookId: notebook.id,
  tagIds: [tagResult.tag.id], isFavorite: true, isPinned: true, isArchived: false, noteDate: null,
  version: 1, saveSource: 'manual', tasks: [{ id: 'task-1', text: '完成测试', completed: false, dueAt: null, priority: 'high', position: 0 }]
};
const updated = await request(`/api/notes/${note.id}`, { jar, csrf, method: 'PUT', body: updatePayload });
assert(updated.note.version === 2 && updated.note.isFavorite, 'note update must advance version');
await request(`/api/notes/${note.id}`, { jar, csrf, method: 'PUT', body: updatePayload, expect: 409 });

const anonymous = new CookieJar();
await request(`/api/notes/${note.id}`, { jar: anonymous, expect: 401 });

const upload = new FormData();
upload.set('file', new File([new TextEncoder().encode('private attachment')], 'private.txt', { type: 'text/plain' }));
const attachment = await request(`/api/attachments/notes/${note.id}`, { jar, csrf, method: 'POST', expect: 201, form: upload });
const downloaded = await request(`/api/attachments/${attachment.attachment.id}`, { jar });
assert(downloaded === 'private attachment', 'private attachment must round-trip');
await request(`/api/attachments/${attachment.attachment.id}`, { jar: anonymous, expect: 401 });

const tasks = await request('/api/organize/tasks?filter=open', { jar });
assert(tasks.tasks.length === 1, 'task index must contain note task');
const reminder = await request('/api/organize/reminders', { jar, csrf, method: 'POST', expect: 201, body: { noteId: note.id, taskId: null, remindAt: new Date(Date.now() + 3_600_000).toISOString(), repeatRule: null } });
const reminders = await request('/api/organize/reminders', { jar });
assert(reminders.reminders.some((item) => item.id === reminder.id), 'reminder must be listed');
const revisions = await request(`/api/notes/${note.id}/revisions`, { jar });
assert(revisions.revisions.length >= 1, 'manual save must create a revision');

const secondDevice = new CookieJar();
const challenge = await request('/api/auth/login', { jar: secondDevice, method: 'POST', body: { username, password } });
assert(challenge.requiresTotp, 'new device must require TOTP');
const secondLogin = await request('/api/auth/login/totp', { jar: secondDevice, method: 'POST', body: { challenge: challenge.challenge, code: code(setup.totpSecret), deviceName: 'E2E second device' } });
assert(secondLogin.user.username === username, 'new device TOTP login must succeed');
const replayDevice = new CookieJar();
const replayChallenge = await request('/api/auth/login', { jar: replayDevice, method: 'POST', body: { username, password } });
await request('/api/auth/login/totp', { jar: replayDevice, method: 'POST', expect: 401, body: { challenge: replayChallenge.challenge, code: code(setup.totpSecret), deviceName: 'Replay attempt' } });

await request('/api/auth/secure/reauth', { jar, csrf, method: 'POST', body: { password, code: code(setup.totpSecret, 30_000) } });
const backup = await request('/api/data/backup', { jar, csrf, method: 'POST', expect: 201, body: {} });
assert(backup.backup.objectKey, 'encrypted backup must be created');
await request('/api/data/restore/validate', { jar, csrf, method: 'POST', body: await request('/api/data/export?format=json', { jar }) });

await request('/api/auth/secure/logout', { jar, csrf, method: 'POST', body: { forgetDevice: false } });
const trusted = await request('/api/auth/login', { jar, method: 'POST', body: { username, password } });
assert(!trusted.requiresTotp && trusted.user, 'trusted device must skip TOTP');

console.log(JSON.stringify({
  freshSetup: true, totpEnrollment: true, recoveryCodes: 10, utf8Search: true,
  noteCrud: true, conflictProtection: true, anonymousDataStatus: 401, privateAttachment: true,
  taskIndex: true, reminder: true, revisions: revisions.revisions.length,
  encryptedBackup: true, newDeviceTotp: true, totpReplayRejected: true, trustedDeviceLogin: true
}, null, 2));
