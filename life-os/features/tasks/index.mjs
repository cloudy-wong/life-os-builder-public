// 任务视图：筛选（状态/到期/标签）、排序（优先级/到期/创建/标题）、搜索、新建/编辑/完成/删除（进回收站）、详情与子任务。
import { drawListWindow, ensureVisible, clamp, stringWidth, truncateToWidth } from '../../core/tui/widgets.mjs';
import { PageHeader, FilterBar, RichText, ScrollInfo, Text } from '../../core/tui/components.mjs';
import { FormModal, ConfirmModal, modalFrame } from '../../core/tui/modals.mjs';
import { sanitizeText } from '../../core/tui/screen.mjs';
import { localDateKey, addDaysKey, isValidDateKey } from '../../core/storage/datetime.mjs';
import {
  PRIORITY_LABELS, PRIORITY_RANK, STATUS_LABELS, SORT_LABELS, FILTER_LABELS, TASK_FILTERS, TASK_SORTS,
  createTask, updateTask, deleteTask, toggleDone as toggleTaskDone, toggleSubtask, addSubtask,
  filterToQuery, listTaskTags, countTasksByFilter, queryTasks,
} from '../../services/tasks.mjs';

export { PRIORITY_LABELS, PRIORITY_RANK, STATUS_LABELS };

function parseTags(text) {
  return [...new Set(String(text || '').split(/[,，\s]+/).map((s) => s.trim().replace(/^#+/, '')).filter(Boolean))];
}

function subtasksToText(subtasks) {
  return (subtasks || []).map((s) => `${s.done ? '[x]' : '[ ]'} ${s.title}`).join('\n');
}

function textToSubtasks(text, existing = []) {
  const old = new Map(existing.map((s) => [s.title, s]));
  return String(text || '').split('\n').map((line) => line.replace(/\s+$/u, '')).filter((line) => line.trim() !== '').map((line) => {
    const m = /^\[(x|X| )?\]\s*(.*)$/.exec(line.trim());
    const done = m ? m[1] === 'x' || m[1] === 'X' : false;
    const title = (m ? m[2] : line).trim();
    const prev = old.get(title);
    return { id: prev ? prev.id : undefined, title: title || '（未命名）', done };
  }).filter((s) => s.title !== '（未命名）');
}

/** 任务详情模态框：展示全部字段与备注；↑↓ 选择子任务，Space 切换子任务完成。 */
export class TaskDetailModal {
  constructor({ store, taskId, onClose = null }) {
    this.kind = 'task-detail';
    this.store = store;
    this.taskId = taskId;
    this.onClose = onClose;
    this.cursor = 0;
    this.scroll = 0;
  }

  task() { return this.store.find('tasks', this.taskId); }

  _lines(task) {
    const lines = [];
    lines.push(`标题：${task.title}`);
    lines.push(`状态：${STATUS_LABELS[task.status] || task.status}    优先级：${PRIORITY_LABELS[task.priority] || task.priority}`);
    lines.push(`截止：${task.dueDate || '无'}    计划：${task.scheduledDate || '无'}    预估：${task.estimateMinutes === null || task.estimateMinutes === undefined ? '未设置' : `${task.estimateMinutes} 分钟`}`);
    lines.push(`标签：${(task.tags || []).length ? task.tags.map((x) => `#${x}`).join(' ') : '无'}`);
    lines.push(`创建：${task.createdAt || '-'}    更新：${task.updatedAt || '-'}`);
    lines.push('');
    lines.push(`── 子任务（${task.subtasks.filter((s) => s.done).length}/${task.subtasks.length}）──`);
    if (task.subtasks.length) {
      for (const s of task.subtasks) lines.push(`${s.done ? '[x]' : '[ ]'} ${s.title}`);
      lines.push('（↑↓ 选择子任务，Space 切换完成，a 新增子任务）');
    } else lines.push('（无子任务，按 a 新增）');
    lines.push('');
    lines.push('── 备注 ──');
    if (task.notes && task.notes.trim()) for (const l of String(task.notes).split('\n')) lines.push(l === '' ? '' : `  ${l}`);
    else lines.push('  （无备注）');
    return lines;
  }

  render(app, screen) {
    const theme = app.theme;
    const task = this.task();
    const w = Math.max(20, Math.min(screen.cols - 4, 74));
    const h = Math.max(6, Math.min(screen.rows - 2, 22));
    const rect = modalFrame(app, screen, { title: '任务详情', width: w, height: h });
    if (!task) { Text(screen, rect.x, rect.y, '任务已不存在，按 Esc 关闭。', rect.w, theme.style('muted')); return; }
    const lines = this._lines(task).map((l) => sanitizeText(l));
    const visible = rect.h - 1;
    this.scroll = clamp(this.scroll, 0, Math.max(0, lines.length - visible));
    const subStart = 7;
    for (let i = 0; i < visible; i += 1) {
      const idx = this.scroll + i;
      const line = lines[idx];
      if (line === undefined) break;
      let text = line;
      let style = theme.style('base');
      if (idx >= subStart && idx < subStart + task.subtasks.length) {
        const si = idx - subStart;
        if (si === this.cursor) { text = `> ${line}`; style = theme.style('selected'); }
      }
      if (idx === 0) style = theme.style('title');
      Text(screen, rect.x, rect.y + i, text, rect.w, style);
    }
    Text(screen, rect.x, rect.y + rect.h - 1, 'Esc 关闭 · ↑↓ 选择子任务 · Space 切换 · a 新增子任务', rect.w, theme.style('muted'));
  }

  async handleKey(app, key) {
    const task = this.task();
    if (!task) { if (key === 'Escape' || key === 'Enter') app.closeModal(this); return; }
    const subs = task.subtasks;
    if (key === 'Escape' || key === 'Enter' || key === 'q') { app.closeModal(this); return; }
    if (key === 'Up' || key === 'k') { if (subs.length) this.cursor = clamp(this.cursor - 1, 0, subs.length - 1); return; }
    if (key === 'Down' || key === 'j') { if (subs.length) this.cursor = clamp(this.cursor + 1, 0, subs.length - 1); return; }
    if (key === 'PageUp') { this.scroll = Math.max(0, this.scroll - 5); return; }
    if (key === 'PageDown') { this.scroll += 5; return; }
    if (key === 'Space' || key === 'x') {
      const s = subs[clamp(this.cursor, 0, Math.max(0, subs.length - 1))];
      if (!s) { app.notify('还没有子任务，按 a 新增', 'info'); return; }
      try { toggleSubtask(this.store, task.id, s.id); } catch (err) { app.notify(err.message, 'error'); }
      return;
    }
    if (key === 'a') {
      app.openModal(new FormModal({
        title: '新增子任务',
        fields: [{ name: 'title', label: '子任务标题', type: 'text', value: '', required: true }],
        onSave: async (values) => {
          addSubtask(this.store, task.id, values.title);
          this.cursor = Math.max(0, this.task().subtasks.length - 1);
          app.notify(`已添加子任务：${values.title.trim()}`, 'ok');
        },
      }));
      return;
    }
  }
}

export class TasksView {
  constructor({ store, bus, ctx = null }) {
    this.id = 'tasks';
    this.title = '任务';
    this.store = store;
    this.bus = bus;
    this.ctx = ctx;
    this.filter = 'open';
    this.sort = 'priority';
    this.tag = '';
    this.query = '';
    this.searching = false;
    this.cursor = 0;
    this.scroll = 0;
    this._lastList = [];
    this._visibleCache = null;
    this._countCache = null;
    this._unregs = [];
  }

  activate(app) {
    if (this._unregs.length === 0) this._registerCommands(app);
  }

  deactivate() {
    this.searching = false;
  }

  reload() { this.query = this.query.trim(); }

  _registerCommands(app) {
    const bus = this.bus || app.bus;
    const reg = (def) => this._unregs.push(bus.register(def));
    reg({ id: 'task.new', title: '新建任务', keys: ['n'], group: '任务', views: ['tasks'], description: '创建任务：标题、优先级、截止日期、项目、标签、子任务', run: async (a) => this.openForm(a, null) });
    reg({ id: 'task.edit', title: '编辑任务', keys: ['e'], group: '任务', views: ['tasks'], description: '编辑当前选中的任务', enabled: () => !!this.selected(), run: async (a) => this.openForm(a, this.selected()) });
    reg({ id: 'task.details', title: '查看任务详情', keys: ['Enter'], group: '任务', views: ['tasks'], description: '查看备注、子任务，并可切换子任务完成', enabled: () => !!this.selected(), run: async (a) => this.showDetails(a) });
    reg({ id: 'task.toggle', title: '切换完成 / 重新打开', keys: ['Space'], group: '任务', views: ['tasks'], description: '标记选中任务完成，或把已完成任务重新打开', enabled: () => !!this.selected(), run: async (a) => this.onToggle(a) });
    reg({ id: 'task.delete', title: '删除任务（移入回收站）', keys: ['d'], group: '任务', views: ['tasks'], description: '删除前确认；可在回收站恢复', enabled: () => !!this.selected(), run: async (a) => this.deleteSelected(a) });
    reg({ id: 'task.search', title: '搜索任务', keys: ['/'], group: '任务', views: ['tasks'], description: '按标题 / 备注 / 标签 / 子任务过滤；Enter 或 Esc 结束', enabled: () => !this.searching, run: async () => { this.searching = true; } });
    reg({ id: 'task.filter.next', title: '切换筛选', keys: ['f'], group: '任务', views: ['tasks'], description: '在 进行中 / 今日到期 / 已逾期 / 已完成 / 全部 之间切换', run: async () => { const i = TASK_FILTERS.indexOf(this.filter); this.filter = TASK_FILTERS[(i + 1) % TASK_FILTERS.length]; this._resetCursor(); } });
    reg({ id: 'task.sort.next', title: '切换排序', keys: ['s'], group: '任务', views: ['tasks'], description: '排序：优先级 → 到期日 → 创建时间 → 标题', run: async (a) => { const i = TASK_SORTS.indexOf(this.sort); this.sort = TASK_SORTS[(i + 1) % TASK_SORTS.length]; this._resetCursor(); a.notify(`排序：${SORT_LABELS[this.sort]}`, 'info'); } });
    reg({ id: 'task.filter.tag', title: '按标签筛选', keys: ['t'], group: '任务', views: ['tasks'], description: '循环切换标签筛选（全部标签 → 各标签）', run: async (a) => { const tags = listTaskTags(this.store); if (!tags.length) { a.notify('还没有任何标签：编辑任务时可在“标签”里添加', 'info'); return; } const cur = this.tag ? tags.indexOf(this.tag) : -1; this.tag = cur + 1 >= tags.length ? '' : tags[cur + 1]; this._resetCursor(); a.notify(this.tag ? `标签筛选：#${this.tag}` : '标签筛选：全部', 'info'); } });
    reg({ id: 'task.filter.clear', title: '清除搜索与筛选', keys: ['Backspace'], group: '任务', views: ['tasks'], hidden: true, run: async () => { this.query = ''; this.filter = 'open'; this.tag = ''; this._resetCursor(); } });
    reg({ id: 'task.new.quick', title: '快速新建任务（仅标题）', group: '任务', views: ['tasks'], hidden: true, run: async (a) => this.quickAdd(a) });
  }

  _resetCursor() { this.cursor = 0; this.scroll = 0; }

  _all() {
    return this.store.list('tasks').filter((t) => !t.deletedAt);
  }

  _projectName(id) {
    if (!id) return '';
    const p = this.store.list('projects').find((x) => x.id === id);
    return p ? p.name : '';
  }

  _visible() {
    const today = localDateKey(this.store.now());
    // 任务视图每一帧都要取列表和计数；同一 revision 下复用筛选/排序结果，避免每次重绘都对上万条任务重新排序。
    const key = `${this.store.revision}|${today}|${this.filter}|${this.sort}|${this.tag}|${this.query}`;
    if (!this._visibleCache || this._visibleCache.key !== key) {
      this._visibleCache = { key, list: queryTasks(this.store, filterToQuery(this.filter, { today, search: this.query, tag: this.tag, sort: this.sort })) };
    }
    return this._lastList = this._visibleCache.list;
  }

  _counts(today) {
    const key = `${this.store.revision}|${today}`;
    if (!this._countCache || this._countCache.key !== key) {
      this._countCache = { key, value: countTasksByFilter(this.store, today) };
    }
    return this._countCache.value;
  }

  selected() {
    const list = this._visible();
    return list[clamp(this.cursor, 0, Math.max(0, list.length - 1))] || null;
  }

  hints() {
    if (this.searching) return [['输入', '搜索标题/备注/标签'], ['Enter/Esc', '结束搜索'], ['Backspace', '删除字符']];
    return [['n', '新建'], ['Enter', '详情'], ['Space', '完成'], ['e', '编辑'], ['d', '删除'], ['f', '筛选'], ['/','搜索'], ['?', '帮助']];
  }

  getHelp() {
    return [
      '筛选：进行中=未完成；今日到期=dueDate 为今天且未完成；已逾期=dueDate 早于今天且未完成；已完成=status=done。',
      '排序：按 s 在 优先级 / 到期日 / 创建时间 / 标题 之间切换；按 t 用标签筛选；Backspace 清除搜索与筛选。',
      '删除会移入回收站（9 回收站可恢复）。子任务：在详情（Enter）里 ↑↓ 选择、Space 切换，或编辑表单中每行一个、已完成行首写 [x]。',
    ];
  }

  /** 当前视图的二级菜单：筛选是单选标签，排序/标签/搜索与操作命令共用同一套焦点样式。 */
  toolbar(app) {
    const counts = this._counts(localDateKey(this.store.now()));
    const filterItems = TASK_FILTERS.map((f) => ({
      id: `task-filter-${f}`, label: `${FILTER_LABELS[f]} ${counts[f] ?? 0}`, group: '筛选', active: this.filter === f,
      run: () => { this.filter = f; this.searching = false; this._resetCursor(); },
    }));
    return [
      ...filterItems,
      { id: 'task-sort', label: `排序:${SORT_LABELS[this.sort]}`, group: '筛选', command: 'task.sort.next' },
      { id: 'task-tag', label: `标签:${this.tag ? `#${this.tag}` : '全部'}`, group: '筛选', command: 'task.filter.tag' },
      { id: 'task-search', label: '搜索', group: '筛选', command: 'task.search' },
      { id: 'task-new', label: '新建', group: '操作', command: 'task.new' },
      { id: 'task-details', label: '详情', group: '操作', command: 'task.details' },
      { id: 'task-edit', label: '编辑', group: '操作', command: 'task.edit' },
      { id: 'task-toggle', label: '完成/重开', group: '操作', command: 'task.toggle' },
      { id: 'task-delete', label: '删除', group: '操作', command: 'task.delete' },
    ];
  }

  wantsRawInput() { return this.searching; }

  async handleKey(key, app) {
    if (this.searching) {
      if (key === 'Escape' || key === 'Enter') { this.searching = false; this._resetCursor(); return true; }
      if (key === 'Backspace') { this.query = Array.from(this.query).slice(0, -1).join(''); this._resetCursor(); return true; }
      if (key === 'Space' || key === ' ') { this.query += ' '; this._resetCursor(); return true; }
      if (typeof key === 'string' && key.length === 1 && !/^[\x00-\x1f]$/.test(key)) { this.query += key; this._resetCursor(); return true; }
      if (key === 'Up') { this._move(-1); return true; }
      if (key === 'Down') { this._move(1); return true; }
      if (key === 'PageUp') { this._page(-1, app); return true; }
      if (key === 'PageDown') { this._page(1, app); return true; }
      return true;
    }
    switch (key) {
      case 'Down': case 'j': this._move(1); return true;
      case 'Up': case 'k': this._move(-1); return true;
      case 'PageDown': this._page(1, app); return true;
      case 'PageUp': this._page(-1, app); return true;
      case 'Home': case 'g': this.cursor = 0; this.scroll = 0; return true;
      case 'End': case 'G': { const n = this._visible().length; this.cursor = Math.max(0, n - 1); return true; }
      case 'Escape': if (this.query || this.tag) { this.query = ''; this.tag = ''; this._resetCursor(); return true; } return false;
      default: return false;
    }
  }

  _move(delta) {
    const n = this._visible().length;
    if (n === 0) { this.cursor = 0; return; }
    this.cursor = clamp(this.cursor + delta, 0, n - 1);
  }

  _page(dir, app) {
    const n = this._visible().length;
    if (n === 0) return;
    const step = Math.max(3, (app ? app.rows : 30) - 14);
    this.cursor = clamp(this.cursor + dir * step, 0, n - 1);
  }

  render(app, screen, rect) {
    const theme = app.theme;
    const today = localDateKey(this.store.now());
    const padX = rect.w >= 56 ? 2 : 1;
    const x0 = rect.x + padX;
    const w0 = Math.max(4, rect.w - padX * 2);
    // 页面标题带：统一组件给出图标 + 标题 + 右侧元信息
    let y = PageHeader(screen, { x: rect.x, y: rect.y, w: rect.w, h: 1 }, {
      theme, title: '任务', icon: theme.unicode ? '✓' : '#', meta: `${this.query ? `搜索“${this.query}”` : '全部任务'} · 排序 ${SORT_LABELS[this.sort]}`,
    });
    const list = this._visible();
    // 搜索框只在输入时出现；筛选、排序和动作由二级菜单承载，页面里不再重复快捷键说明。
    if (this.searching) {
      Text(screen, x0, y, `搜索：${this.query}▏`, w0, theme.style('inputFocus'));
      y += 2;
    } else {
      y += 1;
    }

    const listH = Math.max(3, rect.y + rect.h - y - 1);
    this.cursor = clamp(this.cursor, 0, Math.max(0, list.length - 1));
    this.scroll = ensureVisible(this.cursor, this.scroll, listH, list.length);
    const listRect = { x: x0, y, w: w0, h: listH };
    drawListWindow(screen, listRect, {
      items: list, cursor: this.cursor, scroll: this.scroll, theme,
      emptyText: this.query ? `没有匹配“${this.query}”的任务。` : this.tag ? `没有标签 #${this.tag} 下的任务。` : '这个筛选下没有任务，可切换筛选或新建任务。',
      renderRow: (t, idx, selected) => {
        const mark = t.status === 'done' ? '[x]' : t.status === 'cancelled' ? '[-]' : '[ ]';
        const pri = t.priority === 'medium' ? ' · ' : ` ${t.priority === 'urgent' ? '!' : '^'}${PRIORITY_LABELS[t.priority]} `;
        let due = '';
        if (t.dueDate) {
          const overdue = t.status === 'open' && t.dueDate < today;
          due = `  截止 ${t.dueDate === today ? '今天' : t.dueDate === addDaysKey(today, 1) ? '明天' : t.dueDate}${overdue ? ' (已逾期)' : ''}`;
        }
        const proj = this._projectName(t.projectId);
        const sub = (t.subtasks && t.subtasks.length) ? `  [${t.subtasks.filter((s) => s.done).length}/${t.subtasks.length}]` : '';
        const tagText = (t.tags && t.tags.length) ? `  #${t.tags.join(' #')}` : '';
        const sched = t.status === 'open' && t.scheduledDate ? `  计划 ${t.scheduledDate === today ? '今天' : t.scheduledDate}` : '';
        return `${mark} ${pri}${t.title}${sub}${due}${sched}${proj ? `  @${proj}` : ''}${tagText}`;
      },
    });
    if (list.length > listH) {
      ScrollInfo(screen, { x: x0, y, w: w0, h: listH + 1 }, { theme, current: this.cursor, total: list.length });
    }
  }

  _formFields(task) {
    const t = task || {};
    const projects = this.store.list('projects').filter((p) => !p.deletedAt);
    const projectOptions = [{ label: '（无项目）', value: '' }, ...projects.map((p) => ({ label: p.name, value: p.id }))];
    const statusOptions = [{ label: '进行中', value: 'open' }, { label: '已完成', value: 'done' }, { label: '已取消', value: 'cancelled' }];
    return [
      { name: 'title', label: '标题', type: 'text', value: t.title || '', required: true, hint: '必填' },
      { name: 'notes', label: '备注', type: 'textarea', value: t.notes || '', hint: '多行；Enter 换行' },
      { name: 'priority', label: '优先级', type: 'select', value: t.priority || 'medium', options: Object.entries(PRIORITY_LABELS).map(([value, label]) => ({ label, value })) },
      { name: 'status', label: '状态', type: 'select', value: t.status || 'open', options: statusOptions },
      { name: 'dueDate', label: '截止日期', type: 'text', value: t.dueDate || '', placeholder: 'YYYY-MM-DD，可留空', hint: '格式 YYYY-MM-DD，留空表示无截止日期' },
      { name: 'scheduledDate', label: '计划日期', type: 'text', value: t.scheduledDate || '', placeholder: 'YYYY-MM-DD，可留空' },
      { name: 'projectId', label: '项目', type: 'select', value: t.projectId || '', options: projectOptions },
      { name: 'tags', label: '标签', type: 'text', value: (t.tags || []).join(', '), placeholder: '用逗号或空格分隔' },
      { name: 'estimateMinutes', label: '预估分钟', type: 'number', value: t.estimateMinutes === null || t.estimateMinutes === undefined ? '' : String(t.estimateMinutes), placeholder: '可留空' },
      { name: 'subtasks', label: '子任务', type: 'textarea', value: subtasksToText(t.subtasks), hint: '每行一个；已完成行首写 [x]，例如 [x] 已完成项' },
    ];
  }

  openForm(app, task) {
    const fields = this._formFields(task);
    const editing = !!task;
    app.openModal(new FormModal({
      title: editing ? '编辑任务' : '新建任务',
      fields,
      width: 68,
      help: 'Tab/↑↓ 切换字段 · 空格或←→ 切换选项 · Ctrl-S 保存 · Esc 取消',
      onSave: async (values) => {
        const title = values.title.trim();
        if (!title) throw new Error('标题不能为空');
        if (values.dueDate.trim() && !isValidDateKey(values.dueDate.trim())) throw new Error('截止日期格式应为 YYYY-MM-DD（如 2026-12-31），或留空');
        if (values.scheduledDate.trim() && !isValidDateKey(values.scheduledDate.trim())) throw new Error('计划日期格式应为 YYYY-MM-DD，或留空');
        let estimate = null;
        if (values.estimateMinutes.trim() !== '') {
          if (!/^\d+$/.test(values.estimateMinutes.trim())) throw new Error('预估分钟必须是非负整数，或留空');
          estimate = Number.parseInt(values.estimateMinutes.trim(), 10);
        }
        const payload = {
          title,
          notes: values.notes,
          priority: values.priority,
          status: values.status,
          dueDate: values.dueDate.trim() || null,
          scheduledDate: values.scheduledDate.trim() || null,
          projectId: values.projectId || null,
          tags: parseTags(values.tags),
          estimateMinutes: estimate,
          subtasks: textToSubtasks(values.subtasks, task ? task.subtasks : []),
        };
        let saved;
        try {
          saved = editing ? updateTask(this.store, task.id, payload) : createTask(this.store, { ...payload, order: this._all().length });
        } catch (err) {
          throw new Error(err && err.message ? err.message : String(err));
        }
        app.notify(editing ? `已保存任务：${saved.title}` : `已新建任务：${saved.title}`, 'ok');
        if (!editing) {
          // 确保新任务在当前筛选下可见：切到“进行中”并清除搜索/标签
          this.filter = 'open';
          this.query = '';
          this.tag = '';
          this.searching = false;
          const list = this._visible();
          const idx = list.findIndex((t) => t.id === saved.id);
          this.cursor = idx >= 0 ? idx : 0;
        } else {
          this.cursor = clamp(this.cursor, 0, Math.max(0, this._visible().length - 1));
        }
      },
    }));
  }

  quickAdd(app) {
    app.openModal(new FormModal({
      title: '快速新建任务',
      fields: [{ name: 'title', label: '标题', type: 'text', value: '', required: true }],
      help: '只填标题即可创建；之后按 e 补充细节。',
      onSave: async (values) => {
        const saved = createTask(this.store, { title: values.title, status: 'open', priority: 'medium', subtasks: [], order: this._all().length });
        app.notify(`已新建任务：${saved.title}`, 'ok');
        this.filter = 'open'; this.query = ''; this.tag = ''; this.searching = false;
        const idx = this._visible().findIndex((t) => t.id === saved.id);
        this.cursor = idx >= 0 ? idx : 0;
      },
    }));
  }

  async onToggle(app) {
    const t = this.selected();
    if (!t) return;
    try {
      const updated = toggleTaskDone(this.store, t.id);
      app.notify(updated.status === 'done' ? `已完成：${updated.title}` : `重新打开：${updated.title}`, 'ok');
    } catch (err) { app.notify(err.message, 'error'); }
    this.cursor = clamp(this.cursor, 0, Math.max(0, this._visible().length - 1));
  }

  deleteSelected(app) {
    const t = this.selected();
    if (!t) return;
    app.openModal(new ConfirmModal({
      title: '删除任务',
      message: `将“${t.title}”移入回收站？\n可以在回收站（9）中恢复。`,
      confirmLabel: '移入回收站', cancelLabel: '取消', danger: true,
      onConfirm: async () => {
        deleteTask(this.store, t.id);
        app.notify(`已移入回收站：${t.title}`, 'info');
        this.cursor = clamp(this.cursor, 0, Math.max(0, this._visible().length - 1));
      },
    }));
  }

  showDetails(app) {
    const t = this.selected();
    if (!t) return;
    app.openModal(new TaskDetailModal({ store: this.store, taskId: t.id }));
  }
}

export function registerTasks(ctx) {
  const view = new TasksView({ store: ctx.store, bus: ctx.bus, ctx });
  ctx.registerView(view);
  return view;
}
