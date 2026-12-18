// 今日待办（主屏）：聚合今天的任务（逾期/今日到期/今日计划）、习惯打卡与时间块，可直接完成/打卡/切换、查看详情、跳过习惯、一键结转。
// 每次渲染实时计算，切换到其他视图改动数据后返回即最新。
import { clamp, truncateToWidth, stringWidth } from '../../core/tui/widgets.mjs';
import { FormModal, ConfirmModal } from '../../core/tui/modals.mjs';
import { sanitizeText } from '../../core/tui/screen.mjs';
import { Text, Divider, PageHeader, QuickNav, SectionHeader, EmptyState, ScrollInfo } from '../../core/tui/components.mjs';
import { localDateKey } from '../../core/storage/datetime.mjs';
import { aggregateToday, rolloverUnfinished, REASON_LABELS } from '../../services/daily.mjs';
import { checkIn, skipHabit, todaySummary, scheduleLabel } from '../../services/habits.mjs';
import { toggleBlockDone } from '../../services/planning.mjs';
import { toggleDone as toggleTaskDone, PRIORITY_LABELS } from '../../services/tasks.mjs';
import { TaskDetailModal, TasksView } from '../tasks/index.mjs';
import { HabitDetailModal } from '../habits/index.mjs';
import { PlanDetailModal } from '../planning/index.mjs';

const HABIT_MARK = { done: '[x]', skipped: '[-]', pending: '[ ]', notScheduled: '[·]' };

export class TodayView {
  constructor({ store, bus, ctx = null }) {
    this.id = 'home';
    this.title = '今日';
    this.store = store;
    this.bus = bus;
    this.ctx = ctx;
    this.cursor = 0;
    this.scroll = 0;
    this._rows = [];
    this._nav = [];
    this.navCursor = -1;
    this._unregs = [];
    this._taskHelper = null;
  }

  activate(app) {
    if (this._unregs.length === 0) this._registerCommands(app);
  }

  _registerCommands(app) {
    const bus = this.bus || app.bus;
    const reg = (def) => this._unregs.push(bus.register(def));
    const V = ['home'];
    reg({ id: 'today.toggle', title: '完成 / 打卡 / 切换时间块', keys: ['Space'], group: '今日待办', views: V, description: '对选中行：任务→标记完成；习惯→今日打卡；时间块→切换完成（关联任务同步）', enabled: () => this.navCursor < 0 && !!this.selected(), run: async (a) => this.toggleSelected(a) });
    reg({ id: 'today.details', title: '查看详情 / 打开入口', keys: ['Enter'], group: '今日待办', views: V, description: '选中快捷入口时打开对应视图；选中待办时查看任务、习惯或计划详情', enabled: () => !!this.selected() || !!this.selectedNav(), run: async (a) => { if (this.navCursor >= 0) await this.openSelectedNav(a); else this.showDetails(a); } });
    reg({ id: 'today.newtask', title: '新建任务', keys: ['n'], group: '今日待办', views: V, description: '快速新建任务（完整表单）', run: async (a) => this.openTaskForm(a) });
    reg({ id: 'today.skip', title: '跳过选中的习惯（填写原因）', keys: ['x'], group: '今日待办', views: V, description: '仅当选中行是习惯时可用', enabled: () => { const s = this.selected(); return this.navCursor < 0 && !!s && s.type === 'habit'; }, run: async (a) => this.skipSelectedHabit(a) });
    reg({ id: 'today.rollover', title: '一键结转未完成项', keys: ['r'], group: '今日待办', views: V, description: '逾期/过期的未完成任务移到今天；过期日/周/月计划的未完成时间块移到当前对应周期', run: async (a) => this.rollover(a) });
  }

  _today() { return localDateKey(this.store.now()); }

  selected() {
    return this._rows[clamp(this.cursor, 0, Math.max(0, this._rows.length - 1))] || null;
  }

  selectedNav() { return this._nav[this.navCursor] || null; }

  hints() {
    if (this.navCursor >= 0) return [['↑↓', '选择入口'], ['Enter', '打开入口'], ['Esc', '返回待办'], ['?', '帮助']];
    const h = [];
    if (this.selectedNav()) h.push(['↑', '快捷入口']);
    h.push(['Space', '完成/打卡'], ['Enter', '详情']);
    if (this.selected() && this.selected().type === 'habit') h.push(['x', '跳过']);
    h.push(['n', '新建任务'], ['r', '结转'], ['?', '帮助']);
    return h;
  }

  getHelp() {
    return [
      '今日待办汇总：未完成且已逾期或今天到期的任务、计划日期为今天或已过期的任务；今天在计划日内的启用习惯；今天（日计划）、本周（周计划）、本月（月计划）中尚未完成的时间块。',
      'Space：任务标为完成；习惯记录今天打卡（已跳过的习惯打卡会覆盖为已完成）；时间块切换完成并同步它关联的任务。',
      'x：跳过选中的习惯并填写原因（仅选中习惯时可用）；r：一键结转逾期任务与过期计划的未完成时间块（先确认）。',
      'n：新建任务；Enter：查看选中项详情（时间块详情里可新增/编辑/删除/关联任务）。按 Tab 进入任务视图，Shift-Tab 返回。',
    ];
  }

  async handleKey(key, app) {
    const n = this._rows.length;
    const navN = this._nav.length;
    if (this.navCursor >= 0) {
      if (key === 'Down' || key === 'j') { this.navCursor = Math.min(navN - 1, this.navCursor + 1); return true; }
      if (key === 'Up' || key === 'k') { this.navCursor = Math.max(0, this.navCursor - 1); return true; }
      if (key === 'Home') { this.navCursor = 0; return true; }
      if (key === 'End') { this.navCursor = Math.max(0, navN - 1); return true; }
      if (key === 'Escape' && n) { this.navCursor = -1; this.cursor = 0; this.scroll = 0; return true; }
      if (key === 'Enter') { await this.openSelectedNav(app); return true; }
      if (key === 'Down' && !n) return true;
      return false;
    }
    switch (key) {
      case 'Up': case 'k':
        if (this.cursor > 0) { this.cursor -= 1; return true; }
        if (navN) { this.navCursor = navN - 1; return true; }
        return true;
      case 'Down': case 'j': if (n) this.cursor = clamp(this.cursor + 1, 0, n - 1); return true;
      case 'PageDown': if (n) this.cursor = clamp(this.cursor + Math.max(3, (app ? app.rows : 30) - 16), 0, n - 1); return true;
      case 'PageUp': if (n) this.cursor = clamp(this.cursor - Math.max(3, (app ? app.rows : 30) - 16), 0, n - 1); return true;
      case 'Home': case 'g': this.cursor = 0; this.scroll = 0; return true;
      case 'End': case 'G': this.cursor = Math.max(0, n - 1); return true;
      default: return false;
    }
  }

  _buildRows(agg) {
    const rows = [];
    for (const it of agg.tasks.overdue) rows.push({ type: 'task', item: it, section: 'tasks', reason: '逾期' });
    for (const it of agg.tasks.dueToday) rows.push({ type: 'task', item: it, section: 'tasks', reason: '今日到期' });
    for (const it of agg.tasks.scheduledOnly) rows.push({ type: 'task', item: it, section: 'tasks', reason: '今日计划' });
    for (const it of agg.habits) rows.push({ type: 'habit', item: it, section: 'habits' });
    for (const it of agg.blocks.items) rows.push({ type: 'block', item: it, section: 'blocks' });
    return rows;
  }

  _buildNav(agg, openCount, doneToday) {
    const ch = agg.counts.habits; const cb = agg.counts.blocks;
    const sep = [' · ', 'borderMuted'];
    const blockCount = cb.plans;
    return [
      { id: 'tasks', label: '任务', filter: openCount ? 'open' : (doneToday ? 'done' : 'all'), parts: [
        ['进行中 ', 'textMuted'], [`${openCount} 项`, 'info'], sep,
        ['今日到期 ', 'textMuted'], [String(agg.counts.tasks.dueToday), 'warning'], sep,
        ['已逾期 ', 'textMuted'], [String(agg.counts.tasks.overdue), 'danger'], sep,
        ['今日完成 ', 'textMuted'], [String(doneToday), 'success'],
      ] },
      { id: 'habits', label: '习惯', parts: [
        ['今日 ', 'textMuted'], [`${ch.scheduled} 项`, 'info'], sep,
        ['已打卡 ', 'textMuted'], [String(ch.done), 'success'], sep,
        ['待打卡 ', 'textMuted'], [String(ch.pending), 'warning'], sep,
        ['已跳过 ', 'textMuted'], [String(ch.skipped), 'accentWarm'],
      ] },
      { id: 'blocks', label: '时间块', parts: [
        ['待完成 ', 'textMuted'], [String(cb.pending), 'warning'], sep,
        ['已完成 ', 'textMuted'], [String(cb.done), 'success'], sep,
        ['共 ', 'textMuted'], [`${blockCount} 个计划`, 'textMuted'],
      ] },
    ];
  }

  async openSelectedNav(app) {
    const nav = this.selectedNav();
    if (!nav || !app) return;
    if (nav.id === 'tasks') {
      const view = app.views.get('tasks');
      if (view) {
        view.filter = nav.filter;
        view.query = ''; view.tag = ''; view.searching = false;
        if (typeof view._resetCursor === 'function') view._resetCursor();
      }
      await app.activateView('tasks');
    } else if (nav.id === 'habits') {
      await app.activateView('habits');
    } else if (nav.id === 'blocks') {
      const view = app.views.get('planning');
      if (view) {
        view.mode = 'plans'; view.period = 'day';
        view.anchorDate = localDateKey(this.store.now());
        view.planCursor = 0; view.planScroll = 0;
      }
      await app.activateView('planning');
    }
  }

  _taskLine(task, reason) {
    const mark = '[ ]';
    const pri = task.priority === 'medium' ? '' : ` ${task.priority === 'urgent' ? '!' : '^'}${PRIORITY_LABELS[task.priority] || task.priority}`;
    const due = task.dueDate ? `  截止 ${task.dueDate}` : '';
    const tags = task.tags && task.tags.length ? `  #${task.tags.join(' #')}` : '';
    const sub = task.subtasks && task.subtasks.length ? `  [${task.subtasks.filter((s) => s.done).length}/${task.subtasks.length}]` : '';
    return `${mark}${pri} ${task.title}  （${reason}）${due}${sub}${tags}`;
  }

  render(app, screen, rect) {
    const theme = app.theme;
    const today = this._today();
    const agg = aggregateToday(this.store, today);
    this._rows = this._buildRows(agg);
    this.cursor = clamp(this.cursor, 0, Math.max(0, this._rows.length - 1));
    const tasks = this.store.list('tasks').filter((t) => !t.deletedAt);
    const open = tasks.filter((t) => t.status === 'open');
    const todayDue = open.filter((t) => t.dueDate === today).length;
    const overdue = open.filter((t) => t.dueDate && t.dueDate < today).length;
    const doneToday = tasks.filter((t) => t.status === 'done' && t.completedAt && localDateKey(this.store.now()) === localDateKey(new Date(t.completedAt))).length;
    this._nav = this._buildNav(agg, open.length, doneToday);
    this.navCursor = this._nav.length ? clamp(this.navCursor, -1, this._nav.length - 1) : -1;
    if (this.navCursor < 0 && this._rows.length === 0) this.navCursor = 0;
    if (rect.h <= 0 || rect.w <= 0) return;
    // 边距随宽度收缩：80 列用 2 列内边距，极窄终端退到 1 列且绝不使用超出矩形的固定宽度。
    const padX = rect.w >= 56 ? 2 : 1;
    const x = rect.x + padX;
    const w = Math.max(1, rect.w - padX * 2);
    let y = rect.y;
    const endY = rect.y + rect.h;
    const dateText = `${agg.date} ${agg.weekday}`;
    // 页面标题带：标题 + 右侧日期；标题仍是“今日概览”，概览语义不变
    y = PageHeader(screen, { x: rect.x, y, w: rect.w, h: 1 }, {
      theme, title: '今日概览', icon: theme.unicode ? '◆' : '#', meta: dateText,
    });
    // 三级导航：视图内可选择的入口行；二级菜单负责动作，二者不再混写成静态说明。
    if (y < endY) y = QuickNav(screen, x, y, w, { theme, title: '快捷入口', items: this._nav, cursor: this.navCursor });
    if (y < endY) y += 1;
    if (y < endY && rect.h >= 7) {
      Divider(screen, x, y, w, theme, { style: 'borderMuted' });
      y += 1;
    }

    // 预留 1 行作为“第 x/y 项”底部信息，不与列表行重叠。
    const remaining = endY - y;
    const listH = remaining > 1 ? remaining - 1 : Math.max(0, remaining);
    if (listH <= 0) return;
    // 构建显示行（带分组标题）
    const lines = [];
    let lastSection = null;
    const titles = {
      tasks: { title: '今日任务', meta: `待处理 ${agg.tasks.overdue.length + agg.tasks.dueToday.length + agg.tasks.scheduledOnly.length} 项` },
      habits: { title: '今日习惯', meta: `${agg.habits.length} 项` },
      blocks: { title: '时间块', meta: `未完成 ${agg.blocks.items.length} 个` },
    };
    for (let i = 0; i < this._rows.length; i += 1) {
      const r = this._rows[i];
      if (r.section !== lastSection) { lines.push({ header: titles[r.section] }); lastSection = r.section; }
      lines.push({ row: i, r });
    }
    if (this._rows.length === 0) {
      screen.erase(x, y, w, listH);
      const compLines = [];
      let restY = y;
      if (agg.tasks.completedToday.length) {
        const headerY = SectionHeader(screen, x, y, w, { theme, title: '今日已完成', meta: `${agg.tasks.completedToday.length} 项`, tone: 'success' });
        for (let i = 0; i < agg.tasks.completedToday.length && headerY + i < y + listH; i += 1) {
          Text(screen, x + 2, headerY + i, `[x] ${agg.tasks.completedToday[i].title}`, w - 2, theme.style('muted'));
          compLines.push(agg.tasks.completedToday[i]);
        }
        // 无论“已完成”明细是否放得下，标题占用的那一行都要计入，空状态只能从标题之后开始。
        restY = Math.min(y + listH, headerY + compLines.length);
      }
      const restH = y + listH - restY;
      if (restH > 0) {
        EmptyState(screen, { x, y: restY, w, h: restH }, {
          theme, icon: theme.unicode ? '○' : '-', title: '今天没有待处理的任务、习惯或时间块。',
          text: '可从上方快捷入口前往任务、习惯或计划；F2 打开当前视图的二级菜单。',
        });
      }
      return;
    } else if (agg.tasks.completedToday.length) {
      lines.push({ header: { title: '今日已完成', meta: `${agg.tasks.completedToday.length} 项`, tone: 'success' } });
      for (const t of agg.tasks.completedToday) lines.push({ doneItem: t });
    }
    const cursorLine = lines.findIndex((l) => l.row === this.cursor);
    if (cursorLine >= 0) {
      if (cursorLine < this.scroll) this.scroll = cursorLine;
      if (cursorLine >= this.scroll + listH) this.scroll = cursorLine - listH + 1;
    }
    this.scroll = clamp(this.scroll, 0, Math.max(0, lines.length - listH));
    for (let i = 0; i < listH; i += 1) {
      const line = lines[this.scroll + i];
      if (!line) break;
      const ly = y + i;
      if (line.header !== undefined) {
        if (typeof line.header === 'object') {
          SectionHeader(screen, x, ly, w, { theme, title: line.header.title, meta: line.header.meta, tone: line.header.tone || 'sectionTitle' });
        } else {
          Text(screen, x, ly, sanitizeText(line.header), w, theme.style('header'));
        }
        continue;
      }
      if (line.doneItem !== undefined) {
        Text(screen, x + 2, ly, `[x] ${sanitizeText(line.doneItem.title)}`, w - 2, theme.style('muted'));
        continue;
      }
      const selected = this.navCursor < 0 && line.row === this.cursor;
      let text;
      if (line.r.type === 'task') text = this._taskLine(line.r.item.task, line.r.reason);
      else if (line.r.type === 'habit') {
        const { habit, status, stats } = line.r.item;
        text = `${HABIT_MARK[status]} ${habit.name}  ·  ${scheduleLabel(habit.days)}  ·  连续 ${stats.currentStreak} 天`;
      } else {
        const { plan, block, period, task } = line.r.item;
        text = `${block.done ? '[x]' : '[ ]'} ${block.start || '..'}–${block.end || '..'} ${block.title}  ·  ${({ day: '日计划', week: '周计划', month: '月计划' })[period]}「${plan.title}」${task ? `  → 任务：${task.title}` : ''}`;
      }
      const mark = selected ? (theme.unicode ? '▸ ' : '> ') : '  ';
      const shown = sanitizeText(text);
      if (selected) {
        screen.fill(x, ly, w, 1, ' ', theme.style('selected'));
        Text(screen, x, ly, `${mark}${shown}`, w, theme.style('selected'));
      } else {
        Text(screen, x, ly, `${mark}${shown}`, w, line.r.type === 'habit' ? theme.style('accentAlt') : theme.style('base'));
      }
    }
    if (remaining > 1) {
      ScrollInfo(screen, { x, y, w, h: listH + 1 }, { theme, current: this.cursor, total: this._rows.length });
    }
  }

  async toggleSelected(app) {
    const r = this.selected();
    if (!r) return;
    try {
      if (r.type === 'task') {
        const updated = toggleTaskDone(this.store, r.item.task.id);
        app.notify(`已完成：${updated.title}`, 'ok');
      } else if (r.type === 'habit') {
        const { habit } = r.item;
        const today = this._today();
        checkIn(this.store, habit.id, { date: today });
        const sum = todaySummary(this.store, habit, today);
        app.notify(sum.status === 'notScheduled' ? `已记录打卡：${habit.name}（今天不在计划日内，不计入连续）` : `已打卡：${habit.name}（连续 ${sum.streak} 天）`, 'ok');
      } else {
        const { planId, blockId, block } = r.item;
        const res = toggleBlockDone(this.store, planId, blockId);
        app.notify(res.block.done ? `时间块完成：${res.block.title}` : `时间块重新打开：${res.block.title}`, 'ok');
        if (res.block.taskId && res.task) app.notify(`已同步关联任务：${res.task.title}`, 'info');
      }
    } catch (err) { app.notify(err.message || String(err), 'error'); }
  }

  showDetails(app) {
    const r = this.selected();
    if (!r) return;
    if (r.type === 'task') app.openModal(new TaskDetailModal({ store: this.store, taskId: r.item.task.id }));
    else if (r.type === 'habit') app.openModal(new HabitDetailModal({ store: this.store, habitId: r.item.habit.id }));
    else app.openModal(new PlanDetailModal({ store: this.store, planId: r.item.planId }));
  }

  openTaskForm(app) {
    if (!this._taskHelper) this._taskHelper = new TasksView({ store: this.store, bus: this.bus, ctx: this.ctx });
    this._taskHelper.openForm(app, null);
  }

  skipSelectedHabit(app) {
    const r = this.selected();
    if (!r || r.type !== 'habit') return;
    const { habit } = r.item;
    const today = this._today();
    app.openModal(new FormModal({
      title: '跳过习惯',
      fields: [
        { name: 'note', label: '原因', type: 'text', value: '', required: true, placeholder: '必填，例如：生病 / 出差 / 休息日' },
      ],
      help: `跳过“${habit.name}”（${today}）：不增加连续天数，也不打断连续记录。`,
      onSave: async (values) => {
        const note = values.note.trim();
        if (!note) throw new Error('跳过习惯时必须填写原因');
        skipHabit(this.store, habit.id, { date: today, note });
        app.notify(`已跳过：${habit.name}（${today}）`, 'info');
      },
    }));
  }

  rollover(app) {
    app.openModal(new ConfirmModal({
      title: '一键结转',
      message: '将逾期/过期的未完成任务移到今天，并把过期日/周/月计划中未完成的时间块移到当前对应周期的计划？（不会删除任何数据；已完成的保持原位）',
      confirmLabel: '结转', cancelLabel: '取消',
      onConfirm: async () => {
        try {
          const res = rolloverUnfinished(this.store, { today: this._today() });
          if (res.tasks === 0 && res.blocks === 0) app.notify('没有需要结转的逾期任务或过期时间块', 'info');
          else app.notify(`已结转：任务 ${res.tasks} 项、时间块 ${res.blocks} 个（涉及 ${res.plansAffected} 个计划）`, 'ok');
        } catch (err) { app.notify(err.message || String(err), 'error'); }
      },
    }));
  }
}

export function registerHome(ctx) {
  const view = new TodayView({ store: ctx.store, bus: ctx.bus, ctx });
  ctx.registerView(view);
  return view;
}
