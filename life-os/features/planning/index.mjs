// 目标与计划视图：目标（短期/长期、进度、完成）与日/周/月计划（时间块、任务关联、结转、完成）。
import { drawListWindow, ensureVisible, clamp, truncateToWidth } from '../../core/tui/widgets.mjs';
import { PageHeader, FilterBar, RichText, ScrollInfo, Text } from '../../core/tui/components.mjs';
import { FormModal, ConfirmModal, modalFrame } from '../../core/tui/modals.mjs';
import { sanitizeText } from '../../core/tui/screen.mjs';
import { localDateKey, isValidDateKey, isValidTimeKey } from '../../core/storage/datetime.mjs';
import {
  PERIODS, PERIOD_LABELS, GOAL_STATUS_LABELS, HORIZON_LABELS,
  createGoal, updateGoal, toggleGoalDone, adjustGoalProgress, deleteGoal, listGoals, getGoal,
  createPlan, getPlan, updatePlan, deletePlan, listPlans, periodAnchor, shiftAnchor, anchorLabel, anchorFields,
  addTimeBlock, updateTimeBlock, removeTimeBlock, togglePlanDone, toggleBlockDone, rolloverPlan, planSummary,
} from '../../services/planning.mjs';
import { PRIORITY_LABELS, STATUS_LABELS } from '../../services/tasks.mjs';

const MODE_LABELS = { plans: '计划', goals: '目标' };
const PERIOD_HINTS = { day: '日计划', week: '周计划', month: '月计划' };

function blockLine(b, taskName) {
  const mark = b.done ? '[x]' : '[ ]';
  const time = b.start || b.end ? ` ${b.start || '..'}:${b.end || '..'}` : '';
  const linked = b.taskId ? `  → 任务：${taskName || '（已删除）'}` : '';
  const note = b.note ? `  · ${b.note}` : '';
  return `${mark}${time} ${b.title}${linked}${note}`;
}

/** 计划详情：查看计划信息与时间块；Space 切换时间块完成（会同步关联任务），a/e/d/t 管理时间块。 */
export class PlanDetailModal {
  constructor({ store, planId }) {
    this.kind = 'plan-detail';
    this.store = store;
    this.planId = planId;
    this.cursor = 0;
    this.scroll = 0;
  }

  plan() { return this.store.find('plans', this.planId); }

  _taskName(id) { const t = this.store.find('tasks', id); return t ? t.title : ''; }

  _lines(plan) {
    const sum = planSummary(plan);
    const lines = [];
    lines.push(`计划：${plan.title}    [${PERIOD_LABELS[plan.period] || plan.period}]   ${anchorLabel(plan.period, periodAnchorValue(plan))}`);
    lines.push(`状态：${plan.done ? '已完成' : '进行中'}    时间块：${sum.doneBlocks}/${sum.total} 已完成${sum.linked ? `    关联任务：${sum.linked}` : ''}`);
    lines.push(`聚焦：${plan.focus || '（未设置）'}`);
    if (plan.notes) { lines.push('备注：'); for (const l of String(plan.notes).split('\n')) lines.push(`  ${l}`); }
    lines.push('');
    lines.push(`── 时间块（${plan.timeBlocks.length}）──`);
    if (!plan.timeBlocks.length) lines.push('（暂无时间块，按 a 添加）');
    for (const b of plan.timeBlocks) lines.push(blockLine(b, this._taskName(b.taskId)));
    lines.push('');
    lines.push('↑↓ 选择时间块 · Space 完成/取消 · a 新增 · e 编辑 · d 删除 · t 关联任务 · Esc 关闭');
    return lines;
  }

  render(app, screen) {
    const theme = app.theme;
    const plan = this.plan();
    const w = Math.max(20, Math.min(screen.cols - 4, 76));
    const h = Math.max(6, Math.min(screen.rows - 2, 22));
    const rect = modalFrame(app, screen, { title: '计划详情', width: w, height: h });
    if (!plan) { Text(screen, rect.x, rect.y, '计划已不存在，按 Esc 关闭。', rect.w, theme.style('muted')); return; }
    const lines = this._lines(plan).map((l) => sanitizeText(l));
    const visible = rect.h - 1;
    this.scroll = clamp(this.scroll, 0, Math.max(0, lines.length - visible));
    // 时间块起始行号（表头 4 行起可能因备注行数变化，这里动态计算）
    const base = 3 + (plan.notes ? 1 + String(plan.notes).split('\n').length : 0) + 1 + 1;
    for (let i = 0; i < visible; i += 1) {
      const idx = this.scroll + i;
      const line = lines[idx];
      if (line === undefined) break;
      let text = line;
      let style = theme.style('base');
      if (idx >= base && idx < base + plan.timeBlocks.length) {
        const bi = idx - base;
        if (bi === this.cursor) { text = `> ${line}`; style = theme.style('selected'); }
      }
      if (idx === 0) style = theme.style('title');
      Text(screen, rect.x, rect.y + i, text, rect.w, style);
    }
    Text(screen, rect.x, rect.y + rect.h - 1, 'Esc 关闭 · ↑↓ 选择 · Space 完成 · a 新增 · e 编辑 · d 删除 · t 关联任务', rect.w, theme.style('muted'));
  }

  async handleKey(app, key) {
    const plan = this.plan();
    if (!plan) { if (key === 'Escape' || key === 'Enter') app.closeModal(this); return; }
    const blocks = plan.timeBlocks;
    if (key === 'Escape' || key === 'Enter' || key === 'q') { app.closeModal(this); return; }
    if (key === 'Up' || key === 'k') { if (blocks.length) this.cursor = clamp(this.cursor - 1, 0, blocks.length - 1); return; }
    if (key === 'Down' || key === 'j') { if (blocks.length) this.cursor = clamp(this.cursor + 1, 0, blocks.length - 1); return; }
    if (key === 'PageUp') { this.scroll = Math.max(0, this.scroll - 8); return; }
    if (key === 'PageDown') { this.scroll += 8; return; }
    if (key === 'Space') {
      const b = blocks[clamp(this.cursor, 0, Math.max(0, blocks.length - 1))];
      if (!b) { app.notify('还没有时间块，按 a 新增', 'info'); return; }
      try {
        const res = toggleBlockDone(this.store, plan.id, b.id);
        app.notify(res.block.done ? `时间块完成：${res.block.title}` : `时间块重新打开：${res.block.title}`, 'ok');
        if (res.block.taskId && res.task) app.notify(`已同步任务状态：${res.task.title} → ${STATUS_LABELS[res.task.status] || res.task.status}`, 'info');
      } catch (err) { app.notify(err.message || String(err), 'error'); }
      return;
    }
    if (key === 'a') { app.openModal(this._blockForm(app, plan, null)); return; }
    if (key === 'e') { const b = blocks[clamp(this.cursor, 0, Math.max(0, blocks.length - 1))]; if (!b) { app.notify('没有可编辑的时间块', 'info'); return; } app.openModal(this._blockForm(app, plan, b)); return; }
    if (key === 'd') {
      const b = blocks[clamp(this.cursor, 0, Math.max(0, blocks.length - 1))];
      if (!b) return;
      app.openModal(new ConfirmModal({
        title: '删除时间块', message: `删除时间块“${b.title}”？（关联任务本身不会被删除）`,
        confirmLabel: '删除', cancelLabel: '取消', danger: true,
        onConfirm: async () => {
          try { removeTimeBlock(this.store, plan.id, b.id); this.cursor = clamp(this.cursor, 0, Math.max(0, blocks.length - 2)); app.notify(`已删除时间块：${b.title}`, 'info'); }
          catch (err) { app.notify(err.message || String(err), 'error'); }
        },
      }));
      return;
    }
    if (key === 't') {
      const b = blocks[clamp(this.cursor, 0, Math.max(0, blocks.length - 1))];
      if (!b) { app.notify('还没有时间块', 'info'); return; }
      const tasks = this.store.list('tasks').filter((t) => !t.deletedAt && (t.status === 'open' || t.id === b.taskId));
      const options = [{ label: '（不关联任务）', value: '' }, ...tasks.map((t) => ({ label: `[${PRIORITY_LABELS[t.priority] || t.priority}] ${t.title}${t.status === 'done' ? '（已完成）' : ''}`, value: t.id }))];
      app.openModal(new FormModal({
        title: `关联任务：${b.title}`,
        fields: [{ name: 'taskId', label: '任务', type: 'select', value: b.taskId || '', options }],
        help: '关联到任务后，完成时间块或任务会互相同步状态。',
        onSave: async (values) => {
          try {
            const res = updateTimeBlock(this.store, plan.id, b.id, { taskId: values.taskId || null });
            const t = values.taskId ? this.store.find('tasks', values.taskId) : null;
            app.notify(t ? `已关联任务：${t.title}` : '已取消任务关联', 'ok');
          } catch (err) { throw new Error(err.message || String(err)); }
        },
      }));
    }
  }

  _blockForm(app, plan, block) {
    const tasks = this.store.list('tasks').filter((t) => !t.deletedAt && (t.status === 'open' || (block && t.id === block.taskId)));
    const options = [{ label: '（不关联任务）', value: '' }, ...tasks.map((t) => ({ label: `[${PRIORITY_LABELS[t.priority] || t.priority}] ${t.title}${t.status === 'done' ? '（已完成）' : ''}`, value: t.id }))];
    const b = block || {};
    return new FormModal({
      title: block ? '编辑时间块' : '新增时间块',
      fields: [
        { name: 'title', label: '标题', type: 'text', value: b.title || '', required: true },
        { name: 'start', label: '开始时间', type: 'text', value: b.start || '', placeholder: 'HH:MM，例如 09:00', hint: '24 小时制 HH:MM，可留空' },
        { name: 'end', label: '结束时间', type: 'text', value: b.end || '', placeholder: 'HH:MM，例如 10:30', hint: '不能早于开始时间，可留空' },
        { name: 'note', label: '备注', type: 'textarea', value: b.note || '', hint: '可留空' },
        { name: 'taskId', label: '关联任务', type: 'select', value: b.taskId || '', options },
      ],
      width: 70,
      onSave: async (values) => {
        const start = values.start.trim(); const end = values.end.trim();
        if (start && !isValidTimeKey(start)) throw new Error('开始时间格式应为 HH:MM（例如 09:00），或留空');
        if (end && !isValidTimeKey(end)) throw new Error('结束时间格式应为 HH:MM（例如 10:30），或留空');
        if (start && end && end < start) throw new Error('结束时间不能早于开始时间');
        const payload = { title: values.title.trim(), start: start || null, end: end || null, note: values.note, taskId: values.taskId || null };
        if (!payload.title) throw new Error('时间块标题不能为空');
        try {
          if (block) updateTimeBlock(this.store, plan.id, block.id, payload);
          else { addTimeBlock(this.store, plan.id, payload); this.cursor = this.plan().timeBlocks.length - 1; }
        } catch (err) { throw new Error(err.message || String(err)); }
        app.notify(block ? `已保存时间块：${payload.title}` : `已添加时间块：${payload.title}`, 'ok');
      },
    });
  }
}

function periodAnchorValue(plan) {
  if (plan.period === 'week') return plan.weekStart;
  if (plan.period === 'month') return plan.month;
  return plan.date;
}

export class GoalDetailModal {
  constructor({ store, goalId }) {
    this.kind = 'goal-detail';
    this.store = store;
    this.goalId = goalId;
    this.scroll = 0;
  }
  goal() { return this.store.find('goals', this.goalId); }
  render(app, screen) {
    const theme = app.theme;
    const g = this.goal();
    const w = Math.max(20, Math.min(screen.cols - 4, 74));
    const h = Math.max(6, Math.min(screen.rows - 2, 22));
    const rect = modalFrame(app, screen, { title: '目标详情', width: w, height: h });
    if (!g) { Text(screen, rect.x, rect.y, '目标已不存在，按 Esc 关闭。', rect.w, theme.style('muted')); return; }
    const tasks = this.store.list('tasks').filter((t) => !t.deletedAt && t.goalId === g.id);
    const lines = [
      `目标：${g.title}`,
      `类型：${HORIZON_LABELS[g.horizon] || g.horizon}    状态：${GOAL_STATUS_LABELS[g.status] || g.status}    进度：${g.progress}%    目标日期：${g.targetDate || '未设置'}`,
      `创建：${g.createdAt}    更新：${g.updatedAt}`,
      '',
      '── 描述 ──',
      ...(g.description ? String(g.description).split('\n').map((l) => `  ${l}`) : ['  （无描述）']),
      '',
      `── 关联任务（${tasks.length}）──`,
      ...(tasks.length ? tasks.map((t) => `  ${t.status === 'done' ? '[x]' : '[ ]'} ${t.title}`) : ['  （暂无关联任务）']),
    ].map((l) => sanitizeText(l));
    const visible = rect.h - 1;
    this.scroll = clamp(this.scroll, 0, Math.max(0, lines.length - visible));
    for (let i = 0; i < visible; i += 1) {
      const idx = this.scroll + i;
      const l = lines[idx];
      if (l === undefined) break;
      Text(screen, rect.x, rect.y + i, l, rect.w, theme.style(idx === 0 ? 'title' : 'base'));
    }
    Text(screen, rect.x, rect.y + rect.h - 1, 'Esc/Enter 关闭 · ↑↓ 滚动', rect.w, theme.style('muted'));
  }
  async handleKey(app, key) {
    if (key === 'Escape' || key === 'Enter' || key === 'q') { app.closeModal(this); return; }
    if (key === 'Up' || key === 'k') { this.scroll = Math.max(0, this.scroll - 1); return; }
    if (key === 'Down' || key === 'j') { this.scroll += 1; return; }
  }
}

export class PlanningView {
  constructor({ store, bus, ctx = null }) {
    this.id = 'planning';
    this.title = '计划';
    this.store = store;
    this.bus = bus;
    this.ctx = ctx;
    this.mode = 'plans'; // 'plans' | 'goals'
    this.period = 'day';
    this.anchorDate = localDateKey(store.now());
    this.planCursor = 0; this.planScroll = 0;
    this.goalCursor = 0; this.goalScroll = 0;
    this._unregs = [];
  }

  activate(app) { if (this._unregs.length === 0) this._registerCommands(app); }

  get cursor() { return this.mode === 'goals' ? this.goalCursor : this.planCursor; }
  set cursor(v) { if (this.mode === 'goals') this.goalCursor = v; else this.planCursor = v; }
  get scroll() { return this.mode === 'goals' ? this.goalScroll : this.planScroll; }
  set scroll(v) { if (this.mode === 'goals') this.goalScroll = v; else this.planScroll = v; }

  currentAnchor() { return periodAnchor(this.period, this.anchorDate); }

  plans() { return listPlans(this.store, this.period, this.currentAnchor()); }

  goals() { return listGoals(this.store, { horizon: 'all', status: 'all' }); }

  items() { return this.mode === 'goals' ? this.goals() : this.plans(); }

  selected() {
    const list = this.items();
    return list[clamp(this.cursor, 0, Math.max(0, list.length - 1))] || null;
  }

  _registerCommands(app) {
    const bus = this.bus || app.bus;
    const reg = (def) => this._unregs.push(bus.register(def));
    const V = ['planning'];
    reg({ id: 'planning.mode', title: '切换 计划 / 目标', keys: ['m'], group: '目标与计划', views: V, description: '在计划（日/周/月与时间块）和目标（短期/长期、进度）之间切换', run: async () => { this.mode = this.mode === 'plans' ? 'goals' : 'plans'; } });
    reg({ id: 'planning.new', title: '新建（计划 / 目标）', keys: ['n'], group: '目标与计划', views: V, description: '计划模式下新建当前周期的计划；目标模式下新建目标', run: async (a) => this.openForm(a, null) });
    reg({ id: 'planning.edit', title: '编辑（计划 / 目标）', keys: ['e'], group: '目标与计划', views: V, description: '编辑选中的计划或目标', enabled: () => !!this.selected(), run: async (a) => this.openForm(a, this.selected()) });
    reg({ id: 'planning.toggle', title: '完成 / 重新打开（计划 / 目标）', keys: ['Space'], group: '目标与计划', views: V, description: '计划：切换完成（完成计划会同时完成其时间块与关联任务）；目标：切换完成（完成时进度置 100）', enabled: () => !!this.selected(), run: async (a) => this.toggleSelected(a) });
    reg({ id: 'planning.delete', title: '删除（计划 / 目标，移入回收站）', keys: ['d'], group: '目标与计划', views: V, description: '删除前确认；可在回收站恢复', enabled: () => !!this.selected(), run: async (a) => this.deleteSelected(a) });
    reg({ id: 'planning.details', title: '查看详情（计划时间块 / 目标）', keys: ['Enter'], group: '目标与计划', views: V, description: '计划：打开时间块面板（完成、关联任务、增删改）；目标：查看描述与关联任务', enabled: () => !!this.selected(), run: async (a) => this.showDetails(a) });
    reg({ id: 'planning.period.next', title: '切换计划周期（日→周→月）', keys: ['p'], group: '目标与计划', views: V, description: '只在计划模式生效', enabled: () => this.mode === 'plans', run: async (a) => { const i = PERIODS.indexOf(this.period); this.period = PERIODS[(i + 1) % PERIODS.length]; this.planCursor = 0; this.planScroll = 0; a.notify(`周期：${PERIOD_HINTS[this.period]}`, 'info'); } });
    reg({ id: 'planning.prev', title: '上一周期', keys: ['['], group: '目标与计划', views: V, description: '只在计划模式生效：上一日/周/月', enabled: () => this.mode === 'plans', run: async () => { this.anchorDate = shiftAnchor(this.period, this.currentAnchor(), -1); this.planCursor = 0; this.planScroll = 0; } });
    reg({ id: 'planning.next', title: '下一周期', keys: [']'], group: '目标与计划', views: V, description: '只在计划模式生效：下一日/周/月', enabled: () => this.mode === 'plans', run: async () => { this.anchorDate = shiftAnchor(this.period, this.currentAnchor(), 1); this.planCursor = 0; this.planScroll = 0; } });
    reg({ id: 'planning.today', title: '回到今天所在周期', keys: ['.'], group: '目标与计划', views: V, description: '只在计划模式生效', enabled: () => this.mode === 'plans', run: async () => { this.anchorDate = localDateKey(this.store.now()); this.planCursor = 0; this.planScroll = 0; } });
    reg({ id: 'planning.rollover', title: '结转未完成时间块到下一周期', keys: ['r'], group: '目标与计划', views: V, description: '只在计划模式生效：把未完成时间块移到下一个日/周/月计划（没有则自动创建“（结转）”计划）', enabled: () => this.mode === 'plans' && !!this.selected(), run: async (a) => this.rolloverSelected(a) });
    reg({ id: 'planning.progress.plus', title: '目标进度 +10%', keys: ['+'], group: '目标与计划', views: V, description: '只在目标模式生效', enabled: () => this.mode === 'goals' && !!this.selected(), run: async (a) => this.adjustProgress(a, 10) });
    reg({ id: 'planning.progress.minus', title: '目标进度 -10%', keys: ['-'], group: '目标与计划', views: V, description: '只在目标模式生效', enabled: () => this.mode === 'goals' && !!this.selected(), run: async (a) => this.adjustProgress(a, -10) });
  }

  /** 模式与周期是互斥选项；其余动作沿用命令总线的启用规则。 */
  toolbar() {
    const modes = ['plans', 'goals'];
    const items = modes.map((m) => ({
      id: `planning-mode-${m}`, label: MODE_LABELS[m], group: '模式', active: this.mode === m,
      run: () => { this.mode = m; },
    }));
    for (const p of PERIODS) {
      items.push({
        id: `planning-period-${p}`, label: PERIOD_HINTS[p], group: '周期', active: this.mode === 'plans' && this.period === p,
        disabled: this.mode !== 'plans',
        run: () => { this.period = p; this.planCursor = 0; this.planScroll = 0; },
      });
    }
    items.push(
      { id: 'planning-new', label: this.mode === 'plans' ? '新建计划' : '新建目标', group: '操作', command: 'planning.new' },
      { id: 'planning-details', label: '详情', group: '操作', command: 'planning.details' },
      { id: 'planning-edit', label: '编辑', group: '操作', command: 'planning.edit' },
      { id: 'planning-toggle', label: '完成/重开', group: '操作', command: 'planning.toggle' },
      { id: 'planning-prev', label: '上一周期', group: '周期', command: 'planning.prev' },
      { id: 'planning-next', label: '下一周期', group: '周期', command: 'planning.next' },
      { id: 'planning-today', label: '今天', group: '周期', command: 'planning.today' },
      { id: 'planning-rollover', label: '结转', group: '操作', command: 'planning.rollover' },
      { id: 'planning-plus', label: '进度+10%', group: '操作', command: 'planning.progress.plus' },
      { id: 'planning-minus', label: '进度-10%', group: '操作', command: 'planning.progress.minus' },
      { id: 'planning-delete', label: '删除', group: '操作', command: 'planning.delete' },
    );
    return items;
  }

  hints() {
    if (this.mode === 'goals') return [['m', '切到计划'], ['n', '新建目标'], ['Enter', '详情'], ['Space', '完成'], ['+/-', '进度±10%'], ['e', '编辑'], ['d', '删除'], ['?', '帮助']];
    return [['m', '切到目标'], ['n', '新建计划'], ['Enter', '时间块'], ['Space', '完成'], ['p', '日/周/月'], ['[ / ]', '上/下周期'], ['.', '今天'], ['r', '结转'], ['e', '编辑'], ['d', '删除'], ['?', '帮助']];
  }

  getHelp() {
    return [
      '按 m 在“计划”和“目标”两种模式间切换；两种模式的 n/e/Space/d/Enter 分别作用于计划或目标。',
      '计划：p 切换 日计划/周计划/月计划；[ 和 ] 切到上一/下一周期；. 回到今天所在周期。Enter 打开计划详情管理时间块：Space 完成/取消，a 新增，e 编辑，d 删除，t 关联任务。',
      '时间块关联任务后：完成时间块会把任务标为完成，取消完成会把任务重新打开；在任务视图完成任务也会同步到关联时间块。完成整个计划会完成其所有时间块与关联的未完成任务。',
      '结转（r）：把选中计划里未完成的时间块移到下一个周期的计划；没有则自动创建“标题（结转）”。原计划保留已完成的时间块。',
      '目标：分为短期与长期；按 +/- 每次调整进度 10%；完成时进度置 100；完成/取消完成由 Space 切换。删除计划或目标都会移入回收站。',
    ];
  }

  async handleKey(key, app) {
    const n = this.items().length;
    switch (key) {
      case 'Down': case 'j': if (n) this.cursor = clamp(this.cursor + 1, 0, n - 1); return true;
      case 'Up': case 'k': if (n) this.cursor = clamp(this.cursor - 1, 0, n - 1); return true;
      case 'PageDown': if (n) this.cursor = clamp(this.cursor + Math.max(3, (app ? app.rows : 30) - 14), 0, n - 1); return true;
      case 'PageUp': if (n) this.cursor = clamp(this.cursor - Math.max(3, (app ? app.rows : 30) - 14), 0, n - 1); return true;
      case 'Home': case 'g': this.cursor = 0; this.scroll = 0; return true;
      case 'End': case 'G': this.cursor = Math.max(0, n - 1); return true;
      default: return false;
    }
  }

  render(app, screen, rect) {
    const theme = app.theme;
    const today = localDateKey(this.store.now());
    const padX = rect.w >= 56 ? 2 : 1;
    const x0 = rect.x + padX;
    const w0 = Math.max(4, rect.w - padX * 2);
    const nav = `${anchorLabel(this.period, this.currentAnchor())}${this.currentAnchor() === periodAnchor(this.period, today) ? '（本期）' : ''}`;
    let y = PageHeader(screen, { x: rect.x, y: rect.y, w: rect.w, h: 1 }, {
      theme, title: '计划', icon: theme.unicode ? '◈' : '#',
      meta: this.mode === 'plans' ? `${MODE_LABELS.plans} · ${nav}` : `${MODE_LABELS.goals} · 长期与短期目标`,
    });
    if (this.mode === 'plans') {
      const current = this.plans();
      const finished = current.filter((p) => p.done).length;
      RichText(screen, x0, y, [
        ['本周期 ', 'textMuted'], [`${current.length} 个计划`, 'accent'], [' · 已完成 ', 'textMuted'], [String(finished), finished ? 'success' : 'muted'],
      ], w0, theme);
    } else {
      const goals = this.goals();
      const active = goals.filter((g) => g.status !== 'done').length;
      RichText(screen, x0, y, [
        [`共 ${goals.length} 个目标`, 'textMuted'], [`（${active} 个未完成）`, active ? 'warning' : 'muted'],
      ], w0, theme);
    }
    y += 2;
    const list = this.items();
    const listH = Math.max(3, rect.y + rect.h - y - 1);
    this.cursor = clamp(this.cursor, 0, Math.max(0, list.length - 1));
    this.scroll = ensureVisible(this.cursor, this.scroll, listH, list.length);
    if (this.mode === 'plans') {
      drawListWindow(screen, { x: x0, y, w: w0, h: listH }, {
        items: [...list], cursor: this.cursor, scroll: this.scroll, theme,
        emptyText: `这一周期还没有${PERIOD_HINTS[this.period]}，可以新建或切换周期查看。`,
        renderRow: (p, idx, selected) => {
          const sum = planSummary(p);
          const focus = p.focus ? `  · ${p.focus}` : '';
          return `${p.done ? '[x]' : '[ ]'} ${p.title}   时间块 ${sum.doneBlocks}/${sum.total}${focus}`;
        },
      });
    } else {
      drawListWindow(screen, { x: x0, y, w: w0, h: listH }, {
        items: [...list], cursor: this.cursor, scroll: this.scroll, theme,
        emptyText: '还没有目标，可以新建一个短期或长期目标。',
        renderRow: (g) => `${g.status === 'done' ? '[x]' : g.status === 'paused' ? '[~]' : '[ ]'} [${HORIZON_LABELS[g.horizon] || g.horizon}] ${g.title}   进度 ${g.progress}%  ${GOAL_STATUS_LABELS[g.status] || g.status}${g.targetDate ? `  目标日期 ${g.targetDate}` : ''}`,
      });
    }
    if (list.length > listH) {
      ScrollInfo(screen, { x: x0, y, w: w0, h: listH + 1 }, { theme, current: this.cursor, total: list.length });
    }
  }

  openForm(app, item) {
    if (this.mode === 'goals') {
      const g = item || {};
      const statusOptions = Object.entries(GOAL_STATUS_LABELS).map(([value, label]) => ({ label, value }));
      app.openModal(new FormModal({
        title: item ? '编辑目标' : '新建目标',
        fields: [
          { name: 'title', label: '标题', type: 'text', value: g.title || '', required: true },
          { name: 'description', label: '描述', type: 'textarea', value: g.description || '', hint: '可留空' },
          { name: 'horizon', label: '类型', type: 'select', value: g.horizon || 'short', options: Object.entries(HORIZON_LABELS).map(([value, label]) => ({ label, value })) },
          { name: 'status', label: '状态', type: 'select', value: g.status || 'active', options: statusOptions },
          { name: 'progress', label: '进度（0–100）', type: 'number', value: g.progress === undefined ? '0' : String(g.progress), placeholder: '0–100' },
          { name: 'targetDate', label: '目标日期', type: 'text', value: g.targetDate || '', placeholder: 'YYYY-MM-DD，可留空' },
        ],
        width: 70,
        onSave: async (values) => {
          const title = values.title.trim();
          if (!title) throw new Error('目标标题不能为空');
          const progressText = String(values.progress === undefined || values.progress === null ? '' : values.progress).trim();
          let progress = 0;
          if (progressText !== '') {
            if (!/^\d+$/.test(progressText) || Number(progressText) > 100) throw new Error('进度必须是 0–100 的整数');
            progress = Number(progressText);
          }
          const targetDate = values.targetDate.trim();
          if (targetDate && !isValidDateKey(targetDate)) throw new Error('目标日期格式应为 YYYY-MM-DD，或留空');
          const payload = { title, description: values.description, horizon: values.horizon, status: values.status, progress, targetDate: targetDate || null };
          try {
            const saved = item ? updateGoal(this.store, item.id, payload) : createGoal(this.store, payload);
            app.notify(item ? `已保存目标：${saved.title}` : `已新建目标：${saved.title}`, 'ok');
            if (!item) this.goalCursor = Math.max(0, this.goals().findIndex((x) => x.id === saved.id));
          } catch (err) { throw new Error(err.message || String(err)); }
        },
      }));
      return;
    }
    const p = item || {};
    const periodText = item ? `${PERIOD_LABELS[item.period]}（${anchorLabel(item.period, periodAnchorValue(item))}）` : `${PERIOD_HINTS[this.period]}（${anchorLabel(this.period, this.currentAnchor())}）`;
    app.openModal(new FormModal({
      title: item ? '编辑计划' : '新建计划',
      help: `周期：${periodText}`,
      fields: [
        { name: 'title', label: '标题', type: 'text', value: p.title || '', required: true, placeholder: '例如：专注写作 / 本周复盘' },
        { name: 'focus', label: '聚焦', type: 'text', value: p.focus || '', placeholder: '这一周期最重要的事（可留空）' },
        { name: 'notes', label: '备注', type: 'textarea', value: p.notes || '', hint: '可留空' },
      ],
      width: 70,
      onSave: async (values) => {
        const title = values.title.trim();
        if (!title) throw new Error('计划标题不能为空');
        try {
          let saved;
          if (item) saved = updatePlan(this.store, item.id, { title, focus: values.focus, notes: values.notes });
          else saved = createPlan(this.store, { title, period: this.period, anchor: this.currentAnchor(), focus: values.focus, notes: values.notes });
          app.notify(item ? `已保存计划：${saved.title}` : `已新建计划：${saved.title}`, 'ok');
          if (!item) this.planCursor = Math.max(0, this.plans().findIndex((x) => x.id === saved.id));
        } catch (err) { throw new Error(err.message || String(err)); }
      },
    }));
  }

  async toggleSelected(app) {
    const item = this.selected();
    if (!item) return;
    try {
      if (this.mode === 'goals') {
        const updated = toggleGoalDone(this.store, item.id);
        app.notify(updated.status === 'done' ? `目标已完成：${updated.title}` : `目标重新打开：${updated.title}`, 'ok');
      } else {
        const updated = togglePlanDone(this.store, item.id);
        app.notify(updated.done ? `计划已完成：${updated.title}` : `计划重新打开：${updated.title}`, 'ok');
      }
    } catch (err) { app.notify(err.message || String(err), 'error'); }
  }

  deleteSelected(app) {
    const item = this.selected();
    if (!item) return;
    const isGoal = this.mode === 'goals';
    app.openModal(new ConfirmModal({
      title: isGoal ? '删除目标' : '删除计划',
      message: `将“${item.title}”移入回收站？\n可以在回收站（9）中恢复。`,
      confirmLabel: '移入回收站', cancelLabel: '取消', danger: true,
      onConfirm: async () => {
        try {
          if (isGoal) deleteGoal(this.store, item.id); else deletePlan(this.store, item.id);
          app.notify(`已移入回收站：${item.title}`, 'info');
          this.cursor = clamp(this.cursor, 0, Math.max(0, this.items().length - 1));
        } catch (err) { app.notify(err.message || String(err), 'error'); }
      },
    }));
  }

  showDetails(app) {
    const item = this.selected();
    if (!item) return;
    if (this.mode === 'goals') app.openModal(new GoalDetailModal({ store: this.store, goalId: item.id }));
    else app.openModal(new PlanDetailModal({ store: this.store, planId: item.id }));
  }

  rolloverSelected(app) {
    const plan = this.selected();
    if (!plan) return;
    const pending = plan.timeBlocks.filter((b) => !b.done).length;
    if (pending === 0) { app.notify('该计划没有未完成的时间块，无需结转', 'info'); return; }
    app.openModal(new ConfirmModal({
      title: '结转未完成时间块',
      message: `把“${plan.title}”中 ${pending} 个未完成的时间块移到下一${PERIOD_LABELS[plan.period]}周期的计划？（没有目标计划时自动创建）`,
      confirmLabel: '结转', cancelLabel: '取消',
      onConfirm: async () => {
        try {
          const res = rolloverPlan(this.store, plan.id, { toDate: null });
          app.notify(res.moved > 0 ? `已结转 ${res.moved} 个时间块到：${res.targetPlan ? res.targetPlan.title : '下一周期计划'}` : '没有未完成的时间块需要结转', res.moved > 0 ? 'ok' : 'info');
        } catch (err) { app.notify(err.message || String(err), 'error'); }
      },
    }));
  }

  adjustProgress(app, delta) {
    const g = this.selected();
    if (!g) return;
    try {
      const updated = adjustGoalProgress(this.store, g.id, delta);
      app.notify(`目标进度：${updated.title} → ${updated.progress}%`, 'ok');
    } catch (err) { app.notify(err.message || String(err), 'error'); }
  }
}

export function registerPlanning(ctx) {
  const view = new PlanningView({ store: ctx.store, bus: ctx.bus, ctx });
  ctx.registerView(view);
  return view;
}
