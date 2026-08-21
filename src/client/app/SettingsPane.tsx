import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArchiveRestore,
  Check,
  CheckCircle2,
  Download,
  HelpCircle,
  KeyRound,
  Laptop,
  Loader2,
  Lock,
  LogOut,
  Palette,
  Plus,
  RefreshCw,
  Save,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  UserCheck,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import { api, download, jsonBody } from '../api';
import { PRESET_QUESTIONS } from '../auth/AuthScreens';
import { useAuth } from '../auth/AuthContext';
import type { SecurityQuestion, SessionInfo } from '../../shared/types';

type SettingsTab = 'appearance' | 'security' | 'data';

export function SettingsPane({ onMetaChanged }: { onMetaChanged: () => void }) {
  const [tab, setTab] = useState<SettingsTab>('appearance');
  const [settings, setSettings] = useState<Record<string, Record<string, unknown>>>({});
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void api<{ settings: Record<string, Record<string, unknown>> }>('/api/organize/settings')
      .then((result) => setSettings(result.settings))
      .catch(() => {});
  }, []);

  function updatePrefs(key: string, value: unknown) {
    setSettings((current) => ({
      ...current,
      preferences: { ...(current.preferences ?? {}), [key]: value }
    }));
    setSaved(false);
  }

  async function savePrefs() {
    try {
      await api('/api/organize/settings/preferences', {
        method: 'PUT',
        ...jsonBody(settings.preferences ?? {})
      });
      setSaved(true);
      toast.success('外观与偏好设置已保存');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存失败');
    }
  }

  return (
    <section className="settings-pane">
      <header className="settings-header">
        <div className="settings-header-text">
          <div className="settings-badge">
            <Shield size={14} /> 工作区配置中心
          </div>
          <h1>系统设置</h1>
          <p>个性化定制工作区外观、管理安全问答与密码凭据、维护备份数据。</p>
        </div>
        <div className="settings-header-icon">
          <Shield size={28} />
        </div>
      </header>

      <div className="settings-layout">
        <aside className="settings-sidebar">
          <nav className="settings-nav">
            <button
              className={tab === 'appearance' ? 'active' : ''}
              onClick={() => setTab('appearance')}
            >
              <Palette size={17} />
              <span>外观与编辑</span>
            </button>
            <button
              className={tab === 'security' ? 'active' : ''}
              onClick={() => setTab('security')}
            >
              <ShieldCheck size={17} />
              <span>安全中心</span>
            </button>
            <button
              className={tab === 'data' ? 'active' : ''}
              onClick={() => setTab('data')}
            >
              <ArchiveRestore size={17} />
              <span>数据与备份</span>
            </button>
          </nav>
        </aside>

        <div className="settings-content">
          {tab === 'appearance' && (
            <AppearanceTab
              settings={settings.preferences ?? {}}
              update={updatePrefs}
              save={savePrefs}
              saved={saved}
            />
          )}
          {tab === 'security' && <SecurityTab />}
          {tab === 'data' && <DataTab onMetaChanged={onMetaChanged} />}
        </div>
      </div>
    </section>
  );
}

function AppearanceTab({
  settings,
  update,
  save,
  saved
}: {
  settings: Record<string, unknown>;
  update: (key: string, value: unknown) => void;
  save: () => Promise<void>;
  saved: boolean;
}) {
  return (
    <div className="settings-section">
      <div className="section-heading">
        <h2>外观与编辑偏好</h2>
        <p>定制界面的主题风格、笔记列表密度及编辑器自动保存体验。</p>
      </div>

      <div className="settings-card-grid">
        <div className="setting-card">
          <label>
            <strong>主题模式</strong>
            <small>选择界面的亮色或暗色视觉风格</small>
            <select
              value={String(settings.theme ?? 'system')}
              onChange={(e) => update('theme', e.target.value)}
            >
              <option value="system">跟随系统设置</option>
              <option value="light">浅色明亮 (Light)</option>
              <option value="dark">深色夜间 (Dark)</option>
            </select>
          </label>
        </div>

        <div className="setting-card">
          <label>
            <strong>列表排版密度</strong>
            <small>调整左侧笔记列表的行高与信息量</small>
            <select
              value={String(settings.listDensity ?? 'standard')}
              onChange={(e) => update('listDensity', e.target.value)}
            >
              <option value="standard">标准适中 (推荐)</option>
              <option value="compact">紧凑密集</option>
            </select>
          </label>
        </div>

        <div className="setting-card">
          <label>
            <strong>自动保存延迟</strong>
            <small>在停止键入多少毫秒后自动同步草稿</small>
            <select
              value={String(settings.autoSaveMs ?? 800)}
              onChange={(e) => update('autoSaveMs', Number(e.target.value))}
            >
              <option value="500">500 毫秒（极速响应）</option>
              <option value="800">800 毫秒（默认平滑）</option>
              <option value="1500">1.5 秒（节约请求）</option>
            </select>
          </label>
        </div>

        <div className="setting-card">
          <label>
            <strong>显示时区</strong>
            <small>笔记修改与创建时间使用的标准时区</small>
            <input
              value={String(settings.timezone ?? 'Asia/Shanghai')}
              onChange={(e) => update('timezone', e.target.value)}
              placeholder="例如 Asia/Shanghai"
            />
          </label>
        </div>
      </div>

      <div className="settings-action-bar">
        <button className="button primary" onClick={() => void save()}>
          {saved ? <Check size={16} /> : <Save size={16} />}
          {saved ? '已保存设置' : '保存偏好修改'}
        </button>
      </div>
    </div>
  );
}

function SecurityTab() {
  const { logout } = useAuth();
  const [questions, setQuestions] = useState<SecurityQuestion[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [events, setEvents] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);

  const [modalMode, setModalMode] = useState<'questions' | 'password' | null>(null);

  useEffect(() => {
    void loadSecurityData();
  }, []);

  async function loadSecurityData() {
    setLoading(true);
    try {
      const [qRes, sRes, eRes] = await Promise.all([
        api<{ questions: SecurityQuestion[] }>('/api/auth/secure/questions'),
        api<{ sessions: SessionInfo[] }>('/api/auth/secure/sessions'),
        api<{ events: Record<string, unknown>[] }>('/api/auth/secure/events')
      ]);
      setQuestions(qRes.questions);
      setSessions(sRes.sessions);
      setEvents(eRes.events);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }

  async function revokeOtherSessions() {
    if (!window.confirm('确定要注销其他所有设备的登录会话吗？当前设备将保持登录。')) return;
    try {
      await api('/api/auth/secure/sessions/revoke-others', { method: 'POST', ...jsonBody({}) });
      toast.success('其他设备已成功注销');
      void loadSecurityData();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '注销失败');
    }
  }

  return (
    <div className="settings-section">
      <div className="section-heading">
        <h2>安全中心</h2>
        <p>管理 3-5 个安全问答认证、管理员密码、设备会话与安全审计日志。</p>
      </div>

      {/* Security Questions Section */}
      <div className="security-block">
        <div className="security-block-header">
          <div className="security-block-title">
            <HelpCircle className="text-blue" size={20} />
            <div>
              <h3>安全问答认证</h3>
              <p>登录时系统将从这些问题中随机抽取 1 个，要求正确作答以完成双因素验证。</p>
            </div>
          </div>
          <button className="button primary" onClick={() => setModalMode('questions')}>
            <KeyRound size={15} /> 重新设置安全问题
          </button>
        </div>

        <div className="questions-display-list">
          {loading ? (
            <div className="loading-line">正在加载安全问题...</div>
          ) : questions.length === 0 ? (
            <div className="empty-notice">未配置安全问题</div>
          ) : (
            questions.map((q, idx) => (
              <div key={q.id} className="question-display-item">
                <span className="question-index-tag">问题 {idx + 1}</span>
                <span className="question-text">{q.question}</span>
                <span className="answer-status-tag">
                  <CheckCircle2 size={13} /> 答案已加密保护
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Password Management */}
      <div className="security-block">
        <div className="security-block-header">
          <div className="security-block-title">
            <Lock className="text-blue" size={20} />
            <div>
              <h3>管理员密码</h3>
              <p>定期更换强密码可提升记事本的边缘数据安全。</p>
            </div>
          </div>
          <button className="button" onClick={() => setModalMode('password')}>
            <KeyRound size={15} /> 修改密码
          </button>
        </div>
      </div>

      {/* Active Sessions */}
      <div className="security-block">
        <div className="security-block-header">
          <div className="security-block-title">
            <Activity className="text-blue" size={20} />
            <div>
              <h3>活动登录会话 ({sessions.length})</h3>
              <p>查看当前及其他已登录该记事本的浏览器设备。</p>
            </div>
          </div>
          {sessions.length > 1 && (
            <button className="button danger-button" onClick={() => void revokeOtherSessions()}>
              <LogOut size={15} /> 注销其他设备
            </button>
          )}
        </div>

        <div className="session-list">
          {sessions.map((s) => (
            <div key={s.tokenHash} className="session-item">
              <div className="session-icon">
                {s.userAgent.includes('Mobile') ? <Smartphone size={18} /> : <Laptop size={18} />}
              </div>
              <div className="session-details">
                <div className="session-title">
                  <strong>{formatUserAgent(s.userAgent)}</strong>
                  {s.current && <span className="current-badge">当前设备</span>}
                </div>
                <small>
                  IP段: {s.ipPrefix || '未知'} · 最近活跃: {new Date(s.lastSeenAt).toLocaleString('zh-CN')}
                </small>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Security Audit Events */}
      <div className="security-block">
        <div className="security-block-header">
          <div className="security-block-title">
            <ShieldAlert className="text-blue" size={20} />
            <div>
              <h3>最近安全事件日志</h3>
              <p>记录密码验证、安全问答核对及敏感凭据更新审计记录。</p>
            </div>
          </div>
        </div>

        <div className="event-list">
          {events.slice(0, 10).map((ev) => (
            <div key={String(ev.id)} className="event-row">
              <span className={`event-indicator ${Boolean(ev.success) ? 'ok' : 'fail'}`}>
                {Boolean(ev.success) ? <Check size={12} /> : <AlertTriangle size={12} />}
              </span>
              <span className="event-name">{eventLabel(String(ev.eventType ?? ev.event_type))}</span>
              {ev.detail ? <span className="event-detail">{String(ev.detail)}</span> : null}
              <time className="event-time">
                {new Date(String(ev.createdAt ?? ev.created_at)).toLocaleString('zh-CN')}
              </time>
            </div>
          ))}
        </div>
      </div>

      {/* Modals */}
      {modalMode === 'questions' && (
        <UpdateQuestionsModal
          close={() => setModalMode(null)}
          onSuccess={() => {
            setModalMode(null);
            toast.success('安全问题已更新！系统正在安全退出，请重新登录。');
            void logout();
          }}
        />
      )}

      {modalMode === 'password' && (
        <UpdatePasswordModal
          close={() => setModalMode(null)}
          onSuccess={() => {
            setModalMode(null);
            toast.success('管理员密码已修改！系统正在安全退出，请重新登录。');
            void logout();
          }}
        />
      )}
    </div>
  );
}

function UpdateQuestionsModal({ close, onSuccess }: { close: () => void; onSuccess: () => void }) {
  const [password, setPassword] = useState('');
  const [questions, setQuestions] = useState<Array<{ question: string; answer: string }>>([
    { question: PRESET_QUESTIONS[0], answer: '' },
    { question: PRESET_QUESTIONS[1], answer: '' },
    { question: PRESET_QUESTIONS[2], answer: '' }
  ]);
  const [busy, setBusy] = useState(false);

  function updateQuestion(index: number, field: 'question' | 'answer', val: string) {
    setQuestions((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: val };
      return next;
    });
  }

  function addQuestion() {
    if (questions.length >= 5) return;
    const unused = PRESET_QUESTIONS.find((p) => !questions.some((q) => q.question === p)) || '';
    setQuestions((prev) => [...prev, { question: unused, answer: '' }]);
  }

  function removeQuestion(index: number) {
    if (questions.length <= 3) return;
    setQuestions((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!password) return toast.error('请输入当前管理员密码以验证身份');
    if (questions.length < 3 || questions.length > 5) return toast.error('必须设置 3 到 5 个安全问题');
    for (let i = 0; i < questions.length; i++) {
      if (!questions[i].question.trim()) return toast.error(`请填写第 ${i + 1} 个问题的题目`);
      if (!questions[i].answer.trim()) return toast.error(`请填写第 ${i + 1} 个问题的答案`);
    }

    setBusy(true);
    try {
      await api('/api/auth/secure/questions', {
        method: 'PUT',
        ...jsonBody({
          password,
          questions: questions.map((q) => ({ question: q.question.trim(), answer: q.answer.trim() }))
        })
      });
      onSuccess();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '更新安全问题失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <section className="modal modal-large" onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal-header">
          <div>
            <span className="eyebrow">敏感操作验证</span>
            <h2>重新设置安全问答</h2>
            <p>保存成功后将强制退出所有会话，需要使用新问题重新登录。</p>
          </div>
          <button className="icon-button" onClick={close}>
            <X size={18} />
          </button>
        </header>

        <form onSubmit={handleSubmit} className="form-stack">
          <label>
            当前管理员密码
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入当前密码以确认身份"
              required
              autoFocus
            />
          </label>

          <div className="auth-section-divider">
            <span>安全问题配置（3 - 5 个）</span>
          </div>

          <div className="questions-form-list">
            {questions.map((q, index) => (
              <div key={index} className="question-input-card">
                <div className="question-card-header">
                  <strong>问题 {index + 1}</strong>
                  {questions.length > 3 && (
                    <button
                      type="button"
                      className="icon-button danger"
                      onClick={() => removeQuestion(index)}
                      title="删除此问题"
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
                <div className="question-fields">
                  <input
                    value={q.question}
                    onChange={(e) => updateQuestion(index, 'question', e.target.value)}
                    placeholder="输入或选择安全问题"
                    list={`modal-presets-${index}`}
                    required
                  />
                  <datalist id={`modal-presets-${index}`}>
                    {PRESET_QUESTIONS.map((p) => (
                      <option key={p} value={p} />
                    ))}
                  </datalist>
                  <input
                    value={q.answer}
                    onChange={(e) => updateQuestion(index, 'answer', e.target.value)}
                    placeholder="该问题的正确答案（不区分大小写）"
                    required
                  />
                </div>
              </div>
            ))}
          </div>

          {questions.length < 5 && (
            <button type="button" className="button dashed full" onClick={addQuestion}>
              <Plus size={15} /> 添加第 {questions.length + 1} 个安全问题
            </button>
          )}

          <div className="alert alert-warning">
            <AlertTriangle size={16} />
            <span>保存后将立即强制下线所有已登录设备，需要使用新安全问题重新验证登录。</span>
          </div>

          <div className="modal-actions">
            <button type="button" className="button" onClick={close}>
              取消
            </button>
            <button className="button primary" disabled={busy}>
              {busy ? <Loader2 size={16} className="spin" /> : <Save size={16} />}
              确认修改并强制登出
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function UpdatePasswordModal({ close, onSuccess }: { close: () => void; onSuccess: () => void }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword !== confirmPassword) return toast.error('两次输入的新密码不一致');
    if (newPassword.length < 6) return toast.error('新密码长度不能少于 6 位');

    setBusy(true);
    try {
      await api('/api/auth/secure/password', {
        method: 'POST',
        ...jsonBody({ currentPassword, newPassword })
      });
      onSuccess();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '修改密码失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <section className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal-header">
          <div>
            <span className="eyebrow">账号安全</span>
            <h2>修改管理员密码</h2>
          </div>
          <button className="icon-button" onClick={close}>
            <X size={18} />
          </button>
        </header>

        <form onSubmit={handleSubmit} className="form-stack">
          <label>
            当前管理员密码
            <input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
              autoFocus
            />
          </label>

          <label>
            新密码（至少 6 位）
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              minLength={6}
              required
            />
          </label>

          <label>
            确认新密码
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              minLength={6}
              required
            />
          </label>

          <div className="alert alert-warning">
            <AlertTriangle size={16} />
            <span>修改密码成功后将注销所有会话，请使用新密码重新登录。</span>
          </div>

          <div className="modal-actions">
            <button type="button" className="button" onClick={close}>
              取消
            </button>
            <button className="button primary" disabled={busy}>
              {busy ? <Loader2 size={16} className="spin" /> : <Save size={16} />}
              确认修改并重新登录
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function DataTab({ onMetaChanged }: { onMetaChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [fileInput, setFileInput] = useState<HTMLInputElement | null>(null);
  const [backupCount, setBackupCount] = useState(0);
  const [reauthModal, setReauthModal] = useState<{
    action: 'export_json' | 'export_md' | 'backup';
  } | null>(null);

  useEffect(() => {
    void api<{ backups: unknown[] }>('/api/data/backups')
      .then((res) => setBackupCount(res.backups.length))
      .catch(() => {});
  }, []);

  async function handleImportFile(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      setBusy(true);
      await api('/api/data/import?strategy=merge', {
        method: 'POST',
        ...jsonBody(payload)
      });
      toast.success('数据导入完成！');
      onMetaChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '导入失败，请检查文件格式');
    } finally {
      setBusy(false);
      input.value = '';
    }
  }

  async function executeReauthVerified() {
    if (!reauthModal) return;
    const { action } = reauthModal;
    setReauthModal(null);

    if (action === 'export_json') {
      void download('/api/data/export?format=json', `cf-notepad-backup-${new Date().toISOString().slice(0, 10)}.json`);
      toast.success('已启动 JSON 备份下载');
    } else if (action === 'export_md') {
      void download('/api/data/export?format=markdown', 'cf-notepad-export.md');
      toast.success('已启动 Markdown 文档导出');
    } else if (action === 'backup') {
      setBusy(true);
      try {
        await api('/api/data/backup', { method: 'POST', ...jsonBody({}) });
        setBackupCount((c) => c + 1);
        toast.success('云端加密备份已成功生成并存入 R2！');
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '创建备份失败');
      } finally {
        setBusy(false);
      }
    }
  }

  return (
    <div className="settings-section">
      <div className="section-heading">
        <h2>数据管理与备份</h2>
        <p>导出个人数据、导入合并已有记录、云端生成加密归档包或维护全文索引。</p>
      </div>

      <div className="data-action-grid">
        <div className="data-action-card">
          <div className="data-action-icon">
            <Download size={22} />
          </div>
          <div className="data-action-info">
            <strong>导出完整 JSON 数据</strong>
            <p>包含所有笔记、完整历史版本、笔记本分类、标签及关联关系。</p>
          </div>
          <button className="button" onClick={() => setReauthModal({ action: 'export_json' })}>
            导出 JSON
          </button>
        </div>

        <div className="data-action-card">
          <div className="data-action-icon">
            <Download size={22} />
          </div>
          <div className="data-action-info">
            <strong>导出 Markdown 纯文本</strong>
            <p>将全部正常笔记汇总导出为易读的标准 Markdown 格式。</p>
          </div>
          <button className="button" onClick={() => setReauthModal({ action: 'export_md' })}>
            导出 Markdown
          </button>
        </div>

        <div className="data-action-card">
          <div className="data-action-icon">
            <Upload size={22} />
          </div>
          <div className="data-action-info">
            <strong>导入 JSON 备份</strong>
            <p>以非破坏性合并方式导入，不会覆盖已有笔记。</p>
          </div>
          <button className="button" disabled={busy} onClick={() => fileInput?.click()}>
            选择文件导入
          </button>
          <input
            ref={setFileInput}
            hidden
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handleImportFile(e.target)}
          />
        </div>

        <div className="data-action-card">
          <div className="data-action-icon">
            <ArchiveRestore size={22} />
          </div>
          <div className="data-action-info">
            <strong>生成 R2 云端加密备份</strong>
            <p>使用 BACKUP_KEY 对整库数据进行 AES-256-GCM 加密，并存储在 R2 桶中（已有 {backupCount} 个备份）。</p>
          </div>
          <button className="button primary" disabled={busy} onClick={() => setReauthModal({ action: 'backup' })}>
            立即备份
          </button>
        </div>

        <div className="data-action-card">
          <div className="data-action-icon">
            <RefreshCw size={22} />
          </div>
          <div className="data-action-info">
            <strong>重建全文搜索索引</strong>
            <p>重置并重新建立 SQLite FTS5 三元组（Trigram）中文与英文全文索引。</p>
          </div>
          <button
            className="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api('/api/data/search/rebuild', { method: 'POST', ...jsonBody({}) });
                toast.success('搜索索引重建成功！');
              } catch (e) {
                toast.error(e instanceof Error ? e.message : '重建索引失败');
              } finally {
                setBusy(false);
              }
            }}
          >
            重建索引
          </button>
        </div>

        <div className="data-action-card danger-card">
          <div className="data-action-icon danger-text">
            <Trash2 size={22} />
          </div>
          <div className="data-action-info">
            <strong>清空回收站</strong>
            <p>永久删除已在回收站中的笔记以及存放在 R2 桶中的附件文件。</p>
          </div>
          <button
            className="button danger-button"
            disabled={busy}
            onClick={async () => {
              if (!window.confirm('这会永久删除回收站里的所有笔记与附件，无法撤销，确定继续？')) return;
              setBusy(true);
              try {
                await api('/api/data/trash', { method: 'DELETE' });
                toast.success('回收站已彻底清空');
                onMetaChanged();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : '清空失败');
              } finally {
                setBusy(false);
              }
            }}
          >
            清空回收站
          </button>
        </div>
      </div>

      {reauthModal && (
        <ReauthStepUpModal
          close={() => setReauthModal(null)}
          onVerified={() => void executeReauthVerified()}
        />
      )}
    </div>
  );
}

function ReauthStepUpModal({ close, onVerified }: { close: () => void; onVerified: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleReauth(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/api/auth/secure/reauth', { method: 'POST', ...jsonBody({ password }) });
      onVerified();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '密码验证失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <section className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal-header">
          <div>
            <span className="eyebrow">安全二次验证</span>
            <h2>验证管理员身份</h2>
            <p>执行敏感数据导出或备份操作需要输入当前密码。</p>
          </div>
          <button className="icon-button" onClick={close}>
            <X size={18} />
          </button>
        </header>

        <form onSubmit={handleReauth} className="form-stack">
          <label>
            管理员密码
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="请输入管理员密码"
              required
              autoFocus
            />
          </label>
          <div className="modal-actions">
            <button type="button" className="button" onClick={close}>
              取消
            </button>
            <button className="button primary" disabled={busy}>
              {busy ? <Loader2 size={16} className="spin" /> : <Check size={16} />}
              验证并继续
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function formatUserAgent(ua: string): string {
  if (!ua) return '未知设备';
  if (ua.includes('iPhone')) return 'Apple iPhone (Safari/PWA)';
  if (ua.includes('iPad')) return 'Apple iPad';
  if (ua.includes('Android')) return 'Android 移动设备';
  if (ua.includes('Macintosh')) return 'Mac 电脑';
  if (ua.includes('Windows')) return 'Windows PC';
  if (ua.includes('Linux')) return 'Linux PC';
  return ua.slice(0, 30);
}

function eventLabel(value: string): string {
  const labels: Record<string, string> = {
    login_success: '登录成功',
    login_password_failed: '密码验证失败',
    login_answer_failed: '安全问题回答错误',
    challenge_locked: '安全问题尝试超限锁定',
    setup_secret_failed: '初始化密钥错误',
    system_initialized: '系统首次初始化',
    security_questions_updated: '重新配置安全问题',
    questions_update_password_failed: '修改安全问题密码验证失败',
    password_changed: '修改管理员密码',
    password_change_failed: '修改密码验证失败',
    sessions_revoked_others: '注销其他设备会话',
    data_exported: '导出数据',
    reauth_success: '敏感操作验证成功',
    reauth_failed: '敏感操作验证失败'
  };
  return labels[value] ?? value;
}
