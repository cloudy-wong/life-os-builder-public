// 笔记 / 日记视图：浏览、Markdown 预览、自动保存编辑器、置顶、筛选、搜索、草稿恢复。
import { clamp, truncateToWidth, stringWidth } from '../../core/tui/widgets.mjs';
import { drawListWindow } from '../../core/tui/widgets.mjs';
import { PageHeader, FilterBar, RichText, Divider, EmptyState, Text } from '../../core/tui/components.mjs';
import { ConfirmModal, InfoModal, ListPickerModal } from '../../core/tui/modals.mjs';
import { sanitizeText } from '../../core/tui/screen.mjs';
import { localDateKey } from '../../core/storage/datetime.mjs';
import {
  NOTE_TYPES, NOTE_TYPE_LABELS, listNotes, listNoteTags, listNoteDates, noteCounts,
  getNote, deleteNote, togglePin, listDrafts, getDraft, clearNoteDrafts,
} from '../../services/notes.mjs';
import { NoteEditorModal } from './editor.mjs';
import { MarkdownViewerModal } from '../markdown/viewer.mjs';

const TYPE_FILTERS = ['all', ...NOTE_TYPES];
const TYPE_FILTER_LABELS = { all: '全部', note: '笔记', journal: '日记', quick: '随手笔记' };
// 'j' 用于“写今天的日记”，'k' 上移，避免与命令键冲突

export class NotesView {
  constructor({ store, bus, ctx = null }) {
    this.id = 'notes';
    this.title = '笔记';
    this.store = store;
    this.bus = bus;
    this.ctx = ctx;
    this.typeFilter = 'all';
    this.tag = '';
    this.dateFilter = '';
    this.query = '';
    this.searching = false;
    this.cursor = 0;
    this.scroll = 0;
    this._lastList = [];
    this._unregs = [];
  }

  activate(app) {
    if (this._unregs.length === 0) this._registerCommands(app);
  }

  deactivate() { this.searching = false; }

  _resetCursor() { this.cursor = 0; this.scroll = 0; }

  _registerCommands(app) {
    const bus = this.bus || app.bus;
    const reg = (def) => this._unregs.push(bus.register(def));
    const V = ['notes'];
    reg({ id: 'note.new', title: '新建笔记（Markdown 编辑器）', keys: ['n'], group: '笔记', views: V, description: '新建 Markdown 笔记：输入即存草稿，停止输入后自动保存', run: async (a) => this.openEditor(a, { focus: 'title' }) });
    reg({ id: 'note.new.journal', title: '写今天的日记', keys: ['j'], group: '笔记', views: V, description: '以今天的日期新建一篇日记', enabled: () => !this.searching, run: async (a) => this.openEditor(a, { initial: { type: 'journal', date: localDateKey(this.store.now()) }, focus: 'content' }) });
    reg({ id: 'note.new.quick', title: '随手记', keys: ['q'], group: '笔记', views: V, description: '直接输入正文的随手笔记，标题自动取首行', enabled: () => !this.searching, run: async (a) => this.openEditor(a, { initial: { type: 'quick' }, focus: 'content' }) });
    reg({ id: 'note.preview', title: 'Markdown 预览', keys: ['Enter', 'v'], group: '笔记', views: V, description: '渲染选中笔记的 Markdown（标题、列表、表格、代码块、引用）', enabled: () => !!this.selected(), run: async (a) => this.preview(a) });
    reg({ id: 'note.edit', title: '编辑笔记', keys: ['e'], group: '笔记', views: V, description: '打开自动保存编辑器', enabled: () => !!this.selected(), run: async (a) => { const n = this.selected(); if (n) this.openEditor(a, { noteId: n.id }); } });
    reg({ id: 'note.pin', title: '置顶 / 取消置顶', keys: ['p'], group: '笔记', views: V, description: '置顶的笔记排在列表最前', enabled: () => !!this.selected(), run: async (a) => this.onPin(a) });
    reg({ id: 'note.delete', title: '删除笔记（移入回收站）', keys: ['d'], group: '笔记', views: V, description: '删除前确认；可在回收站恢复', enabled: () => !!this.selected(), run: async (a) => this.deleteSelected(a) });
    reg({ id: 'note.search', title: '搜索笔记', keys: ['/'], group: '笔记', views: V, description: '按标题 / 正文 / 标签过滤；Enter 或 Esc 结束', enabled: () => !this.searching, run: async () => { this.searching = true; } });
    reg({ id: 'note.filter.type', title: '按类型筛选', keys: ['f'], group: '笔记', views: V, description: '循环切换 全部 / 笔记 / 日记 / 随手笔记', run: async (a) => { const i = TYPE_FILTERS.indexOf(this.typeFilter); this.typeFilter = TYPE_FILTERS[(i + 1) % TYPE_FILTERS.length]; this._resetCursor(); a.notify(`类型筛选：${TYPE_FILTER_LABELS[this.typeFilter]}`, 'info'); } });
    reg({ id: 'note.filter.tag', title: '按标签筛选', keys: ['t'], group: '笔记', views: V, description: '循环切换标签筛选', run: async (a) => { const tags = listNoteTags(this.store); if (!tags.length) { a.notify('还没有任何标签：编辑笔记时可在“标签”里添加', 'info'); return; } const cur = this.tag ? tags.indexOf(this.tag) : -1; this.tag = cur + 1 >= tags.length ? '' : tags[cur + 1]; this._resetCursor(); a.notify(this.tag ? `标签筛选：#${this.tag}` : '标签筛选：全部', 'info'); } });
    reg({ id: 'note.filter.date', title: '按日期筛选', keys: ['c'], group: '笔记', views: V, description: '循环切换笔记日期筛选（全部 → 各日期 → 今天）', run: async (a) => { const today = localDateKey(this.store.now()); const dates = listNoteDates(this.store); if (!dates.includes(today)) dates.unshift(today); const cur = this.dateFilter ? dates.indexOf(this.dateFilter) : -1; const next = cur + 1 >= dates.length ? '' : dates[cur + 1]; this.dateFilter = next; this._resetCursor(); a.notify(next ? `日期筛选：${next}` : '日期筛选：全部', 'info'); } });
    reg({ id: 'note.filter.clear', title: '清除搜索与筛选', keys: ['Backspace'], group: '笔记', views: V, hidden: true, run: async () => { this.query = ''; this.typeFilter = 'all'; this.tag = ''; this.dateFilter = ''; this._resetCursor(); } });
    reg({ id: 'note.drafts', title: '未完成的草稿', keys: ['D'], group: '笔记', views: V, description: '恢复上次未保存完成的编辑草稿（也可在再编辑同一笔记时自动恢复）', enabled: () => !this.searching, run: async (a) => this.openDrafts(a) });
  }

  _visible() {
    if (this.tag && !listNoteTags(this.store).includes(this.tag)) this.tag = '';
    const type = this.typeFilter === 'all' ? 'all' : this.typeFilter;
    this._lastList = listNotes(this.store, { query: this.query, type, tag: this.tag, date: this.dateFilter || undefined });
    return this._lastList;
  }

  selected() {
    const list = this._visible();
    return list[clamp(this.cursor, 0, Math.max(0, list.length - 1))] || null;
  }

  hints() {
    if (this.searching) return [['输入', '搜索标题/正文/标签'], ['Enter/Esc', '结束搜索'], ['Backspace', '删除字符']];
    return [['n', '新建'], ['j', '日记'], ['q', '随手记'], ['Enter', '预览'], ['e', '编辑'], ['p', '置顶'], ['d', '删除'], ['/', '搜索'], ['f', '类型'], ['D', '草稿'], ['?', '帮助']];
  }

  getHelp() {
    return [
      '笔记类型：笔记、日记（默认今天日期）、随手笔记（直接输入正文，标题自动取首行）。编辑器为 Markdown，支持标题、列表、任务、引用、表格、代码块与链接。',
      '编辑器：输入会即时保存草稿；停止输入约 0.3 秒后自动保存为正式笔记并清理草稿；Ctrl-S 立即保存；Esc 保存并关闭。异常中断后草稿保留，下次编辑同一笔记或按 D 可恢复。',
      '按 / 搜索，f 切换类型，t 切换标签，c 切换日期，Backspace 清除全部筛选；p 置顶；d 移入回收站（9 可恢复）；Enter 或 v 预览 Markdown。',
      '预览中：↑↓ 或 j/k 滚动，PgUp/PgDn 翻页，Home/g 到顶部，End/G 到底部，Esc 返回。',
    ];
  }

  toolbar(app) {
    const counts = noteCounts(this.store);
    return [
      ...TYPE_FILTERS.map((t) => ({
        id: `note-type-${t}`, label: `${TYPE_FILTER_LABELS[t]} ${counts[t] ?? 0}`, group: '筛选', active: this.typeFilter === t,
        run: () => { this.typeFilter = t; this.searching = false; this._resetCursor(); },
      })),
      { id: 'note-tag', label: `标签:${this.tag ? `#${this.tag}` : '全部'}`, group: '筛选', command: 'note.filter.tag' },
      { id: 'note-date', label: `日期:${this.dateFilter || '全部'}`, group: '筛选', command: 'note.filter.date' },
      { id: 'note-search', label: '搜索', group: '筛选', command: 'note.search' },
      { id: 'note-new', label: '新建', group: '操作', command: 'note.new' },
      { id: 'note-journal', label: '写日记', group: '操作', command: 'note.new.journal' },
      { id: 'note-quick', label: '随手记', group: '操作', command: 'note.new.quick' },
      { id: 'note-preview', label: '预览', group: '操作', command: 'note.preview' },
      { id: 'note-edit', label: '编辑', group: '操作', command: 'note.edit' },
      { id: 'note-pin', label: '置顶', group: '操作', command: 'note.pin' },
      { id: 'note-delete', label: '删除', group: '操作', command: 'note.delete' },
      { id: 'note-drafts', label: '草稿', group: '操作', command: 'note.drafts' },
    ];
  }

  wantsRawInput() { return this.searching; }

  async handleKey(key, app) {
    if (this.searching) {
      if (key === 'Escape' || key === 'Enter') { this.searching = false; this._resetCursor(); return true; }
      if (key === 'Backspace') { this.query = Array.from(this.query).slice(0, -1).join(''); this._resetCursor(); return true; }
      if (key === 'Space' || key === ' ') { this.query += ' '; this._resetCursor(); return true; }
      if (typeof key === 'string' && key.length === 1 && !/^[\x00-\x1f]$/.test(key)) { this.query += key; this._resetCursor(); return true; }
      return true;
    }
    const n = this._visible().length;
    switch (key) {
      case 'Down': if (n) this.cursor = clamp(this.cursor + 1, 0, n - 1); return true;
      case 'k': case 'Up': if (n) this.cursor = clamp(this.cursor - 1, 0, n - 1); return true;
      case 'PageDown': if (n) this.cursor = clamp(this.cursor + Math.max(3, (app ? app.rows : 30) - 14), 0, n - 1); return true;
      case 'PageUp': if (n) this.cursor = clamp(this.cursor - Math.max(3, (app ? app.rows : 30) - 14), 0, n - 1); return true;
      case 'Home': case 'g': this.cursor = 0; this.scroll = 0; return true;
      case 'End': case 'G': this.cursor = Math.max(0, n - 1); return true;
      case 'Escape': if (this.query || this.tag || this.dateFilter || this.typeFilter !== 'all') { this.query = ''; this.tag = ''; this.dateFilter = ''; this.typeFilter = 'all'; this._resetCursor(); return true; } return false;
      default: return false;
    }
  }

  openEditor(app, { noteId = null, draftId = null, initial = null, focus = null } = {}) {
    const onSaved = () => { this._resetCursor(); };
    app.openModal(new NoteEditorModal({ store: this.store, noteId, draftId, initial, initialFocus: focus, onSaved }));
  }

  preview(app) {
    const note = this.selected();
    if (!note) return;
    const meta = `${NOTE_TYPE_LABELS[note.type] || note.type}${note.date ? ` · ${note.date}` : ''}${note.tags && note.tags.length ? ` · #${note.tags.join(' #')}` : ''}${note.pinned ? ' · 置顶' : ''}`;
    const body = note.content || '（正文为空）';
    const source = `> ${meta}\n\n${body}`;
    app.openModal(new MarkdownViewerModal({ title: `Markdown 预览 · ${sanitizeText(note.title)}`, source }));
  }

  onPin(app) {
    const note = this.selected();
    if (!note) return;
    try {
      const updated = togglePin(this.store, note.id);
      app.notify(updated.pinned ? `已置顶：${updated.title}` : `已取消置顶：${updated.title}`, 'ok');
      this._resetCursor();
    } catch (err) { app.notify(err.message || String(err), 'error'); }
  }

  deleteSelected(app) {
    const note = this.selected();
    if (!note) return;
    app.openModal(new ConfirmModal({
      title: '删除笔记',
      message: `把「${note.title}」移入回收站？可在回收站中恢复。该笔记未完成的编辑草稿也会被清理。`,
      confirmLabel: '移入回收站', cancelLabel: '取消', danger: true,
      onConfirm: async () => {
        try {
          deleteNote(this.store, note.id);
          clearNoteDrafts(this.store, note.id);
          app.notify(`已移入回收站：${note.title}`, 'ok');
          this._resetCursor();
        } catch (err) { app.notify(err.message || String(err), 'error'); }
      },
    }));
  }

  openDrafts(app) {
    const drafts = listDrafts(this.store);
    if (!drafts.length) { app.notify('没有未完成的草稿', 'info'); return; }
    app.openModal(new ListPickerModal({
      title: '未完成的草稿',
      items: drafts.map((d) => ({
        label: d.title || '（无标题草稿）',
        value: d.id,
        hint: `${NOTE_TYPE_LABELS[d.type] || d.type} · ${d.noteId ? '编辑已有笔记' : '新笔记'} · 最后输入 ${String(d.savedAt || '').slice(5, 16).replace('T', ' ')}`,
      })),
      emptyText: '没有未完成的草稿',
      onSelect: async (id) => {
        const d = getDraft(this.store, id);
        if (!d) { app.notify('草稿已不存在', 'warn'); return; }
        this.openEditor(app, { noteId: d.noteId || null, draftId: d.id });
      },
    }));
  }

  render(app, screen, rect) {
    const theme = app.theme;
    const counts = noteCounts(this.store);
    const list = this._visible();
    this.cursor = clamp(this.cursor, 0, Math.max(0, list.length - 1));
    const padX = rect.w >= 56 ? 2 : 1;
    const x = rect.x + padX;
    const w = Math.max(20, rect.w - padX * 2);
    // 页面标题带；筛选与操作统一由全局二级菜单栏承载。
    let y = PageHeader(screen, { x: rect.x, y: rect.y, w: rect.w, h: 1 }, {
      theme, title: '笔记', icon: theme.unicode ? '▤' : '#', meta: `共 ${list.length} 篇`,
    });
    // 搜索 / 统计行
    if (this.searching) {
      Text(screen, x, y, `搜索：${sanitizeText(this.query)}▏`, w, theme.style('inputFocus'));
    } else {
      RichText(screen, x, y, [
        [`共 ${list.length} 篇`, 'accentAlt'],
        ...(this.query ? [[` · 搜索“${sanitizeText(this.query)}”`, 'warning']] : []),
        ...(this.tag ? [[` · #${sanitizeText(this.tag)}`, 'info']] : []),
        ...(this.dateFilter ? [[` · 日期 ${this.dateFilter}`, 'info']] : []),
      ], w, theme);
    }
    y += 1;
    Divider(screen, x, y, w, theme, { style: 'borderMuted' });
    y += 1;

    const listH = Math.max(1, rect.y + rect.h - y);
    if (list.length === 0) {
      const empty = this.query || this.tag || this.dateFilter || this.typeFilter !== 'all'
        ? '没有匹配的笔记，可清除搜索与筛选。'
        : '还没有笔记，可以新建笔记、写今天的日记或随手记。';
      EmptyState(screen, { x, y, w, h: listH }, { theme, icon: theme.unicode ? '✎' : '?', title: empty });
      return;
    }
    const cur = this.cursor;
    if (cur < this.scroll) this.scroll = cur;
    if (cur >= this.scroll + listH) this.scroll = cur - listH + 1;
    this.scroll = clamp(this.scroll, 0, Math.max(0, list.length - listH));
    drawListWindow(screen, { x, y, w, h: listH }, {
      items: list, cursor: cur, scroll: this.scroll, theme,
      renderRow: (n) => {
        const pin = n.pinned ? '★ ' : '  ';
        const type = `[${NOTE_TYPE_LABELS[n.type] || n.type}]`;
        const date = n.date || '未日期';
        const tags = n.tags && n.tags.length ? `  #${n.tags.join(' #')}` : '';
        return sanitizeText(`${pin}${type} ${n.title}  ·  ${date}${tags}`);
      },
    });
  }
}

export function registerNotes(ctx) {
  const view = new NotesView({ store: ctx.store, bus: ctx.bus, ctx });
  ctx.registerView(view);
  return view;
}

export { NoteEditorModal };
