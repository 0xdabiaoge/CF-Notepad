import { useState } from 'react';
import { HelpCircle, KeyRound, Loader2, LockKeyhole, NotebookPen, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiRequestError, jsonBody } from '../api';
import { useAuth } from './AuthContext';

export const PRESET_QUESTIONS = [
  '我出生的城市是？',
  '我第一只宠物的名字是？',
  '我最喜欢的电影是？',
  '我高中班主任的名字是？',
  '我人生第一份工作的公司名称是？',
  '我母亲的生日是哪一天？',
  '我最喜欢的歌手或乐队是？'
];

export function AuthGate() {
  const { initialized } = useAuth();
  return initialized ? <LoginScreen /> : <SetupScreen />;
}

function AuthShell({
  title,
  subtitle,
  children,
  wide = false
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <main className="auth-page">
      <section className={`auth-panel ${wide ? 'auth-panel-wide' : ''}`}>
        <div className="brand-lockup">
          <span className="brand-mark">
            <NotebookPen size={24} />
          </span>
          <span>CF Notepad</span>
        </div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
        {children}
      </section>
    </main>
  );
}

function SetupScreen() {
  const { acceptUser } = useAuth();
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    setupSecret: '',
    username: 'admin',
    password: '',
    confirm: ''
  });

  const [questions, setQuestions] = useState<Array<{ question: string; answer: string }>>([
    { question: PRESET_QUESTIONS[0], answer: '' },
    { question: PRESET_QUESTIONS[1], answer: '' },
    { question: PRESET_QUESTIONS[2], answer: '' }
  ]);

  function updateQuestion(index: number, field: 'question' | 'answer', value: string) {
    setQuestions((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  }

  function addQuestion() {
    if (questions.length >= 5) return;
    const unusedPreset = PRESET_QUESTIONS.find((p) => !questions.some((q) => q.question === p)) || '';
    setQuestions((prev) => [...prev, { question: unusedPreset, answer: '' }]);
  }

  function removeQuestion(index: number) {
    if (questions.length <= 3) return;
    setQuestions((prev) => prev.filter((_, i) => i !== index));
  }

  async function submitSetup(event: React.FormEvent) {
    event.preventDefault();
    if (form.password !== form.confirm) {
      return toast.error('两次输入的管理员密码不一致');
    }
    if (questions.length < 3 || questions.length > 5) {
      return toast.error('请设置 3 到 5 个安全问题');
    }
    for (let i = 0; i < questions.length; i++) {
      if (!questions[i].question.trim()) return toast.error(`请填写第 ${i + 1} 个问题的题目`);
      if (!questions[i].answer.trim()) return toast.error(`请填写第 ${i + 1} 个问题的答案`);
    }

    setBusy(true);
    try {
      const result = await api<{ user: { id: string; username: string; csrfToken: string } }>('/api/auth/setup', {
        method: 'POST',
        ...jsonBody({
          setupSecret: form.setupSecret,
          username: form.username,
          password: form.password,
          questions: questions.map((q) => ({ question: q.question.trim(), answer: q.answer.trim() }))
        })
      });
      toast.success('初始化成功，已自动登录！');
      acceptUser(result.user);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '初始化失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title="初始化私人记事本"
      subtitle="设置管理员账号密码及 3-5 个安全问答（登录时将随机抽取核验）。"
      wide
    >
      <form onSubmit={submitSetup} className="form-stack">
        <label>
          部署初始化密钥 (SETUP_SECRET)
          <input
            type="password"
            autoComplete="off"
            value={form.setupSecret}
            onChange={(e) => setForm({ ...form, setupSecret: e.target.value })}
            placeholder="填写在 Cloudflare 设置的 SETUP_SECRET"
            required
          />
        </label>

        <div className="form-row-2">
          <label>
            管理员账号
            <input
              autoComplete="username"
              value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })}
              minLength={1}
              required
            />
          </label>
          <label>
            管理员密码
            <input
              type="password"
              autoComplete="new-password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              minLength={6}
              placeholder="至少 6 位字符"
              required
            />
          </label>
        </div>

        <label>
          确认管理员密码
          <input
            type="password"
            autoComplete="new-password"
            value={form.confirm}
            onChange={(e) => setForm({ ...form, confirm: e.target.value })}
            minLength={6}
            required
          />
        </label>

        <div className="auth-section-divider">
          <span>安全问答设置（共 {questions.length} 个，最少 3 个，最多 5 个）</span>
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
                  list={`preset-questions-${index}`}
                  required
                />
                <datalist id={`preset-questions-${index}`}>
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

        <button className="button primary full" disabled={busy}>
          {busy ? <Loader2 size={16} className="spin" /> : <ShieldCheck size={16} />}
          完成初始化并进入记事本
        </button>
      </form>
    </AuthShell>
  );
}

function LoginScreen() {
  const { acceptUser } = useAuth();
  const [busy, setBusy] = useState(false);
  const [credentials, setCredentials] = useState({ username: 'admin', password: '' });
  const [challenge, setChallenge] = useState<{
    token: string;
    question: { id: string; question: string };
  } | null>(null);
  const [answer, setAnswer] = useState('');

  async function handleLogin(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const result = await api<{
        requiresQuestion: boolean;
        challengeToken?: string;
        question?: { id: string; question: string };
        user?: { id: string; username: string; csrfToken: string };
      }>('/api/auth/login', {
        method: 'POST',
        ...jsonBody(credentials)
      });

      if (result.requiresQuestion && result.challengeToken && result.question) {
        setChallenge({ token: result.challengeToken, question: result.question });
        setAnswer('');
      } else if (result.user) {
        toast.success('登录成功');
        acceptUser(result.user);
      }
    } catch (error) {
      toast.error(error instanceof ApiRequestError ? error.message : '登录失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyQuestion(event: React.FormEvent) {
    event.preventDefault();
    if (!challenge) return;
    setBusy(true);
    try {
      const result = await api<{ user: { id: string; username: string; csrfToken: string } }>(
        '/api/auth/login/challenge',
        {
          method: 'POST',
          ...jsonBody({
            challengeToken: challenge.token,
            questionId: challenge.question.id,
            answer: answer.trim()
          })
        }
      );
      toast.success('安全验证通过，登录成功');
      acceptUser(result.user);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '安全问题验证失败');
    } finally {
      setBusy(false);
    }
  }

  if (challenge) {
    return (
      <AuthShell title="安全问题验证" subtitle="已验证账号密码，请回答系统随机抽取的安全问题。">
        <form onSubmit={handleVerifyQuestion} className="form-stack">
          <div className="auth-symbol">
            <ShieldCheck size={28} />
          </div>

          <div className="security-question-banner">
            <span className="question-badge">
              <HelpCircle size={14} /> 随机抽取问题
            </span>
            <p className="question-prompt">{challenge.question.question}</p>
          </div>

          <label>
            问题答案
            <input
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              placeholder="请输入对应答案（不区分大小写）"
              autoFocus
              required
            />
          </label>

          <button className="button primary full" disabled={busy || !answer.trim()}>
            {busy ? <Loader2 size={16} className="spin" /> : <KeyRound size={16} />}
            验证答案并登录
          </button>

          <button
            type="button"
            className="button text full"
            onClick={() => {
              setChallenge(null);
              setAnswer('');
            }}
          >
            返回重新输入密码
          </button>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="登录私人记事本" subtitle="输入管理员账号和密码以进入工作区。">
      <form onSubmit={handleLogin} className="form-stack">
        <div className="auth-symbol">
          <LockKeyhole size={28} />
        </div>
        <label>
          管理员账号
          <input
            autoComplete="username"
            value={credentials.username}
            onChange={(e) => setCredentials({ ...credentials, username: e.target.value })}
            required
            autoFocus
          />
        </label>
        <label>
          管理员密码
          <input
            type="password"
            autoComplete="current-password"
            value={credentials.password}
            onChange={(e) => setCredentials({ ...credentials, password: e.target.value })}
            required
          />
        </label>
        <button className="button primary full" disabled={busy}>
          {busy ? <Loader2 size={16} className="spin" /> : <KeyRound size={16} />}
          下一步（验证安全问答）
        </button>
      </form>
    </AuthShell>
  );
}
