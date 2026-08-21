import { useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { CharacterCount } from '@tiptap/extension-character-count';
import Color from '@tiptap/extension-color';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import TextAlign from '@tiptap/extension-text-align';
import { TextStyle } from '@tiptap/extension-text-style';
import { TableKit } from '@tiptap/extension-table';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import Typography from '@tiptap/extension-typography';
import Underline from '@tiptap/extension-underline';
import {
  AlignCenter, AlignLeft, AlignRight, Archive, ArrowLeft, Bell, Bold, BookOpen, Check, CheckSquare,
  Code2, FileClock, FilePlus, FileText, Heading1, Heading2, Heart, Highlighter, ImagePlus,
  Italic, KeyRound, Link2, List, ListOrdered, Loader2, MoreHorizontal, Paperclip, Pin, Redo2,
  Save, Strikethrough, Table2, Trash2, Underline as UnderlineIcon, Undo2, X
} from 'lucide-react';
import { toast } from 'sonner';
import type { Note, Notebook, Tag } from '../../shared/types';
import { api, ApiRequestError, jsonBody } from '../api';
import { getDraft, removeDraft, saveDraft } from '../offline';

interface EditorPaneProps {
  note: Note;
  notebooks: (Notebook & { noteCount?: number })[];
  tags: Tag[];
  onBack: () => void;
  onChanged: (note: Note) => void;
  onDeleted: () => void;
}

type SaveState = 'saved' | 'saving' | 'offline' | 'error' | 'conflict';

const extensions = [
  StarterKit.configure({ link: { openOnClick: false }, underline: false }),
  Placeholder.configure({ placeholder: '写下此刻的想法…' }),
  CharacterCount,
  Underline,
  TextStyle,
  Color,
  Highlight.configure({ multicolor: true }),
  TextAlign.configure({ types: ['heading', 'paragraph'] }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: true } }),
  Image.configure({ allowBase64: false, inline: false }),
  Subscript,
  Superscript,
  Typography
];

export function EditorPane({ note, notebooks, tags, onBack, onChanged, onDeleted }: EditorPaneProps) {
  const [title, setTitle] = useState(note.title);
  const [notebookId, setNotebookId] = useState(note.notebookId);
  const [tagIds, setTagIds] = useState(note.tags.map((tag) => tag.id));
  const [favorite, setFavorite] = useState(note.isFavorite);
  const [pinned, setPinned] = useState(note.isPinned);
  const [archived, setArchived] = useState(note.isArchived);
  const [noteSource, setNoteSource] = useState(note.source || 'markdown');
  const [plainContent, setPlainContent] = useState(note.contentText || '');
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [mode, setMode] = useState<'edit' | 'read'>('edit');
  const [focus, setFocus] = useState(false);
  const [showProperties, setShowProperties] = useState(false);
  const [showRevisions, setShowRevisions] = useState(false);
  const [showDeleteAuth, setShowDeleteAuth] = useState(false);
  const [revisions, setRevisions] = useState<Record<string, unknown>[]>([]);
  const [conflict, setConflict] = useState<Note | null>(null);
  const [draftNotice, setDraftNotice] = useState(false);

  const isPlain = noteSource === 'plain' || noteSource === 'txt';

  const saveTimer = useRef<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const noteRef = useRef(note);
  const titleRef = useRef(title);
  const plainRef = useRef(plainContent);
  const metadataRef = useRef({ notebookId, tagIds, favorite, pinned, archived, noteSource });
  const metadataMounted = useRef(false);

  noteRef.current = note;
  titleRef.current = title;
  plainRef.current = plainContent;
  metadataRef.current = { notebookId, tagIds, favorite, pinned, archived, noteSource };

  const editor = useEditor({
    extensions,
    content: note.content,
    editable: mode === 'edit' && !isPlain,
    immediatelyRender: false,
    onUpdate: ({ editor: instance }) => {
      if (isPlain) return;
      setSaveState(navigator.onLine ? 'saving' : 'offline');
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => void save(instance, 'autosave'), 800);
      void saveDraft({
        noteId: noteRef.current.id,
        title: titleRef.current,
        content: instance.getJSON() as Record<string, unknown>,
        contentText: instance.getText(),
        version: noteRef.current.version,
        updatedAt: new Date().toISOString(),
        pending: true
      });
    }
  });

  useEffect(() => {
    let active = true;
    void getDraft(note.id).then((draft) => {
      if (!active || !draft || new Date(draft.updatedAt) <= new Date(note.updatedAt)) return;
      setDraftNotice(true);
    });
    return () => { active = false; };
  }, [note.id, note.updatedAt]);

  useEffect(() => {
    if (!isPlain) {
      editor?.setEditable(mode === 'edit');
    }
  }, [editor, mode, isPlain]);

  useEffect(() => () => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
  }, []);

  useEffect(() => {
    if (!metadataMounted.current) {
      metadataMounted.current = true;
      return;
    }
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void save(editor, 'autosave'), 350);
  }, [notebookId, tagIds.join(','), favorite, pinned, archived, noteSource]);

  async function applyDraft() {
    const draft = await getDraft(note.id);
    if (!draft) return;
    if (isPlain) {
      setPlainContent(draft.contentText);
    } else if (editor) {
      editor.commands.setContent(draft.content);
    }
    setTitle(draft.title);
    setDraftNotice(false);
    toast.success('已恢复本地草稿');
  }

  async function save(instance = editor, source: 'autosave' | 'manual' = 'autosave') {
    setSaveState('saving');
    const currentNote = noteRef.current;
    const metadata = metadataRef.current;

    let contentPayload: Record<string, unknown>;
    let textPayload: string;

    if (metadata.noteSource === 'plain' || metadata.noteSource === 'txt') {
      textPayload = plainRef.current;
      contentPayload = { type: 'plain', text: textPayload };
    } else {
      if (!instance) return;
      contentPayload = instance.getJSON();
      textPayload = instance.getText();
    }

    const payload = {
      title: titleRef.current,
      content: contentPayload,
      contentText: textPayload,
      source: metadata.noteSource,
      notebookId: metadata.notebookId,
      tagIds: metadata.tagIds,
      isFavorite: metadata.favorite,
      isPinned: metadata.pinned,
      isArchived: metadata.archived,
      noteDate: currentNote.noteDate,
      version: currentNote.version,
      saveSource: source,
      tasks: metadata.noteSource === 'plain' ? [] : extractTasks(contentPayload)
    };

    try {
      const result = await api<{ note: Note }>(`/api/notes/${currentNote.id}`, {
        method: 'PUT',
        ...jsonBody(payload)
      });
      noteRef.current = result.note;
      setSaveState('saved');
      setConflict(null);
      await removeDraft(currentNote.id);
      onChanged(result.note);
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === 'VERSION_CONFLICT') {
        setConflict((error.details as { serverNote?: Note })?.serverNote ?? null);
      }
      setSaveState(error instanceof ApiRequestError && error.code === 'VERSION_CONFLICT' ? 'conflict' : navigator.onLine ? 'error' : 'offline');
    }
  }

  function handlePlainTextChange(value: string) {
    setPlainContent(value);
    plainRef.current = value;
    setSaveState('saving');
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void save(editor, 'autosave'), 800);
    void saveDraft({
      noteId: noteRef.current.id,
      title: titleRef.current,
      content: { type: 'plain', text: value },
      contentText: value,
      version: noteRef.current.version,
      updatedAt: new Date().toISOString(),
      pending: true
    });
  }

  function toggleFormat(target: 'markdown' | 'plain') {
    setNoteSource(target);
    if (target === 'plain' && editor) {
      const text = editor.getText();
      setPlainContent(text);
      plainRef.current = text;
    } else if (target === 'markdown' && editor) {
      editor.commands.setContent(plainContent ? `<p>${plainContent.replaceAll('\n', '<br>')}</p>` : '<p></p>');
    }
    toast.info(`已切换为 ${target === 'plain' ? '纯文本 (TXT)' : 'Markdown 富文本'} 格式`);
  }

  async function upload(file: File) {
    const form = new FormData();
    form.append('file', file);
    try {
      const result = await api<{ attachment: { id: string; mediaType: string } }>(`/api/attachments/notes/${note.id}`, {
        method: 'POST',
        body: form
      });
      if (isPlain) {
        const link = `\n[附件: ${file.name}](/api/attachments/${result.attachment.id})\n`;
        handlePlainTextChange(plainContent + link);
      } else {
        editor?.chain().focus().setImage({ src: `/api/attachments/${result.attachment.id}`, alt: file.name }).run();
      }
      toast.success('附件已上传');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '附件上传失败');
    }
  }

  async function removeNote() {
    if (note.deletedAt) {
      // Permanent deletion requires password verification modal!
      setShowDeleteAuth(true);
    } else if (window.confirm('将这篇笔记移入回收站？')) {
      try {
        await api(`/api/notes/${note.id}`, { method: 'DELETE' });
        toast.success('已移入回收站');
        onDeleted();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '删除失败');
      }
    }
  }

  async function executePermanentDelete(password: string) {
    try {
      // Step 1: Re-authenticate with password
      await api('/api/auth/secure/reauth', {
        method: 'POST',
        ...jsonBody({ password })
      });

      // Step 2: Perform permanent deletion
      await api(`/api/notes/${note.id}/permanent`, { method: 'DELETE' });
      setShowDeleteAuth(false);
      toast.success('笔记已彻底永久删除');
      onDeleted();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '密码验证或删除失败');
      throw error;
    }
  }

  async function loadRevisions() {
    const result = await api<{ revisions: Record<string, unknown>[] }>(`/api/notes/${note.id}/revisions`);
    setRevisions(result.revisions);
    setShowRevisions(true);
  }

  function setLink() {
    const url = window.prompt('链接地址');
    if (url && /^https?:\/\//iu.test(url)) {
      editor?.chain().focus().setLink({ href: url, target: '_blank', rel: 'noopener noreferrer' }).run();
    }
  }

  const wordCount = isPlain ? plainContent.length : editor?.storage.characterCount?.characters() ?? note.contentText.length;
  const selectedNotebook = notebooks.find((item) => item.id === notebookId);
  const selectedTags = tags.filter((tag) => tagIds.includes(tag.id));

  return (
    <section className={`editor-pane ${focus ? 'focus-mode' : ''}`}>
      <header className="editor-header">
        <button className="icon-button back-button" onClick={onBack} title="返回笔记列表">
          <ArrowLeft size={19} />
        </button>
        <div className="editor-breadcrumb">
          <span>{selectedNotebook?.name ?? '收件箱'}</span>
          <span>/</span>
          <span>{note.deletedAt ? '回收站' : mode === 'read' ? '阅读' : '编辑'}</span>
          <span className={`format-tag ${isPlain ? 'txt-tag' : 'md-tag'}`}>
            {isPlain ? 'TXT 纯文本' : 'Markdown'}
          </span>
        </div>

        <div className="editor-actions">
          <span className={`save-indicator ${saveState}`}>
            <span />
            {saveState === 'saving'
              ? '正在保存'
              : saveState === 'offline'
                ? '离线草稿'
                : saveState === 'conflict'
                  ? '有冲突'
                  : saveState === 'error'
                    ? '保存失败'
                    : '已保存'}
          </span>

          <button
            className="icon-button"
            onClick={() => setMode(mode === 'edit' ? 'read' : 'edit')}
            title={mode === 'edit' ? '切换为阅读模式' : '切换为编辑模式'}
          >
            {mode === 'edit' ? <BookOpen size={18} /> : <FilePlus size={18} />}
          </button>

          <button
            className="icon-button"
            onClick={() => setShowProperties(!showProperties)}
            title="笔记属性与格式切换"
          >
            <MoreHorizontal size={19} />
          </button>
        </div>
      </header>

      {draftNotice && (
        <div className="draft-banner">
          <span>发现较新的本地草稿</span>
          <button className="button small" onClick={() => void applyDraft()}>
            恢复
          </button>
          <button
            className="icon-button"
            onClick={() => {
              setDraftNotice(false);
              void removeDraft(note.id);
            }}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {conflict && (
        <div className="conflict-banner">
          <span>这篇笔记已在其他设备更新。</span>
          <button
            className="button small"
            onClick={() => {
              setConflict(null);
              toast.message('服务器版本已保留，请在历史版本中查看');
              void loadRevisions();
            }}
          >
            查看版本
          </button>
          <button
            className="button small"
            onClick={() => {
              if (editor && !isPlain) {
                editor.commands.setContent(conflict.content);
              } else {
                setPlainContent(conflict.contentText);
              }
              titleRef.current = conflict.title;
              setTitle(conflict.title);
              noteRef.current = conflict;
              onChanged(conflict);
              setConflict(null);
              setSaveState('saved');
            }}
          >
            采用服务器版本
          </button>
        </div>
      )}

      <div className="editor-scroll">
        <input
          className="note-title-input"
          value={title}
          onChange={(event) => {
            titleRef.current = event.target.value;
            setTitle(event.target.value);
            setSaveState('saving');
            if (saveTimer.current) window.clearTimeout(saveTimer.current);
            saveTimer.current = window.setTimeout(() => void save(editor, 'autosave'), 800);
          }}
          placeholder="无标题"
          aria-label="笔记标题"
        />

        {mode === 'edit' && !isPlain && editor && (
          <EditorToolbar
            editor={editor}
            onUpload={() => fileInput.current?.click()}
            onLink={setLink}
            focus={() => setFocus(!focus)}
          />
        )}

        {isPlain ? (
          <div className="plain-editor-wrapper">
            <textarea
              className="plain-text-editor"
              value={plainContent}
              onChange={(e) => handlePlainTextChange(e.target.value)}
              placeholder="直接输入纯文本内容（TXT 模式，原样保存无格式干扰）..."
              readOnly={mode === 'read'}
              rows={22}
            />
          </div>
        ) : (
          <EditorContent editor={editor} className="tiptap-content" />
        )}

        {showProperties && (
          <PropertiesPanel
            note={note}
            notebooks={notebooks}
            tags={tags}
            notebookId={notebookId}
            setNotebookId={setNotebookId}
            selectedTags={selectedTags}
            setTagIds={setTagIds}
            favorite={favorite}
            setFavorite={setFavorite}
            pinned={pinned}
            setPinned={setPinned}
            archived={archived}
            setArchived={setArchived}
            noteSource={noteSource}
            onToggleFormat={toggleFormat}
          />
        )}

        <footer className="editor-footer">
          <span>{wordCount} 字</span>
          <span>
            {note.updatedAt
              ? `最后修改 ${new Date(note.updatedAt).toLocaleString('zh-CN', {
                  month: 'numeric',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit'
                })}`
              : ''}
          </span>
          <div>
            <button className="text-button" onClick={() => void save(editor, 'manual')}>
              <Save size={14} /> 保存
            </button>
            <button className="text-button" onClick={() => void loadRevisions()}>
              <FileClock size={14} /> 历史版本
            </button>
            <button className="text-button danger-text" onClick={() => void removeNote()}>
              {note.deletedAt ? <Trash2 size={14} /> : <Archive size={14} />}
              {note.deletedAt ? '永久删除' : '移入回收站'}
            </button>
          </div>
        </footer>
      </div>

      <input
        ref={fileInput}
        type="file"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void upload(file);
          event.target.value = '';
        }}
      />

      {showRevisions && (
        <RevisionPanel
          revisions={revisions}
          close={() => setShowRevisions(false)}
          noteId={note.id}
          onRestored={(next) => {
            onChanged(next);
            setShowRevisions(false);
          }}
        />
      )}

      {showDeleteAuth && (
        <DeleteAuthModal
          noteTitle={title || '无标题'}
          close={() => setShowDeleteAuth(false)}
          onConfirm={executePermanentDelete}
        />
      )}
    </section>
  );
}

function DeleteAuthModal({
  noteTitle,
  close,
  onConfirm
}: {
  noteTitle: string;
  close: () => void;
  onConfirm: (password: string) => Promise<void>;
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    try {
      await onConfirm(password);
    } catch {
      // Handled in parent
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <section className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal-header">
          <div>
            <span className="eyebrow">安全验证</span>
            <h2>永久删除笔记确认</h2>
            <p>《{noteTitle}》将被彻底从数据库与存储桶中抹除，无法恢复。</p>
          </div>
          <button className="icon-button" onClick={close}>
            <X size={18} />
          </button>
        </header>

        <form onSubmit={handleSubmit} className="form-stack">
          <label>
            请输入管理员密码以核验身份
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入管理员密码"
              required
              autoFocus
            />
          </label>

          <div className="modal-actions">
            <button type="button" className="button" onClick={close} disabled={busy}>
              取消
            </button>
            <button className="button danger-button" disabled={busy || !password}>
              {busy ? <Loader2 size={16} className="spin" /> : <Trash2 size={16} />}
              确认彻底删除
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function EditorToolbar({
  editor,
  onUpload,
  onLink,
  focus
}: {
  editor: Editor;
  onUpload: () => void;
  onLink: () => void;
  focus: () => void;
}) {
  const button = (label: string, icon: React.ReactNode, run: () => void, active = false) => (
    <button
      className={active ? 'toolbar-button active' : 'toolbar-button'}
      title={label}
      aria-label={label}
      onMouseDown={(event) => {
        event.preventDefault();
        run();
      }}
    >
      {icon}
    </button>
  );

  return (
    <div className="editor-toolbar">
      {button('撤销', <Undo2 size={16} />, () => editor.chain().focus().undo().run())}
      {button('重做', <Redo2 size={16} />, () => editor.chain().focus().redo().run())}
      <span className="toolbar-divider" />
      {button(
        '标题一',
        <Heading1 size={16} />,
        () => editor.chain().focus().toggleHeading({ level: 1 }).run(),
        editor.isActive('heading', { level: 1 })
      )}
      {button(
        '标题二',
        <Heading2 size={16} />,
        () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
        editor.isActive('heading', { level: 2 })
      )}
      {button('粗体', <Bold size={16} />, () => editor.chain().focus().toggleBold().run(), editor.isActive('bold'))}
      {button(
        '斜体',
        <Italic size={16} />,
        () => editor.chain().focus().toggleItalic().run(),
        editor.isActive('italic')
      )}
      {button(
        '下划线',
        <UnderlineIcon size={16} />,
        () => editor.chain().focus().toggleUnderline().run(),
        editor.isActive('underline')
      )}
      {button(
        '删除线',
        <Strikethrough size={16} />,
        () => editor.chain().focus().toggleStrike().run(),
        editor.isActive('strike')
      )}
      {button(
        '高亮',
        <Highlighter size={16} />,
        () => editor.chain().focus().toggleHighlight({ color: '#fde68a' }).run(),
        editor.isActive('highlight')
      )}
      <span className="toolbar-divider" />
      {button(
        '无序列表',
        <List size={16} />,
        () => editor.chain().focus().toggleBulletList().run(),
        editor.isActive('bulletList')
      )}
      {button(
        '有序列表',
        <ListOrdered size={16} />,
        () => editor.chain().focus().toggleOrderedList().run(),
        editor.isActive('orderedList')
      )}
      {button(
        '待办清单',
        <CheckSquare size={16} />,
        () => editor.chain().focus().toggleTaskList().run(),
        editor.isActive('taskList')
      )}
      <span className="toolbar-divider" />
      {button(
        '引用',
        <span className="quote-glyph">“</span>,
        () => editor.chain().focus().toggleBlockquote().run(),
        editor.isActive('blockquote')
      )}
      {button(
        '代码块',
        <Code2 size={16} />,
        () => editor.chain().focus().toggleCodeBlock().run(),
        editor.isActive('codeBlock')
      )}
      {button(
        '插入表格',
        <Table2 size={16} />,
        () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
      )}
      {button('插入链接', <Link2 size={16} />, onLink)}
      {button('上传图片', <ImagePlus size={16} />, onUpload)}
      <span className="toolbar-spacer" />
      {button('左对齐', <AlignLeft size={16} />, () => editor.chain().focus().setTextAlign('left').run())}
      {button('居中', <AlignCenter size={16} />, () => editor.chain().focus().setTextAlign('center').run())}
      {button('右对齐', <AlignRight size={16} />, () => editor.chain().focus().setTextAlign('right').run())}
      {button('专注模式', <MoreHorizontal size={16} />, focus)}
    </div>
  );
}

function PropertiesPanel(props: {
  note: Note;
  notebooks: (Notebook & { noteCount?: number })[];
  tags: Tag[];
  notebookId: string | null;
  setNotebookId: (id: string | null) => void;
  selectedTags: Tag[];
  setTagIds: (ids: string[]) => void;
  favorite: boolean;
  setFavorite: (value: boolean) => void;
  pinned: boolean;
  setPinned: (value: boolean) => void;
  archived: boolean;
  setArchived: (value: boolean) => void;
  noteSource: string;
  onToggleFormat: (format: 'markdown' | 'plain') => void;
}) {
  const {
    notebooks,
    tags,
    notebookId,
    setNotebookId,
    selectedTags,
    setTagIds,
    favorite,
    setFavorite,
    pinned,
    setPinned,
    archived,
    setArchived,
    noteSource,
    onToggleFormat
  } = props;
  const [remindAt, setRemindAt] = useState('');

  const isPlain = noteSource === 'plain' || noteSource === 'txt';

  async function addReminder() {
    if (!remindAt) return;
    try {
      await api('/api/organize/reminders', {
        method: 'POST',
        ...jsonBody({
          noteId: props.note.id,
          taskId: null,
          remindAt: new Date(remindAt).toISOString(),
          repeatRule: null
        })
      });
      setRemindAt('');
      toast.success('提醒已添加');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '提醒添加失败');
    }
  }

  return (
    <aside className="properties-panel">
      <div className="property-row">
        <span>笔记格式</span>
        <div className="format-toggle-group">
          <button
            type="button"
            className={`format-btn ${!isPlain ? 'active' : ''}`}
            onClick={() => onToggleFormat('markdown')}
          >
            Markdown 富文本
          </button>
          <button
            type="button"
            className={`format-btn ${isPlain ? 'active' : ''}`}
            onClick={() => onToggleFormat('plain')}
          >
            纯文本 TXT
          </button>
        </div>
      </div>

      <div className="property-row">
        <span>笔记本</span>
        <select
          value={notebookId ?? ''}
          onChange={(event) => setNotebookId(event.target.value || null)}
        >
          {notebooks.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </div>

      <div className="property-row property-checks">
        <button
          className={favorite ? 'property-toggle active' : 'property-toggle'}
          onClick={() => setFavorite(!favorite)}
        >
          <Heart size={15} fill={favorite ? 'currentColor' : 'none'} />
          收藏
        </button>
        <button
          className={pinned ? 'property-toggle active' : 'property-toggle'}
          onClick={() => setPinned(!pinned)}
        >
          <Pin size={15} />
          置顶
        </button>
        <button
          className={archived ? 'property-toggle active' : 'property-toggle'}
          onClick={() => setArchived(!archived)}
        >
          <Archive size={15} />
          归档
        </button>
      </div>

      <div className="property-row">
        <span>标签</span>
        <div className="tag-picker">
          {selectedTags.map((tag) => (
            <button
              key={tag.id}
              onClick={() => setTagIds(selectedTags.filter((item) => item.id !== tag.id).map((item) => item.id))}
            >
              <span className="tag-dot" style={{ background: tag.color }} />
              {tag.name}
              <X size={12} />
            </button>
          ))}
          <select
            value=""
            onChange={(event) =>
              event.target.value && setTagIds([...selectedTags.map((item) => item.id), event.target.value])
            }
          >
            <option value="">添加标签</option>
            {tags
              .filter((tag) => !selectedTags.some((item) => item.id === tag.id))
              .map((tag) => (
                <option key={tag.id} value={tag.id}>
                  {tag.name}
                </option>
              ))}
          </select>
        </div>
      </div>

      <div className="property-row">
        <span>提醒</span>
        <div className="reminder-input">
          <input
            type="datetime-local"
            value={remindAt}
            onChange={(event) => setRemindAt(event.target.value)}
          />
          <button
            className="button small"
            disabled={!remindAt}
            onClick={() => void addReminder()}
          >
            <Bell size={13} />
            添加
          </button>
        </div>
      </div>

      {props.note.attachments.length > 0 && (
        <div className="property-row">
          <span>附件</span>
          <div className="attachment-list">
            {props.note.attachments.map((attachment) => (
              <button
                key={attachment.id}
                onClick={() =>
                  window.open(
                    `/api/attachments/${attachment.id}?download=1`,
                    '_blank',
                    'noopener,noreferrer'
                  )
                }
              >
                <Paperclip size={13} />
                {attachment.fileName}
              </button>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}

function RevisionPanel({
  revisions,
  close,
  noteId,
  onRestored
}: {
  revisions: Record<string, unknown>[];
  close: () => void;
  noteId: string;
  onRestored: (note: Note) => void;
}) {
  const [selected, setSelected] = useState<Record<string, unknown> | null>(null);

  async function restore(id: string) {
    try {
      const result = await api<{ note: Note }>(`/api/notes/${noteId}/revisions/${id}/restore`, {
        method: 'POST',
        ...jsonBody({})
      });
      onRestored(result.note);
      toast.success('已恢复历史版本');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '恢复失败');
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <section className="modal revisions-modal" onMouseDown={(event) => event.stopPropagation()}>
        <header>
          <div>
            <span className="eyebrow">版本记录</span>
            <h2>历史版本</h2>
          </div>
          <button className="icon-button" onClick={close}>
            <X size={18} />
          </button>
        </header>
        <div className="revision-layout">
          <div className="revision-list">
            {!revisions.length && <p className="muted">还没有历史版本</p>}
            {revisions.map((revision) => (
              <button
                key={String(revision.id)}
                className={selected?.id === revision.id ? 'selected' : ''}
                onClick={() => setSelected(revision)}
              >
                <strong>{(revision.title as string) || '无标题'}</strong>
                <span>{new Date(String(revision.created_at)).toLocaleString('zh-CN')}</span>
                <small>{revision.source as string}</small>
              </button>
            ))}
          </div>
          {selected && (
            <div className="revision-preview">
              <h3>{(selected.title as string) || '无标题'}</h3>
              <p>{selected.excerpt as string}</p>
              <button className="button primary" onClick={() => void restore(String(selected.id))}>
                恢复此版本
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

function extractTasks(content: Record<string, unknown>) {
  const tasks: {
    id: string;
    text: string;
    completed: boolean;
    dueAt: null;
    priority: 'normal';
    position: number;
  }[] = [];
  let position = 0;

  function walk(node: unknown, path: string) {
    if (!node || typeof node !== 'object') return;
    const item = node as { type?: string; attrs?: { checked?: boolean }; content?: unknown[] };
    if (item.type === 'taskItem') {
      const text = textFromNode(item).trim();
      tasks.push({
        id: path,
        text,
        completed: Boolean(item.attrs?.checked),
        dueAt: null,
        priority: 'normal',
        position
      });
      position += 1;
    }
    item.content?.forEach((child, index) => walk(child, `${path}.${index}`));
  }

  walk(content, '0');
  return tasks;
}

function textFromNode(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const value = node as { text?: string; content?: unknown[] };
  return `${value.text ?? ''}${(value.content ?? []).map(textFromNode).join('')}`;
}
