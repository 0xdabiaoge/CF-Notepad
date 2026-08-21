import { useEffect, useState } from 'react';
import { Bell, CalendarClock, Check, CheckCircle2, Clock3, Loader2, RotateCcw, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { api, jsonBody } from '../api';

export function TasksPane({ mode, onOpenNote }: { mode: 'tasks' | 'reminders'; onOpenNote: (id: string) => void }) {
  const [filter, setFilter] = useState('open');
  const [items, setItems] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    try {
      if (mode === 'tasks') {
        const result = await api<{ tasks: Record<string, unknown>[] }>(`/api/organize/tasks?filter=${filter}`); setItems(result.tasks);
      } else {
        const result = await api<{ reminders: Record<string, unknown>[] }>('/api/organize/reminders'); setItems(result.reminders);
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : '无法加载数据'); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [mode, filter]);

  async function toggleTask(id: string, completed: boolean) { await api(`/api/organize/tasks/${id}`, { method: 'PATCH', ...jsonBody({ completed: !completed }) }); void load(); }
  async function reminderAction(id: string, action: 'complete' | 'cancel' | 'snooze') {
    await api(`/api/organize/reminders/${id}`, { method: 'PATCH', ...jsonBody({ action, snoozedUntil: action === 'snooze' ? new Date(Date.now() + 3_600_000).toISOString() : undefined }) }); void load();
  }

  return <section className="utility-pane"><header className="utility-header"><div><span className="eyebrow">个人工作台</span><h1>{mode === 'tasks' ? '待办事项' : '提醒'}</h1><p>{mode === 'tasks' ? '从笔记中集中管理需要完成的事情。' : '管理即将到来的个人提醒。'}</p></div><div className="utility-icon">{mode === 'tasks' ? <CheckCircle2 size={23} /> : <Bell size={23} />}</div></header>
    {mode === 'tasks' && <div className="filter-tabs">{[['open', '未完成'], ['today', '今天'], ['upcoming', '即将到期'], ['overdue', '已逾期'], ['undated', '无日期'], ['completed', '已完成']].map(([id, label]) => <button key={id} className={filter === id ? 'active' : ''} onClick={() => setFilter(id)}>{label}</button>)}</div>}
    <div className="utility-list">{loading && <div className="loading-line"><Loader2 className="spin" size={17} />正在加载</div>}{!loading && !items.length && <div className="empty-utility"><Search size={26} /><p>{mode === 'tasks' ? '没有符合条件的待办' : '还没有提醒'}</p></div>}{!loading && mode === 'tasks' && items.map((item) => <button className={`task-row ${item.is_completed ? 'completed' : ''}`} key={String(item.id)} onClick={() => onOpenNote(String(item.note_id))}><span className="task-check" onClick={(event) => { event.stopPropagation(); void toggleTask(String(item.id), Boolean(item.is_completed)); }}>{item.is_completed ? <Check size={14} /> : null}</span><span className="task-copy"><strong>{String(item.text)}</strong><small>{String(item.note_title)}{item.due_at ? ` · ${new Date(String(item.due_at)).toLocaleDateString('zh-CN')}` : ''}</small></span><span className={`priority ${String(item.priority)}`} /></button>)}{!loading && mode === 'reminders' && items.map((item) => <div className="reminder-row" key={String(item.id)}><div className="reminder-time"><CalendarClock size={17} /><strong>{new Date(String(item.snoozed_until || item.remind_at)).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</strong></div><button className="reminder-copy" onClick={() => item.note_id && onOpenNote(String(item.note_id))}><strong>{String(item.note_title || item.task_text || '提醒')}</strong><small>{item.repeat_rule ? `重复：${String(item.repeat_rule)}` : '一次性提醒'}</small></button><div className="row-actions"><button className="icon-button" title="稍后提醒" onClick={() => void reminderAction(String(item.id), 'snooze')}><Clock3 size={15} /></button><button className="icon-button" title="完成" onClick={() => void reminderAction(String(item.id), 'complete')}><Check size={15} /></button><button className="icon-button" title="取消" onClick={() => void reminderAction(String(item.id), 'cancel')}><X size={15} /></button></div></div>)}</div>
  </section>;
}

