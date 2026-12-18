// 习惯视图：列表（今日打卡状态 + 连续天数）、新建/编辑、打卡/跳过/撤销、启用停用、删除、历史与统计详情。
import { drawListWindow, ensureVisible, clamp, truncateToWidth } from '../../core/tui/widgets.mjs';
import { PageHeader, RichText, ScrollInfo, Text } from '../../core/tui/components.mjs';
import { FormModal, ConfirmModal, modalFrame } from '../../core/tui/modals.mjs';
import { sanitizeText } from '../../core/tui/screen.mjs';
import { localDateKey, isValidDateKey, weekdayName, parseDateKey } from '../../core/storage/datetime.mjs';
import {
  DAY_LABELS, createHabit, updateHabit, toggleActive, deleteHabit, listHabits, checkIn, skipHabit,
  undoLastCheckIn, history, computeStats, todayStatus, scheduleType, daysToText, parseDaysInput,
} from '../../services/habits.mjs';

const STATUS_MARK = { done: '[x] 已打卡', skipped: '[-] 已跳过', pending: '[ ] 待打卡', notScheduled: '[·] 今日无需' };

export class HabitDetailModal {
  constructor({ store, habitId }) {
    this.kind = 'habit-detail';
    this.store = store;
    this.habitId = habitId;
    this.scroll = 0;
  }

  habit() { return this.store.find('habits', this.habitId); }

  _lines(habit, today) {
    const status = todayStatus(this.store, habit, today);
    const stats = computeStats(this.store, habit, today);
    const lines = [];
    lines.push(`习惯：${habit.name}`);
    lines.push(`描述：${habit.description || '无'}`);
    lines.push(`频率：${scheduleText(habit)}    状态：${habit.active ? '启用中' : '已停用'}`);
    lines.push(`今日（${today}）：${STATUS_MARK[status]}`);
    lines.push('');
    lines.push('── 统计 ──');
    lines.push(`当前连续：${stats.currentStreak} 天    最长连续：${stats.longestStreak} 天`);
    lines.push(`累计打卡：${stats.totalDone} 次    累计跳过：${stats.totalSkipped} 次`);
    lines.push(`计划日：${stats.scheduledDays} 天    计划日打卡：${stats.doneOnScheduled} 天    完成率：${stats.completionRate}%`);
    lines.push('（连续只统计计划日；跳过视为豁免，不打断连续；漏打的计划日会打断连续）');
    lines.push('');
    const entries = history(this.store, habit.id, { limit: 60 });
    lines.push(`── 最近记录（${entries.length}）──`);
    if (!entries.length) lines.push('（还没有打卡或跳过记录）');
    for (const e of entries) lines.push(`${e.date}  ${e.status === 'done' ? '已打卡' : '已跳过'}  ${e.note ? `备注：${e.note}` : ''}`);
    return lines;
  }

  render(app, screen) {
    const theme = app.theme;
    const habit = this.habit();
    const today = localDateKey(this.store.now());
    const w = Math.max(20, Math.min(screen.cols - 4, 74));
    const h = Math.max(6, Math.min(screen.rows - 2, 22));
    const rect = modalFrame(app, screen, { title: '习惯详情', width: w, height: h });
    if (!habit) { Text(screen, rect.x, rect.y, '习惯已不存在，按 Esc 关闭。', rect.w, theme.style('muted')); return; }
    const lines = this._lines(habit, today).map((l) => sanitizeText(l));
    const visible = rect.h - 1;
    this.scroll = clamp(this.scroll, 0, Math.max(0, lines.length - visible));
    for (let i = 0; i < visible; i += 1) {
      const line = lines[this.scroll + i];
      if (line === undefined) break;
      Text(screen, rect.x, rect.y + i, line, rect.w, i === 0 ? theme.style('title') : theme.style('base'));
    }
    Text(screen, rect.x, rect.y + rect.h - 1, 'Esc/Enter 关闭 · ↑↓ PgUp/PgDn 滚动', rect.w, theme.style('muted'));
  }

  async handleKey(app, key) {
    const maxScroll = 400;
    if (key === 'Escape' || key === 'Enter' || key === 'q') { app.closeModal(this); return; }
    if (key === 'Up' || key === 'k') { this.scroll = clamp(this.scroll - 1, 0, maxScroll); return; }
    if (key === 'Down' || key === 'j') { this.scroll = clamp(this.scroll + 1, 0, maxScroll); return; }
    if (key === 'PageUp') { this.scroll = clamp(this.scroll - 8, 0, maxScroll); return; }
    if (key === 'PageDown') { this.scroll = clamp(this.scroll + 8, 0, maxScroll); return; }
  }
}

function scheduleText(habit) {
  const type = scheduleType(habit.days);
  if (type === 'daily') return '每天';
  if (type === 'weekdays') return '工作日（周一至周五）';
  if (type === 'weekends') return '周末（周六、周日）';
  return `自定义：${daysToText(habit.days)}`;
}

export class HabitsView {
  constructor({ store, bus, ctx = null }) {
    this.id = 'habits';
    this.title = '习惯';
    this.store = store;
    this.bus = bus;
    this.ctx = ctx;
    this.cursor = 0;
    this.scroll = 0;
    this._unregs = [];
  }

  activate(app) {
    if (this._unregs.length === 0) this._registerCommands(app);
  }

  _registerCommands(app) {
    const bus = this.bus || app.bus;
    const reg = (def) => this._unregs.push(bus.register(def));
    reg({ id: 'habit.new', title: '新建习惯', keys: ['n'], group: '习惯', views: ['habits'], description: '创建习惯：名称、描述、频率（每天/工作日/周末/自定义星期）', run: async (a) => this.openForm(a, null) });
    reg({ id: 'habit.edit', title: '编辑习惯', keys: ['e'], group: '习惯', views: ['habits'], description: '编辑当前习惯的名称、描述与频率', enabled: () => !!this.selected(), run: async (a) => this.openForm(a, this.selected()) });
    reg({ id: 'habit.checkin', title: '今日打卡', keys: ['Space'], group: '习惯', views: ['habits'], description: '为选中的习惯记录今天的完成（同一天重复打卡不会产生重复记录）', enabled: () => !!this.selected(), run: async (a) => this.checkInSelected(a) });
    reg({ id: 'habit.skip', title: '今日跳过（填写原因）', keys: ['x'], group: '习惯', views: ['habits'], description: '计划日例外：跳过需要填写原因，不打断连续记录', enabled: () => !!this.selected(), run: async (a) => this.skipSelected(a) });
    reg({ id: 'habit.undo', title: '撤销最近打卡', keys: ['u'], group: '习惯', views: ['habits'], description: '撤销选中习惯最近一次“已打卡”记录', enabled: () => !!this.selected(), run: async (a) => this.undoSelected(a) });
    reg({ id: 'habit.history', title: '查看详情 / 历史记录', keys: ['Enter'], group: '习惯', views: ['habits'], description: '查看连续记录统计、完成率与最近打卡/跳过记录', enabled: () => !!this.selected(), run: async (a) => { const h = this.selected(); if (h) a.openModal(new HabitDetailModal({ store: this.store, habitId: h.id })); } });
    reg({ id: 'habit.toggle', title: '启用 / 停用习惯', keys: ['a'], group: '习惯', views: ['habits'], description: '停用后不出现在今日待办（历史记录保留）', enabled: () => !!this.selected(), run: async (a) => this.toggleSelected(a) });
    reg({ id: 'habit.delete', title: '删除习惯（移入回收站）', keys: ['d'], group: '习惯', views: ['habits'], description: '删除前确认；可在回收站恢复', enabled: () => !!this.selected(), run: async (a) => this.deleteSelected(a) });
  }

  all() { return listHabits(this.store, { includeInactive: true }); }

  selected() {
    const list = this.all();
    return list[clamp(this.cursor, 0, Math.max(0, list.length - 1))] || null;
  }

  hints() {
    return [['n', '新建'], ['Space', '打卡'], ['x', '跳过'], ['u', '撤销'], ['Enter', '详情'], ['e', '编辑'], ['a', '启停'], ['d', '删除'], ['?', '帮助']];
  }

  getHelp() {
    return [
      '打卡：Space 记录今天完成（同一天可重复打卡，只更新同一条记录，不会重复计数）。',
      '跳过：x 需要填写原因（如生病、出差），跳过算例外：不增加连续天数，也不打断连续。今天漏打不会立即打断；昨天及更早漏打的计划日会打断当前连续。',
      '撤销：u 撤销选中习惯最近一次“已打卡”记录（跳过的记录不会撤销；用它去掉）。',
      '停用：a 切换启用/停用，停用的习惯不计入今日待办，历史统计保留。删除会移入回收站，可在回收站恢复。',
    ];
  }

  async handleKey(key, app) {
    switch (key) {
      case 'Down': case 'j': { const n = this.all().length; if (n) this.cursor = clamp(this.cursor + 1, 0, n - 1); return true; }
      case 'Up': case 'k': { if (this.all().length) this.cursor = clamp(this.cursor - 1, 0, this.all().length - 1); return true; }
      case 'PageDown': { const n = this.all().length; if (n) this.cursor = clamp(this.cursor + Math.max(3, (app ? app.rows : 30) - 14), 0, n - 1); return true; }
      case 'PageUp': { const n = this.all().length; if (n) this.cursor = clamp(this.cursor - Math.max(3, (app ? app.rows : 30) - 14), 0, n - 1); return true; }
      case 'Home': case 'g': this.cursor = 0; this.scroll = 0; return true;
      case 'End': case 'G': this.cursor = Math.max(0, this.all().length - 1); return true;
      default: return false;
    }
  }

  render(app, screen, rect) {
    const theme = app.theme;
    const today = localDateKey(this.store.now());
    const list = this.all();
    let done = 0; let skipped = 0; let pending = 0;
    for (const h of list) {
      if (!h.active) continue;
      const s = todayStatus(this.store, h, today);
      if (s === 'done') done += 1; else if (s === 'skipped') skipped += 1; else if (s === 'pending') pending += 1;
    }
    const padX = rect.w >= 56 ? 2 : 1;
    const x0 = rect.x + padX;
    const w0 = Math.max(4, rect.w - padX * 2);
    let y = PageHeader(screen, { x: rect.x, y: rect.y, w: rect.w, h: 1 }, {
      theme, title: '习惯', icon: theme.unicode ? '↻' : '#', meta: `${today} ${weekdayName(parseDateKey(today))}`,
    });
    // 指标行：保留“习惯：已打卡 N · 已跳过 N · 待打卡 N”的文本契约，同时按状态着色并加粗数值
    RichText(screen, x0, y, [
      ['习惯：', 'accentAlt'], ['已打卡 ', 'textMuted'], [String(done), done ? 'success' : 'muted'],
      [' · ', 'borderMuted'], ['已跳过 ', 'textMuted'], [String(skipped), skipped ? 'info' : 'muted'],
      [' · ', 'borderMuted'], ['待打卡 ', 'textMuted'], [String(pending), pending ? 'warning' : 'muted'],
    ], w0, theme);
    y += 1;
    RichText(screen, x0, y, [
      [`共 ${list.length} 个习惯（含已停用）`, 'textMuted'],
    ], w0, theme);
    y += 2;
    const listH = Math.max(3, rect.y + rect.h - y - 1);
    this.cursor = clamp(this.cursor, 0, Math.max(0, list.length - 1));
    this.scroll = ensureVisible(this.cursor, this.scroll, listH, list.length);
    drawListWindow(screen, { x: x0, y, w: w0, h: listH }, {
      items: list, cursor: this.cursor, scroll: this.scroll, theme,
      emptyText: '还没有习惯，可新建一个习惯，例如“每天阅读 20 分钟”。',
      renderRow: (h, idx, selected) => {
        const s = todayStatus(this.store, h, today);
        const stats = computeStats(this.store, h, today);
        const off = h.active ? '' : ' [已停用]';
        return `${STATUS_MARK[s]}  ${h.name}${off}  ·  ${scheduleText(h)}  ·  连续 ${stats.currentStreak} 天`;
      },
    });
    if (list.length > listH) {
      ScrollInfo(screen, { x: x0, y, w: w0, h: listH + 1 }, { theme, current: this.cursor, total: list.length });
    }
  }

  _fields(habit) {
    const h = habit || {};
    const type = habit ? scheduleType(h.days) : 'daily';
    const options = [
      { label: '每天', value: 'daily' },
      { label: '工作日（周一至周五）', value: 'weekdays' },
      { label: '周末（周六、周日）', value: 'weekends' },
      { label: '自定义（在下方填写星期）', value: 'custom' },
    ];
    return [
      { name: 'name', label: '名称', type: 'text', value: h.name || '', required: true, placeholder: '例如：每天阅读 20 分钟' },
      { name: 'description', label: '描述', type: 'textarea', value: h.description || '', hint: '可留空' },
      { name: 'frequency', label: '频率', type: 'select', value: type, options },
      { name: 'customDays', label: '自定义星期', type: 'text', value: type === 'custom' ? daysToText(h.days) : '', placeholder: '仅“自定义”时生效：如 mon,wed,fri 或 周一,周三,周五' },
    ];
  }

  openForm(app, habit) {
    const editing = !!habit;
    app.openModal(new FormModal({
      title: editing ? '编辑习惯' : '新建习惯',
      fields: this._fields(habit),
      width: 68,
      help: 'Tab/↑↓ 切换字段 · 空格或←→ 切换频率 · Ctrl-S 保存 · Esc 取消',
      onSave: async (values) => {
        const name = values.name.trim();
        if (!name) throw new Error('习惯名称不能为空');
        const frequency = values.frequency;
        let customDays = '';
        if (frequency === 'custom') {
          const days = parseDaysInput(values.customDays);
          if (!days.length) throw new Error('自定义频率至少选择一天（例如：周一,周三,周五）');
          customDays = days.join(',');
        }
        let saved;
        if (editing) saved = updateHabit(this.store, habit.id, { name, description: values.description, frequency, customDays });
        else saved = createHabit(this.store, { name, description: values.description, frequency, customDays, order: this.all().length });
        app.notify(editing ? `已保存习惯：${saved.name}` : `已新建习惯：${saved.name}`, 'ok');
        if (!editing) {
          const idx = this.all().findIndex((h) => h.id === saved.id);
          this.cursor = idx >= 0 ? idx : 0;
        }
      },
    }));
  }

  async checkInSelected(app) {
    const h = this.selected();
    if (!h) return;
    if (!h.active) { app.notify('该习惯已停用：先按 a 启用再打卡', 'warn'); return; }
    try {
      const today = localDateKey(this.store.now());
      checkIn(this.store, h.id, { date: today });
      const s = todayStatus(this.store, h, today);
      const stats = computeStats(this.store, h, today);
      if (s !== 'done') { app.notify('该习惯今天不在计划日内，打卡已记录（不计入连续）', 'warn'); return; }
      app.notify(`已打卡：${h.name}（连续 ${stats.currentStreak} 天）`, 'ok');
    } catch (err) { app.notify(err.message || String(err), 'error'); }
  }

  skipSelected(app) {
    const h = this.selected();
    if (!h) return;
    const today = localDateKey(this.store.now());
    app.openModal(new FormModal({
      title: '跳过习惯',
      initialFocus: 'note',
      fields: [
        { name: 'date', label: '日期', type: 'text', value: today, required: true, hint: '格式 YYYY-MM-DD，默认今天' },
        { name: 'note', label: '原因', type: 'text', value: '', required: true, placeholder: '必填，例如：生病 / 出差 / 休息日' },
      ],
      help: '跳过算例外：不增加连续天数，也不打断连续记录。',
      onSave: async (values) => {
        const date = values.date.trim();
        if (!isValidDateKey(date)) throw new Error('日期格式应为 YYYY-MM-DD');
        const note = values.note.trim();
        if (!note) throw new Error('跳过习惯时必须填写原因');
        skipHabit(this.store, h.id, { date, note });
        app.notify(`已跳过：${h.name}（${date}）`, 'info');
      },
    }));
  }

  undoSelected(app) {
    const h = this.selected();
    if (!h) return;
    const undone = undoLastCheckIn(this.store, h.id);
    if (!undone) { app.notify('没有可撤销的打卡记录', 'info'); return; }
    app.notify(`已撤销打卡：${h.name}（${undone.entry.date}）`, 'info');
  }

  toggleSelected(app) {
    const h = this.selected();
    if (!h) return;
    try {
      const updated = toggleActive(this.store, h.id);
      app.notify(updated.active ? `已启用习惯：${updated.name}` : `已停用习惯：${updated.name}`, 'ok');
    } catch (err) { app.notify(err.message || String(err), 'error'); }
  }

  deleteSelected(app) {
    const h = this.selected();
    if (!h) return;
    app.openModal(new ConfirmModal({
      title: '删除习惯',
      message: `将“${h.name}”移入回收站？\n可以在回收站（9）中恢复。`,
      confirmLabel: '移入回收站', cancelLabel: '取消', danger: true,
      onConfirm: async () => {
        deleteHabit(this.store, h.id);
        app.notify(`已移入回收站：${h.name}`, 'info');
        this.cursor = clamp(this.cursor, 0, Math.max(0, this.all().length - 1));
      },
    }));
  }
}

export function registerHabits(ctx) {
  const view = new HabitsView({ store: ctx.store, bus: ctx.bus, ctx });
  ctx.registerView(view);
  return view;
}

export { DAY_LABELS };
