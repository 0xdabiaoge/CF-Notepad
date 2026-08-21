import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { KeyRound, Loader2, LockKeyhole, NotebookPen, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiRequestError, jsonBody } from '../api';
import { useAuth } from './AuthContext';

interface SetupStart { setupToken: string; totpSecret: string; otpauthUri: string; expiresAt: string }

export function AuthGate() {
  const { initialized } = useAuth();
  return initialized ? <LoginScreen /> : <SetupScreen />;
}

function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return <main className="auth-page">
    <section className="auth-panel">
      <div className="brand-lockup"><span className="brand-mark"><NotebookPen size={24} /></span><span>CF Notepad</span></div>
      <h1>{title}</h1>
      <p>{subtitle}</p>
      {children}
    </section>
  </main>;
}

function SetupScreen() {
  const { acceptUser } = useAuth();
  const [step, setStep] = useState<'account' | 'totp' | 'recovery'>('account');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ setupSecret: '', username: '', password: '', confirm: '' });
  const [setup, setSetup] = useState<SetupStart | null>(null);
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [pendingUser, setPendingUser] = useState<{ id: string; username: string; csrfToken: string } | null>(null);

  useEffect(() => {
    if (setup) void QRCode.toDataURL(setup.otpauthUri, { width: 220, margin: 1, color: { dark: '#111827', light: '#ffffff' } }).then(setQr);
  }, [setup]);

  async function start(event: React.FormEvent) {
    event.preventDefault();
    if (form.password !== form.confirm) return toast.error('两次输入的密码不一致');
    setBusy(true);
    try {
      const result = await api<SetupStart>('/api/auth/setup/start', { method: 'POST', ...jsonBody(form) });
      setSetup(result); setStep('totp');
    } catch (error) { toast.error(error instanceof Error ? error.message : '初始化失败'); }
    finally { setBusy(false); }
  }

  async function complete(event: React.FormEvent) {
    event.preventDefault();
    if (!setup) return;
    setBusy(true);
    try {
      const result = await api<{ recoveryCodes: string[]; user: { id: string; username: string; csrfToken: string } }>('/api/auth/setup/complete', {
        method: 'POST', ...jsonBody({ setupToken: setup.setupToken, code })
      });
      setRecoveryCodes(result.recoveryCodes); setPendingUser(result.user); setStep('recovery');
    } catch (error) { toast.error(error instanceof Error ? error.message : '验证失败'); }
    finally { setBusy(false); }
  }

  function downloadCodes() {
    const blob = new Blob([`CF Notepad 恢复码\n\n${recoveryCodes.join('\n')}\n\n每个恢复码只能使用一次，请离线保存。`], { type: 'text/plain;charset=utf-8' });
    const href = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = href; anchor.download = 'cf-notepad-recovery-codes.txt'; anchor.click(); URL.revokeObjectURL(href);
  }

  if (step === 'recovery') return <AuthShell title="保存恢复码" subtitle="恢复码只显示这一次，每个只能使用一次。">
    <div className="recovery-grid">{recoveryCodes.map((item) => <code key={item}>{item}</code>)}</div>
    <button className="button primary full" onClick={downloadCodes}>下载恢复码</button>
    <button className="button full" onClick={() => pendingUser && acceptUser(pendingUser)}>我已妥善保存</button>
  </AuthShell>;

  if (step === 'totp') return <AuthShell title="绑定身份验证器" subtitle="使用 Google Authenticator 扫描二维码，然后输入当前验证码。">
    <form onSubmit={complete} className="form-stack">
      <div className="qr-wrap">{qr ? <img src={qr} alt="TOTP 二维码" /> : <Loader2 className="spin" />}</div>
      <details><summary>无法扫描？查看密钥</summary><code className="secret-code">{setup?.totpSecret}</code></details>
      <label>6位验证码<input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/gu, '').slice(0, 6))} required pattern="\d{6}" autoFocus /></label>
      <button className="button primary full" disabled={busy || code.length !== 6}>{busy && <Loader2 size={16} className="spin" />}完成初始化</button>
    </form>
  </AuthShell>;

  return <AuthShell title="初始化私人记事本" subtitle="创建唯一的管理员账号，下一步将绑定身份验证器。">
    <form onSubmit={start} className="form-stack">
      <label>部署初始化密钥<input type="password" autoComplete="off" value={form.setupSecret} onChange={(event) => setForm({ ...form, setupSecret: event.target.value })} required /></label>
      <label>管理员账号<input autoComplete="username" value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} minLength={3} required /></label>
      <label>管理员密码<input type="password" autoComplete="new-password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} minLength={12} required /></label>
      <label>确认密码<input type="password" autoComplete="new-password" value={form.confirm} onChange={(event) => setForm({ ...form, confirm: event.target.value })} minLength={12} required /></label>
      <button className="button primary full" disabled={busy}>{busy && <Loader2 size={16} className="spin" />}继续</button>
    </form>
  </AuthShell>;
}

function LoginScreen() {
  const { acceptUser } = useAuth();
  const [busy, setBusy] = useState(false);
  const [credentials, setCredentials] = useState({ username: '', password: '' });
  const [challenge, setChallenge] = useState('');
  const [code, setCode] = useState('');
  const [deviceName, setDeviceName] = useState('');

  async function login(event: React.FormEvent) {
    event.preventDefault(); setBusy(true);
    try {
      const result = await api<{ requiresTotp: boolean; challenge?: string; user?: { id: string; username: string; csrfToken: string } }>('/api/auth/login', { method: 'POST', ...jsonBody(credentials) });
      if (result.requiresTotp && result.challenge) setChallenge(result.challenge);
      else if (result.user) acceptUser(result.user);
    } catch (error) { toast.error(error instanceof ApiRequestError ? error.message : '登录失败'); }
    finally { setBusy(false); }
  }

  async function verify(event: React.FormEvent) {
    event.preventDefault(); setBusy(true);
    try {
      const result = await api<{ user: { id: string; username: string; csrfToken: string } }>('/api/auth/login/totp', { method: 'POST', ...jsonBody({ challenge, code, deviceName }) });
      acceptUser(result.user);
    } catch (error) { toast.error(error instanceof Error ? error.message : '验证失败'); }
    finally { setBusy(false); }
  }

  if (challenge) return <AuthShell title="验证新设备" subtitle="此浏览器尚未受信任，请输入身份验证器中的验证码。">
    <form onSubmit={verify} className="form-stack">
      <div className="auth-symbol"><ShieldCheck size={30} /></div>
      <label>设备名称（可选）<input value={deviceName} onChange={(event) => setDeviceName(event.target.value)} placeholder="例如：办公室电脑" /></label>
      <label>6位验证码<input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/gu, '').slice(0, 6))} required autoFocus /></label>
      <button className="button primary full" disabled={busy || code.length !== 6}>{busy && <Loader2 size={16} className="spin" />}验证并信任此设备</button>
      <button type="button" className="button text full" onClick={() => { setChallenge(''); setCode(''); }}>返回账号登录</button>
    </form>
  </AuthShell>;

  return <AuthShell title="登录私人记事本" subtitle="可信设备只需验证管理员密码。">
    <form onSubmit={login} className="form-stack">
      <div className="auth-symbol"><LockKeyhole size={30} /></div>
      <label>管理员账号<input autoComplete="username" value={credentials.username} onChange={(event) => setCredentials({ ...credentials, username: event.target.value })} required autoFocus /></label>
      <label>管理员密码<input type="password" autoComplete="current-password" value={credentials.password} onChange={(event) => setCredentials({ ...credentials, password: event.target.value })} required /></label>
      <button className="button primary full" disabled={busy}>{busy ? <Loader2 size={16} className="spin" /> : <KeyRound size={16} />}登录</button>
    </form>
  </AuthShell>;
}

