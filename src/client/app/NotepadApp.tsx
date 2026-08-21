import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive, Bell, BookOpen, CalendarDays, CheckSquare, ChevronDown, FilePlus2, Folder, FolderPlus,
  Heart, Inbox, ListFilter, LogOut, Menu, Moon, MoreHorizontal, NotebookPen, Pin, Plus, Search, Settings,
  Sun, Tag as TagIcon, Trash2, X, Zap, FileText
} from 'lucide-react';
import { toast } from 'sonner';
import type { Note, Notebook, NoteSummary, Tag } from '../../shared/types';
import { api, jsonBody } from '../api';
import { useAuth } from '../auth/AuthContext';
import { useTheme } from '../theme';
import { pendingDrafts, removeDraft } from '../offline';
import { EditorPane } from './EditorPane';
import { SettingsPane } from './SettingsPane';
import { TasksPane } from './TasksPane';

type ViewId = 'all' | 'recent' | 'favorite' | 'pinned' | 'daily' | 'tasks' | 'reminders' | 'archived' | 'trash' | 'templates' | 'settings';

const navItems: { id: ViewId; label: string; icon: typeof Inbox }[] = [
  { id: 'all', label: '全部笔记', icon: Inbox },
  { id: 'recent', label: '最近使用', icon: Zap },
  { id: 'favorite', label: '收藏', icon: Heart },
  { id: 'pinned', label: '置顶', icon: Pin },
  { id: 'daily', label: '每日笔记', icon: CalendarDays },
  { id: 'tasks', label: '待办事项', icon: CheckSquare },
  { id: 'reminders', label: '提醒', icon: Bell },
  { id: 'templates', label: '模板', icon: FileText },
  { id: 'archived', label: '已归档', icon: Archive },
  { id: 'trash', label: '回收站', icon: Trash2 }
];

export function NotepadApp() {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [view, setView] = useState<ViewId>('all');
  const [notebookId, setNotebookId] = useState<string | null>(null);
  const [tagId, setTagId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [notebooks, setNotebooks] = useState<(Notebook & { noteCount?: number })[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedNote, setSelectedNote] = useState<Note | null>(null);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [listOpen, setListOpen] = useState(true);
  const [quickCapture, setQuickCapture] = useState(false);
  const [quickText, setQuickText] = useState('');
  const [commandOpen, setCommandOpen] = useState(false);

  const loadMeta = useCallback(async () => {
    const [notebookResult, tagResult] = await Promise.all([
      api<{ notebooks: (Notebook & { noteCount: number })[] }>('/api/organize/notebooks'),
      api<{ tags: Tag[] }>('/api/organize/tags')
    ]);
    setNotebooks(notebookResult.notebooks); setTags(tagResult.tags);
  }, []);

  const loadNotes = useCallback(async () => {
    if (['settings', 'tasks', 'reminders', 'templates'].includes(view)) return;
    setLoadingNotes(true);
    try {
      const params = new URLSearchParams({ view: view === 'recent' ? 'all' : view, limit: '100' });
      if (query.trim()) params.set('q', query.trim());
      if (notebookId) params.set('notebookId', notebookId);
      if (tagId) params.set('tagId', tagId);
      const result = await api<{ notes: NoteSummary[] }>(`/api/notes?${params}`);
      setNotes(result.notes);
      if (selectedId && !result.notes.some((note) => note.id === selectedId) && view !== 'trash') {
        setSelectedId(null); setSelectedNote(null);
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : '无法读取笔记'); }
    finally { setLoadingNotes(false); }
  }, [view, query, notebookId, tagId, selectedId]);

  useEffect(() => { void loadMeta(); }, [loadMeta]);
  useEffect(() => { const timer = window.setTimeout(() => void loadNotes(), 220); return () => window.clearTimeout(timer); }, [loadNotes]);
  useEffect(() => {
    async function flushDrafts() {
      if (!navigator.onLine) return;
      for (const draft of await pendingDrafts()) {
        try {
          const current = (await api<{ note: Note }>(`/api/notes/${draft.noteId}`)).note;
          await api(`/api/notes/${draft.noteId}`, { method: 'PUT', ...jsonBody({
            title: draft.title, content: draft.content, contentText: draft.contentText, notebookId: current.notebookId,
            tagIds: current.tags.map((tag) => tag.id), isFavorite: current.isFavorite, isPinned: current.isPinned, isArchived: current.isArchived,
            noteDate: current.noteDate, version: draft.version, saveSource: 'autosave', tasks: []
          }) });
          await removeDraft(draft.noteId);
        } catch { /* Keep the local draft for the next online attempt or conflict resolution. */ }
      }
    }
    const handleOnline = () => void flushDrafts();
    window.addEventListener('online', handleOnline);
    void flushDrafts();
    return () => window.removeEventListener('online', handleOnline);
  }, []);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setCommandOpen(true); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') { event.preventDefault(); void createNote(); }
    };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  });

  async function selectNote(id: string) {
    setSelectedId(id); setListOpen(false);
    try {
      const result = await api<{ note: Note }>(`/api/notes/${id}`); setSelectedNote(result.note);
    } catch (error) { toast.error(error instanceof Error ? error.message : '无法打开笔记'); }
  }

  async function createNote(contentText = '', title = '') {
    try {
      const content = contentText ? { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: contentText }] }] } : undefined;
      const result = await api<{ note: Note }>('/api/notes', {
        method: 'POST', ...jsonBody({ title, content, contentText, notebookId, tagIds: tagId ? [tagId] : [] })
      });
      setView('all'); setSelectedId(result.note.id); setSelectedNote(result.note); setListOpen(false); setQuickCapture(false); setQuickText('');
      await Promise.all([loadNotes(), loadMeta()]);
    } catch (error) { toast.error(error instanceof Error ? error.message : '新建失败'); }
  }

  async function openDaily() {
    const date = new Date().toLocaleDateString('sv-SE');
    const result = await api<{ note: Note }>('/api/notes/daily', { method: 'POST', ...jsonBody({ date }) });
    setView('daily'); setSelectedId(result.note.id); setSelectedNote(result.note); setListOpen(false); void loadNotes();
  }

  async function createNotebook() {
    const name = window.prompt('笔记本名称'); if (!name?.trim()) return;
    await api('/api/organize/notebooks', { method: 'POST', ...jsonBody({ name, parentId: null }) }); await loadMeta();
  }

  async function createTag() {
    const name = window.prompt('标签名称'); if (!name?.trim()) return;
    await api('/api/organize/tags', { method: 'POST', ...jsonBody({ name }) }); await loadMeta();
  }

  function chooseView(next: ViewId) {
    setView(next); setNotebookId(null); setTagId(null); setSidebarOpen(false); setSelectedId(null); setSelectedNote(null); setListOpen(true);
  }

  const activeLabel = useMemo(() => {
    if (notebookId) return notebooks.find((item) => item.id === notebookId)?.name ?? '笔记本';
    if (tagId) return `# ${tags.find((item) => item.id === tagId)?.name ?? '标签'}`;
    return navItems.find((item) => item.id === view)?.label ?? '全部笔记';
  }, [view, notebookId, tagId, notebooks, tags]);

  const requiresList = !['settings', 'tasks', 'reminders', 'templates'].includes(view);

  return <div className={`app-shell ${sidebarOpen ? 'sidebar-is-open' : ''} ${!listOpen ? 'mobile-editor-open' : ''} ${!requiresList ? 'wide-mode' : ''}`}>
    <aside className="sidebar">
      <div className="sidebar-brand"><span className="brand-mark small"><NotebookPen size={19} /></span><strong>CF Notepad</strong><button className="icon-button sidebar-close" onClick={() => setSidebarOpen(false)} title="关闭导航"><X size={18} /></button></div>
      <button className="button primary new-note" onClick={() => void createNote()}><Plus size={17} />新建笔记</button>
      <button className="button quick-button" onClick={() => setQuickCapture(true)}><Zap size={16} />快速记录</button>
      <nav className="main-nav" aria-label="主要导航">
        {navItems.map((item) => <button key={item.id} className={view === item.id && !notebookId && !tagId ? 'active' : ''} onClick={() => chooseView(item.id)}><item.icon size={17} /><span>{item.label}</span></button>)}
      </nav>
      <div className="nav-section">
        <div className="section-title"><span>笔记本</span><button className="icon-button" onClick={() => void createNotebook()} title="新建笔记本"><FolderPlus size={15} /></button></div>
        <div className="tree-list">{notebooks.filter((item) => !item.isArchived).map((item) => <button key={item.id} style={{ paddingLeft: `${12 + (item.parentId ? 14 : 0)}px` }} className={notebookId === item.id ? 'active' : ''} onClick={() => { setNotebookId(item.id); setTagId(null); setView('all'); setSidebarOpen(false); setListOpen(true); }}><Folder size={15} style={{ color: item.color }} /><span>{item.name}</span><small>{item.noteCount}</small></button>)}</div>
      </div>
      <div className="nav-section tags-section">
        <div className="section-title"><span>标签</span><button className="icon-button" onClick={() => void createTag()} title="新建标签"><Plus size={15} /></button></div>
        <div className="tree-list">{tags.slice(0, 20).map((tag) => <button key={tag.id} className={tagId === tag.id ? 'active' : ''} onClick={() => { setTagId(tag.id); setNotebookId(null); setView('all'); setSidebarOpen(false); setListOpen(true); }}><span className="tag-dot" style={{ background: tag.color }} /><span>{tag.name}</span><small>{tag.noteCount}</small></button>)}</div>
      </div>
      <div className="sidebar-footer">
        <button className={view === 'settings' ? 'active' : ''} onClick={() => chooseView('settings')}><Settings size={17} />设置</button>
        <button onClick={() => void logout()}><LogOut size={17} />退出登录</button>
        <div className="account-row">
          <span className="account-name">{user?.username}</span>
          <button
            className="icon-button theme-toggle-btn"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换为明亮模式' : '切换为夜间模式'}
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>
      </div>
    </aside>

    <div className="mobile-overlay" onClick={() => setSidebarOpen(false)} />

    {requiresList && <section className="note-list-panel">
      <header className="list-header">
        <div className="mobile-title-row"><button className="icon-button mobile-menu" onClick={() => setSidebarOpen(true)}><Menu size={20} /></button><h2>{activeLabel}</h2><button className="icon-button" onClick={() => void createNote()} title="新建笔记"><FilePlus2 size={19} /></button></div>
        <div className="search-box"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索笔记" /><button className="icon-button" title="筛选"><ListFilter size={15} /></button></div>
      </header>
      <div className="list-meta"><span>{notes.length} 篇笔记</span><button title="排序">最近修改 <ChevronDown size={13} /></button></div>
      <div className="note-list" aria-busy={loadingNotes}>
        {!loadingNotes && !notes.length && <div className="empty-list"><BookOpen size={28} /><p>这里还没有笔记</p><button className="button" onClick={() => void createNote()}>新建一篇</button></div>}
        {notes.map((note) => <button key={note.id} className={`note-row ${selectedId === note.id ? 'selected' : ''}`} onClick={() => void selectNote(note.id)}>
          <div className="note-row-title"><strong>{note.title || '无标题'}</strong><span>{note.isPinned && <Pin size={13} />}{note.isFavorite && <Heart size={13} fill="currentColor" />}</span></div>
          <p>{note.excerpt || '空白笔记'}</p>
          <div className="note-row-meta"><time>{relativeTime(note.updatedAt)}</time><span>{note.tags.slice(0, 2).map((tag) => <i key={tag.id}>#{tag.name}</i>)}</span>{note.openTaskCount > 0 && <small><CheckSquare size={12} />{note.openTaskCount}</small>}</div>
        </button>)}
      </div>
    </section>}

    <main className={`workspace ${requiresList ? '' : 'wide-workspace'}`}>
      {requiresList ? selectedNote ? <EditorPane key={selectedNote.id} note={selectedNote} notebooks={notebooks} tags={tags} onBack={() => setListOpen(true)} onChanged={(note) => { setSelectedNote(note); void loadNotes(); void loadMeta(); }} onDeleted={() => { setSelectedId(null); setSelectedNote(null); setListOpen(true); void loadNotes(); }} /> : <WelcomePane onCreate={() => void createNote()} onDaily={() => void openDaily()} /> : null}
      {view === 'tasks' && <TasksPane mode="tasks" onOpenNote={(id) => { chooseView('all'); void selectNote(id); }} />}
      {view === 'reminders' && <TasksPane mode="reminders" onOpenNote={(id) => { chooseView('all'); void selectNote(id); }} />}
      {view === 'templates' && <TemplatesPane onOpenNote={(id) => { chooseView('all'); void selectNote(id); }} />}
      {view === 'settings' && <SettingsPane onMetaChanged={() => void loadMeta()} />}
    </main>

    {quickCapture && <div className="modal-backdrop" onMouseDown={() => setQuickCapture(false)}><section className="modal quick-modal" onMouseDown={(event) => event.stopPropagation()}><header><h2>快速记录</h2><button className="icon-button" onClick={() => setQuickCapture(false)}><X size={18} /></button></header><textarea autoFocus value={quickText} onChange={(event) => setQuickText(event.target.value)} placeholder="现在想到什么？" /><footer><button className="button" onClick={() => setQuickCapture(false)}>取消</button><button className="button primary" disabled={!quickText.trim()} onClick={() => void createNote(quickText, quickText.trim().split('\n')[0].slice(0, 80))}>保存到收件箱</button></footer></section></div>}
    {commandOpen && <CommandPalette close={() => setCommandOpen(false)} actions={[{ label: '新建笔记', run: () => void createNote() }, { label: '打开今日笔记', run: () => void openDaily() }, { label: '快速记录', run: () => setQuickCapture(true) }, { label: '搜索笔记', run: () => document.querySelector<HTMLInputElement>('.search-box input')?.focus() }, { label: '打开设置', run: () => chooseView('settings') }]} />}
  </div>;
}

function TemplatesPane({ onOpenNote }: { onOpenNote: (id: string) => void }) {
  const [templates, setTemplates] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => { void api<{ templates: Record<string, unknown>[] }>('/api/organize/templates').then((result) => setTemplates(result.templates)).finally(() => setLoading(false)); }, []);
  async function useTemplate(id: string) { try { const result = await api<{ note: Note }>(`/api/organize/templates/${id}/use`, { method: 'POST', ...jsonBody({}) }); toast.success('已根据模板创建笔记'); onOpenNote(result.note.id); } catch (error) { toast.error(error instanceof Error ? error.message : '模板创建失败'); } }
  return <section className="utility-pane"><header className="utility-header"><div><span className="eyebrow">快速开始</span><h1>模板</h1><p>使用固定结构开始一篇新的个人记录。</p></div><div className="utility-icon"><FileText size={23} /></div></header><div className="template-grid">{loading && <div className="loading-line">正在加载</div>}{!loading && !templates.length && <div className="empty-utility">还没有模板</div>}{templates.map((template) => <button className="template-card" key={String(template.id)} onClick={() => void useTemplate(String(template.id))}><span className="template-card-icon"><FileText size={18} /></span><strong>{String(template.name)}</strong><small>{String(template.description || '个人模板')}</small><em>{template.is_builtin ? '内置' : '个人'}</em></button>)}</div></section>;
}

function WelcomePane({ onCreate, onDaily }: { onCreate: () => void; onDaily: () => void }) {
  return <div className="welcome-pane"><div className="welcome-mark"><NotebookPen size={30} /></div><h1>开始记录</h1><p>选择一篇笔记，或者创建新的内容。</p><div><button className="button primary" onClick={onCreate}><Plus size={16} />新建笔记</button><button className="button" onClick={onDaily}><CalendarDays size={16} />今日笔记</button></div></div>;
}

function CommandPalette({ close, actions }: { close: () => void; actions: { label: string; run: () => void }[] }) {
  const [query, setQuery] = useState('');
  const shown = actions.filter((item) => item.label.includes(query));
  return <div className="modal-backdrop command-backdrop" onMouseDown={close}><section className="command-palette" onMouseDown={(event) => event.stopPropagation()}><div className="command-search"><Search size={18} /><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="输入命令" /></div>{shown.map((action) => <button key={action.label} onClick={() => { action.run(); close(); }}>{action.label}</button>)}</section></div>;
}

function relativeTime(value: string) {
  const distance = Date.now() - new Date(value).getTime();
  if (distance < 60_000) return '刚刚';
  if (distance < 3_600_000) return `${Math.floor(distance / 60_000)}分钟前`;
  if (distance < 86_400_000) return `${Math.floor(distance / 3_600_000)}小时前`;
  return new Date(value).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}
