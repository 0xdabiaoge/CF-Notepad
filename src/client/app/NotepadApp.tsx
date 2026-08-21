import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive, Bell, BookOpen, CalendarDays, CheckSquare, ChevronDown, FileCode2, FilePlus2, FileText,
  Folder, FolderPlus, Heart, Inbox, ListFilter, LogOut, Menu, Moon, MoreHorizontal, NotebookPen,
  Pin, Plus, Search, Settings, Sun, Tag as TagIcon, Trash2, X, Zap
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
  const [showFormatModal, setShowFormatModal] = useState(false);

  const loadMeta = useCallback(async () => {
    try {
      const [nbRes, tagRes] = await Promise.all([
        api<{ notebooks: (Notebook & { noteCount?: number })[] }>('/api/organize/notebooks'),
        api<{ tags: Tag[] }>('/api/organize/tags')
      ]);
      setNotebooks(nbRes.notebooks);
      setTags(tagRes.tags);
    } catch {
      // Offline fallback
    }
  }, []);

  const loadNotes = useCallback(async () => {
    setLoadingNotes(true);
    const params = new URLSearchParams();
    if (view !== 'all') params.set('view', view);
    if (notebookId) params.set('notebookId', notebookId);
    if (tagId) params.set('tagId', tagId);
    if (query) params.set('q', query);

    try {
      const result = await api<{ notes: NoteSummary[] }>(`/api/notes?${params.toString()}`);
      setNotes(result.notes);
      if (selectedId && !result.notes.some((item) => item.id === selectedId) && view !== 'templates' && view !== 'settings') {
        // Keep selected if present
      }
    } catch {
      // Offline
    } finally {
      setLoadingNotes(false);
    }
  }, [view, notebookId, tagId, query, selectedId]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    void loadNotes();
  }, [loadNotes]);

  useEffect(() => {
    const sync = async () => {
      if (!navigator.onLine) return;
      const drafts = await pendingDrafts();
      for (const draft of drafts) {
        try {
          await api(`/api/notes/${draft.noteId}`, {
            method: 'PUT',
            ...jsonBody({
              title: draft.title,
              content: draft.content,
              contentText: draft.contentText,
              version: draft.version,
              saveSource: 'autosave'
            })
          });
          await removeDraft(draft.noteId);
        } catch {
          // Retry later
        }
      }
    };
    window.addEventListener('online', () => void sync());
    return () => window.removeEventListener('online', () => void sync());
  }, []);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen(true);
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        setShowFormatModal(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  async function selectNote(id: string) {
    setSelectedId(id);
    setListOpen(false);
    try {
      const result = await api<{ note: Note }>(`/api/notes/${id}`);
      setSelectedNote(result.note);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '无法打开笔记');
    }
  }

  async function createNote(contentText = '', title = '', source: 'markdown' | 'plain' = 'markdown') {
    try {
      const content = source === 'plain'
        ? { type: 'plain', text: contentText }
        : contentText
          ? { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: contentText }] }] }
          : undefined;

      const result = await api<{ note: Note }>('/api/notes', {
        method: 'POST',
        ...jsonBody({
          title,
          content,
          contentText,
          source,
          notebookId,
          tagIds: tagId ? [tagId] : []
        })
      });

      setView('all');
      setSelectedId(result.note.id);
      setSelectedNote(result.note);
      setListOpen(false);
      setQuickCapture(false);
      setQuickText('');
      setShowFormatModal(false);
      await Promise.all([loadNotes(), loadMeta()]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '新建失败');
    }
  }

  async function openDaily() {
    const date = new Date().toLocaleDateString('sv-SE');
    const result = await api<{ note: Note }>('/api/notes/daily', { method: 'POST', ...jsonBody({ date }) });
    setView('daily');
    setSelectedId(result.note.id);
    setSelectedNote(result.note);
    setListOpen(false);
    void loadNotes();
  }

  async function createNotebook() {
    const name = window.prompt('笔记本名称');
    if (!name?.trim()) return;
    await api('/api/organize/notebooks', { method: 'POST', ...jsonBody({ name, parentId: null }) });
    await loadMeta();
  }

  async function createTag() {
    const name = window.prompt('标签名称');
    if (!name?.trim()) return;
    await api('/api/organize/tags', { method: 'POST', ...jsonBody({ name }) });
    await loadMeta();
  }

  function chooseView(next: ViewId) {
    setView(next);
    setNotebookId(null);
    setTagId(null);
    setSidebarOpen(false);
    setSelectedId(null);
    setSelectedNote(null);
    setListOpen(true);
  }

  const activeLabel = useMemo(() => {
    if (notebookId) return notebooks.find((item) => item.id === notebookId)?.name ?? '笔记本';
    if (tagId) return `# ${tags.find((item) => item.id === tagId)?.name ?? '标签'}`;
    return navItems.find((item) => item.id === view)?.label ?? '全部笔记';
  }, [view, notebookId, tagId, notebooks, tags]);

  const requiresList = !['settings', 'tasks', 'reminders', 'templates'].includes(view);

  return (
    <div
      className={`app-shell ${sidebarOpen ? 'sidebar-is-open' : ''} ${!listOpen ? 'mobile-editor-open' : ''} ${
        !requiresList ? 'wide-mode' : ''
      }`}
    >
      <aside className="sidebar">
        <div className="sidebar-brand">
          <span className="brand-mark small">
            <NotebookPen size={19} />
          </span>
          <strong>CF Notepad</strong>
          <button
            className="icon-button sidebar-close"
            onClick={() => setSidebarOpen(false)}
            title="关闭导航"
          >
            <X size={18} />
          </button>
        </div>

        <button className="button primary new-note" onClick={() => setShowFormatModal(true)}>
          <Plus size={17} />
          新建笔记
        </button>

        <button className="button quick-button" onClick={() => setQuickCapture(true)}>
          <Zap size={16} />
          快速记录
        </button>

        <nav className="main-nav" aria-label="主要导航">
          {navItems.map((item) => (
            <button
              key={item.id}
              className={view === item.id && !notebookId && !tagId ? 'active' : ''}
              onClick={() => chooseView(item.id)}
            >
              <item.icon size={17} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="nav-section">
          <div className="section-title">
            <span>笔记本</span>
            <button className="icon-button" onClick={() => void createNotebook()} title="新建笔记本">
              <FolderPlus size={15} />
            </button>
          </div>
          <div className="tree-list">
            {notebooks
              .filter((item) => !item.isArchived)
              .map((item) => (
                <button
                  key={item.id}
                  style={{ paddingLeft: `${12 + (item.parentId ? 14 : 0)}px` }}
                  className={notebookId === item.id ? 'active' : ''}
                  onClick={() => {
                    setNotebookId(item.id);
                    setTagId(null);
                    setView('all');
                    setSidebarOpen(false);
                    setListOpen(true);
                  }}
                >
                  <Folder size={15} style={{ color: item.color }} />
                  <span>{item.name}</span>
                  <small>{item.noteCount}</small>
                </button>
              ))}
          </div>
        </div>

        <div className="nav-section tags-section">
          <div className="section-title">
            <span>标签</span>
            <button className="icon-button" onClick={() => void createTag()} title="新建标签">
              <Plus size={15} />
            </button>
          </div>
          <div className="tree-list">
            {tags.slice(0, 20).map((tag) => (
              <button
                key={tag.id}
                className={tagId === tag.id ? 'active' : ''}
                onClick={() => {
                  setTagId(tag.id);
                  setNotebookId(null);
                  setView('all');
                  setSidebarOpen(false);
                  setListOpen(true);
                }}
              >
                <span className="tag-dot" style={{ background: tag.color }} />
                <span>{tag.name}</span>
                <small>{tag.noteCount}</small>
              </button>
            ))}
          </div>
        </div>

        <div className="sidebar-footer">
          <button
            className={view === 'settings' ? 'active' : ''}
            onClick={() => chooseView('settings')}
          >
            <Settings size={17} />
            设置
          </button>
          <button onClick={() => void logout()}>
            <LogOut size={17} />
            退出登录
          </button>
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

      {requiresList && (
        <section className="note-list-panel">
          <header className="list-header">
            <div className="mobile-title-row">
              <button
                className="icon-button mobile-menu"
                onClick={() => setSidebarOpen(true)}
              >
                <Menu size={20} />
              </button>
              <h2>{activeLabel}</h2>
              <button
                className="icon-button"
                onClick={() => setShowFormatModal(true)}
                title="新建笔记"
              >
                <FilePlus2 size={19} />
              </button>
            </div>
            <div className="search-box">
              <Search size={16} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索笔记"
              />
              <button className="icon-button" title="筛选">
                <ListFilter size={15} />
              </button>
            </div>
          </header>

          <div className="list-meta">
            <span>{notes.length} 篇笔记</span>
            <button title="排序">
              最近修改 <ChevronDown size={13} />
            </button>
          </div>

          <div className="note-list" aria-busy={loadingNotes}>
            {!loadingNotes && !notes.length && (
              <div className="empty-list">
                <BookOpen size={28} />
                <p>这里还没有笔记</p>
                <button className="button" onClick={() => setShowFormatModal(true)}>
                  新建一篇
                </button>
              </div>
            )}
            {notes.map((note) => (
              <button
                key={note.id}
                className={`note-row ${selectedId === note.id ? 'selected' : ''}`}
                onClick={() => void selectNote(note.id)}
              >
                <div className="note-row-title">
                  <strong>{note.title || '无标题'}</strong>
                  <span>
                    {note.isPinned && <Pin size={12} />}
                    {note.isFavorite && <Heart size={12} fill="currentColor" />}
                  </span>
                </div>
                <p>{note.excerpt || '空白笔记'}</p>
                <div className="note-row-meta">
                  <span>
                    {note.tags.map((tag: any) => (
                      <i key={tag.id}>#{tag.name}</i>
                    ))}
                  </span>
                  <small>
                    {new Date(note.updatedAt).toLocaleDateString('zh-CN', {
                      month: 'numeric',
                      day: 'numeric'
                    })}
                  </small>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      <main className="workspace">
        {view === 'settings' && <SettingsPane onMetaChanged={loadMeta} />}
        {(view === 'tasks' || view === 'reminders') && (
          <TasksPane mode={view} onOpenNote={selectNote} />
        )}
        {view === 'templates' && (
          <section className="utility-pane">
            <header className="utility-header">
              <div>
                <span className="eyebrow">内容结构</span>
                <h1>笔记模板</h1>
                <p>使用预设模板快速开始记录。</p>
              </div>
            </header>
            <div className="template-grid">
              {[
                { title: '会议纪要', desc: '参会人、议题、行动项', body: '## 参会人\n\n## 会议议题\n\n## 待办行动' },
                { title: '项目计划', desc: '目标、里程碑、风险', body: '## 项目目标\n\n## 里程碑\n\n## 风险评估' },
                { title: '代码片段', desc: '纯文本代码与配置', body: '// 在此输入代码或配置', source: 'plain' as const },
                { title: '读书笔记', desc: '核心观点、金句摘抄', body: '## 书籍信息\n\n## 核心观点\n\n## 精彩摘录' }
              ].map((template) => (
                <button
                  key={template.title}
                  className="template-card"
                  onClick={() => void createNote(template.body, template.title, template.source ?? 'markdown')}
                >
                  <span className="template-card-icon">
                    {template.source === 'plain' ? <FileCode2 size={16} /> : <FileText size={16} />}
                  </span>
                  <strong>{template.title}</strong>
                  <small>{template.desc}</small>
                </button>
              ))}
            </div>
          </section>
        )}

        {requiresList && !selectedNote && (
          <div className="welcome-pane">
            <span className="welcome-mark">
              <NotebookPen size={28} />
            </span>
            <h1>Cloudflare 私人记事本</h1>
            <p>选择一篇笔记开始编辑，或者使用模板快速记录。</p>
            <div>
              <button className="button primary" onClick={() => setShowFormatModal(true)}>
                <Plus size={16} />
                新建笔记
              </button>
              <button className="button" onClick={() => void openDaily()}>
                <CalendarDays size={16} />
                今日日记
              </button>
            </div>
          </div>
        )}

        {requiresList && selectedNote && (
          <EditorPane
            note={selectedNote}
            notebooks={notebooks}
            tags={tags}
            onBack={() => setListOpen(true)}
            onChanged={(updated) => {
              setSelectedNote(updated);
              void loadNotes();
            }}
            onDeleted={() => {
              setSelectedNote(null);
              setSelectedId(null);
              setListOpen(true);
              void loadNotes();
            }}
          />
        )}
      </main>

      {/* Format Selection Modal */}
      {showFormatModal && (
        <NewNoteFormatModal
          close={() => setShowFormatModal(false)}
          onSelect={(format) => void createNote('', '', format)}
        />
      )}

      {/* Quick capture modal */}
      {quickCapture && (
        <div className="modal-backdrop" onMouseDown={() => setQuickCapture(false)}>
          <section className="modal" onMouseDown={(e) => e.stopPropagation()}>
            <header className="modal-header">
              <div>
                <span className="eyebrow">灵感速记</span>
                <h2>快速记录</h2>
              </div>
              <button className="icon-button" onClick={() => setQuickCapture(false)}>
                <X size={18} />
              </button>
            </header>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (quickText.trim()) void createNote(quickText.trim(), quickText.trim().slice(0, 20));
              }}
              className="form-stack"
            >
              <textarea
                value={quickText}
                onChange={(e) => setQuickText(e.target.value)}
                placeholder="快速记录一闪而过的想法..."
                rows={5}
                autoFocus
              />
              <div className="modal-actions">
                <button type="button" className="button" onClick={() => setQuickCapture(false)}>
                  取消
                </button>
                <button type="submit" className="button primary" disabled={!quickText.trim()}>
                  存入收件箱
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}

function NewNoteFormatModal({
  close,
  onSelect
}: {
  close: () => void;
  onSelect: (format: 'markdown' | 'plain') => void;
}) {
  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <section className="modal modal-format-picker" onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal-header">
          <div>
            <span className="eyebrow">创建新笔记</span>
            <h2>请选择笔记类型</h2>
            <p>你可以选择功能强大的富文本排版，或纯粹极简的纯文本记录。</p>
          </div>
          <button className="icon-button" onClick={close}>
            <X size={18} />
          </button>
        </header>

        <div className="format-picker-grid">
          <button
            type="button"
            className="format-choice-card"
            onClick={() => onSelect('markdown')}
          >
            <div className="format-choice-icon md">
              <FileText size={28} />
            </div>
            <div className="format-choice-text">
              <h3>Markdown 笔记（富文本）</h3>
              <p>支持多级标题、待办清单、加粗斜体、引用、代码高亮、表格与图片拖拽排版。</p>
              <span className="format-badge-pill">推荐 · 日常笔记/文章/总结</span>
            </div>
          </button>

          <button
            type="button"
            className="format-choice-card"
            onClick={() => onSelect('plain')}
          >
            <div className="format-choice-icon txt">
              <FileCode2 size={28} />
            </div>
            <div className="format-choice-text">
              <h3>纯文本笔记（TXT 模式）</h3>
              <p>纯粹无格式纯文本，原样保留换行与空格，支持全屏极速输入与大段文本粘贴。</p>
              <span className="format-badge-pill txt">极简 · 代码/配置/密码/日志</span>
            </div>
          </button>
        </div>
      </section>
    </div>
  );
}
