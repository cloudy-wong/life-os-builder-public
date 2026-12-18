// 闹钟视图：创建/编辑/启停/删除闹钟；应用运行期间由 onTick 每分钟检查到期并弹出应用内提醒；
// 贪睡 5 分钟会持久化到 meta.alarmSnoozes（关闭重开后若已到期会补响一次）。不承诺关闭应用后的后台提醒。
import { FormModal, ConfirmModal, modalFrame } from '../../core/tui/modals.mjs';
import { drawListWindow, ensureVisible, clamp } from '../../core/tui/widgets.mjs';
import { PageHeader, RichText, Text } from '../../core/tui/components.mjs';
import { truncateToWidth } from '../../core/tui/screen.mjs';
import {
  listAlarms, getAlarm, createAlarm, updateAlarm, deleteAlarm, toggleAlarm, checkDueAlarms, snoozeAlarm,
  clearSnooze, snoozesOf, nextOccurrence, validateAlarmTime, parseDaysText, DAY_PRESETS, SNOOZE_MINUTES, describeDays, alarmNotificationSupport,
} from '../../services/alarms.mjs';

function two(n) { return String(n).padStart(2, '0'); }
function fmtDateTime(d) {
  if (!d) return '';
  const dt = d instanceof Date ? d : new Date(d);
  if (!Number.isFinite(dt.getTime())) return '';
  return `${dt.getFullYear()}-${two(dt.getMonth() + 1)}-${two(dt.getDate())} ${two(dt.getHours())}:${two(dt.getMinutes())}`;
}
function fmtTime(d) {
  const dt = d instanceof Date ? d : new Date(d);
  return `${two(dt.getHours())}:${two(dt.getMinutes())}:${two(dt.getSeconds())}`;
}

export class AlarmRingModal {
  constructor({ store, alarm, app, onDismiss, onSnooze }) {
    this.kind = 'alarm';
    this.store = store;
    this.alarm = alarm;
    this.appRef = app;
    this.onDismiss = onDismiss;
    this.onSnooze = onSnooze;
    this.bell = false;
    this.ringAt = Date.now();
  }

  render(app, screen) {
    const theme = app.theme;
    const w = Math.max(20, Math.min(screen.cols - 4, 60));
    const lines = [
      `${this.alarm.time}  ${this.alarm.label || '闹钟'}`,
      `重复：${describeDays(this.alarm.days)}`,
      '',
      '这是应用内提醒（终端窗口内）。',
      'Enter / Esc：关闭本次提醒',
      `s：贪睡 ${SNOOZE_MINUTES} 分钟（到点会再次提醒，重启后仍有效）`,
    ];
    const rect = modalFrame(app, screen, { title: '闹钟提醒', width: w, height: lines.length + 6 });
    let y = rect.y;
    RichText(screen, rect.x, y, [[theme.unicode ? '◷ ' : '! ', 'danger'], ['时间到了！', 'warning']], rect.w, theme);
    y += 1;
    for (const l of lines) { Text(screen, rect.x, y, l, rect.w, theme.style('base')); y += 1; }
    Text(screen, rect.x, rect.y + rect.h - 1, 'Enter 关闭  ·  s 贪睡 5 分钟', rect.w, theme.style('muted'));
  }

  async handleKey(app, key) {
    if (key === 'Enter' || key === 'Escape' || key === 'd' || key === 'q') {
      app.closeModal(this);
      if (this.onDismiss) this.onDismiss(this.alarm);
      return;
    }
    if (key === 's' || key === 'S') {
      app.closeModal(this);
      if (this.onSnooze) this.onSnooze(this.alarm);
      return;
    }
  }
}

function repeatOf(days) {
  const d = Array.isArray(days) ? [...days].sort((a, b) => a - b) : [];
  if (d.length === 0) return 'once';
  if (d.join(',') === '0,1,2,3,4,5,6') return 'daily';
  if (d.join(',') === '1,2,3,4,5') return 'weekdays';
  if (d.join(',') === '0,6') return 'weekend';
  return 'custom';
}

export class AlarmsView {
  constructor({ store, bus, ctx = null }) {
    this.id = 'alarms';
    this.title = '闹钟';
    this.store = store;
    this.bus = bus;
    this.ctx = ctx;
    this.cursor = 0;
    this.scroll = 0;
    this._unregs = [];
    this._lastCheck = 0;
    this._ringing = null;
    this._ringQueue = [];
  }

  activate(app) {
    if (this._unregs.length === 0) this._registerCommands(app);
  }

  reload() {
    const n = listAlarms(this.store).length;
    this.cursor = clamp(this.cursor, 0, Math.max(0, n - 1));
  }

  deactivate() { /* 不需要清理 */ }

  selected() {
    const list = listAlarms(this.store);
    return list[clamp(this.cursor, 0, Math.max(0, list.length - 1))] || null;
  }

  _registerCommands(app) {
    const bus = this.bus || app.bus;
    const reg = (def) => this._unregs.push(bus.register(def));
    const V = ['alarms'];
    reg({ id: 'alarm.new', title: '新建闹钟', keys: ['n'], group: '闹钟', views: V, description: '设置时间、重复规则（仅一次/每天/工作日/周末/自定义星期）与声音提示', run: async (a) => this.openForm(a, null) });
    reg({ id: 'alarm.edit', title: '编辑闹钟', keys: ['e'], group: '闹钟', views: V, enabled: () => !!this.selected(), run: async (a) => this.openForm(a, this.selected()) });
    reg({ id: 'alarm.toggle', title: '启用 / 停用闹钟', keys: ['Space'], group: '闹钟', views: V, enabled: () => !!this.selected(), run: async (a) => { const cur = this.selected(); const next = toggleAlarm(this.store, cur.id); a.notify(`闹钟“${cur.label}”已${next.enabled ? '启用' : '停用'}`, 'info'); } });
    reg({ id: 'alarm.delete', title: '删除闹钟', keys: ['d'], group: '闹钟', views: V, enabled: () => !!this.selected(), run: async (a) => this.confirmDelete(a) });
    reg({ id: 'alarm.snooze', title: '贪睡 5 分钟（手动）', keys: ['S'], group: '闹钟', views: V, enabled: () => !!this.selected(), run: async (a) => { const cur = this.selected(); const r = snoozeAlarm(this.store, cur.id, SNOOZE_MINUTES, this.store.now()); a.notify(`“${cur.label}”已贪睡 ${SNOOZE_MINUTES} 分钟，将在 ${fmtTime(new Date(r.snoozedUntil))} 再次提醒`, 'ok'); } });
    reg({ id: 'alarm.snooze.clear', title: '取消贪睡', keys: ['c'], group: '闹钟', views: V, hidden: true, enabled: () => !!this.selected(), run: async (a) => { const cur = this.selected(); const did = clearSnooze(this.store, cur.id); a.notify(did ? `已取消“${cur.label}”的贪睡` : '该闹钟没有贪睡计划', 'info'); } });
  }

  openForm(app, editing) {
    const repeat = editing ? repeatOf(editing.days) : 'once';
    const repeatOptions = [
      { label: '仅一次（不重复）', value: 'once' },
      { label: '每天', value: 'daily' },
      { label: '工作日（周一至周五）', value: 'weekdays' },
      { label: '周末（周六、周日）', value: 'weekend' },
      { label: '自定义星期（在下方填写 0-6）', value: 'custom' },
    ];
    app.openModal(new FormModal({
      title: editing ? '编辑闹钟' : '新建闹钟', width: 66, initialFocus: 'time',
      fields: [
        { name: 'time', label: '时间（24 小时制 HH:MM）', type: 'text', required: true, value: editing ? editing.time : '07:30', placeholder: '例如 07:30' },
        { name: 'label', label: '标签', type: 'text', value: editing ? editing.label : '', placeholder: '例如：喝水提醒' },
        { name: 'repeat', label: '重复', type: 'select', value: repeat, options: repeatOptions },
        { name: 'daysText', label: '自定义星期（0=周日 1=周一 … 6=周六，逗号分隔）', type: 'text', value: editing ? (repeat === 'custom' ? editing.days.join(',') : '') : '', placeholder: '仅“自定义星期”时生效，如 1,3,5' },
        { name: 'sound', label: '到点时发出终端响铃', type: 'checkbox', value: editing ? editing.sound === true : true },
      ],
      help: '提醒仅在 life-os 运行期间生效：关闭应用后不会在后台响铃；再次打开时，错过的贪睡会补响，错过的普通闹钟不会补响。',
      onSave: async (v) => {
        const time = validateAlarmTime(v.time);
        let days;
        if (v.repeat === 'custom') days = parseDaysText(v.daysText);
        else days = [...(DAY_PRESETS[v.repeat] || [])];
        const label = String(v.label || '').trim() || '闹钟';
        if (editing) updateAlarm(this.store, editing.id, { time, label, days, sound: v.sound === true });
        else createAlarm(this.store, { time, label, days, enabled: true, sound: v.sound === true });
        const n = listAlarms(this.store).length;
        this.cursor = clamp(editing ? listAlarms(this.store).findIndex((a) => a.id === editing.id) : n - 1, 0, Math.max(0, n - 1));
        app.notify(`${editing ? '已更新' : '已新建'}闹钟：${time} ${label}（${describeDays(days)}）`, 'ok');
      },
    }));
  }

  confirmDelete(app) {
    const cur = this.selected();
    if (!cur) return;
    app.openModal(new ConfirmModal({
      title: '删除闹钟', danger: true, confirmLabel: '删除', cancelLabel: '取消',
      message: `删除闹钟“${cur.time} ${cur.label}”？\n删除后立即生效，无法恢复（不会进入回收站）。`,
      onConfirm: async () => {
        deleteAlarm(this.store, cur.id);
        this.cursor = clamp(this.cursor, 0, Math.max(0, listAlarms(this.store).length - 1));
        app.notify(`已删除闹钟：${cur.label}`, 'info');
      },
    }));
  }

  onTick(app) {
    const wall = Date.now();
    if (wall - this._lastCheck < 1000) return false;
    this._lastCheck = wall;
    let fired;
    try { fired = checkDueAlarms(this.store, this.store.now()); } catch (err) { try { app._logError(err); } catch { /* ignore */ } return false; }
    if (!fired || fired.length === 0) return false;
    for (const item of fired) {
      this._ringQueue.push(item.alarm);
      try { app.notify(`闹钟响了：${item.alarm.time} ${item.alarm.label}`, 'warn'); } catch { /* ignore */ }
      if (item.alarm.sound) { try { if (app.stdout && typeof app.stdout.write === 'function') app.stdout.write('\u0007'); } catch { /* ignore */ } }
    }
    this._showNextRing(app);
    return true;
  }

  _showNextRing(app) {
    if (this._ringing) return;
    if (app.modals.length > 0) return; // 等当前模态关闭后，下一次 tick 再弹
    const alarm = this._ringQueue.shift();
    if (!alarm) return;
    const modal = new AlarmRingModal({
      store: this.store, alarm, app,
      onDismiss: (a) => { this._ringing = null; app.notify(`已关闭闹钟提醒：${a.label}`, 'info'); this._showNextRing(app); },
      onSnooze: (a) => {
        this._ringing = null;
        try {
          const r = snoozeAlarm(this.store, a.id, SNOOZE_MINUTES, this.store.now());
          app.notify(`已贪睡 ${SNOOZE_MINUTES} 分钟：${a.label} 将在 ${fmtTime(new Date(r.snoozedUntil))} 再次提醒`, 'ok');
        } catch (err) { app.notify(`贪睡失败：${err && err.message ? err.message : err}`, 'error'); }
      },
    });
    this._ringing = modal;
    app.openModal(modal);
  }

  hints() {
    return [['n', '新建'], ['e', '编辑'], ['Space', '启停'], ['d', '删除'], ['S', '贪睡5分'], ['?', '帮助']];
  }

  getHelp() {
    return [
      '时间使用 24 小时制 HH:MM；重复支持：仅一次（不填星期）、每天、工作日、周末，或自定义 0-6（0=周日）。',
      '触发规则：到 HH:MM 且满足重复规则时提醒一次；同一时刻不会重复提醒（按日期+时间记录）。',
      '贪睡 5 分钟后会再次提醒；贪睡计划会持久化，应用重启后若已到期会补响一次。错过的一次性/普通到点提醒不会补响。',
      alarmNotificationSupport().label + '。请保持此终端窗口开启。',
    ];
  }

  render(app, screen, rect) {
    const theme = app.theme;
    const list = listAlarms(this.store);
    const snoozes = snoozesOf(this.store);
    const now = this.store.now();
    const enabledCount = list.filter((a) => a.enabled).length;
    const padX = rect.w >= 56 ? 2 : 1;
    const x0 = rect.x + padX;
    const w0 = Math.max(4, rect.w - padX * 2);
    // 页面标题带：标题中保留“闹钟 · 共 N 个”的文本契约，启用数与运行说明放在右侧元信息
    let y = PageHeader(screen, { x: rect.x, y: rect.y, w: rect.w, h: 1 }, {
      theme, title: `闹钟 · 共 ${list.length} 个`, icon: theme.unicode ? '◷' : '#',
      meta: `已启用 ${enabledCount} · 仅在应用运行期间提醒`,
    });
    RichText(screen, x0, y, [
      ['到点后在应用内弹窗提醒；修改、停用或重启应用不会丢失贪睡计划。', 'muted'],
    ], w0, theme);
    y += 2;
    const listRect = { x: x0, y, w: w0, h: Math.max(1, rect.y + rect.h - y - 2) };
    const renderRow = (a) => {
      const on = a.enabled ? '[x]' : '[ ]';
      const snoozeUntil = snoozes[a.id] ? `  贪睡至 ${fmtDateTime(snoozes[a.id])}` : '';
      const next = a.enabled ? nextOccurrence(a, now) : null;
      const nextText = a.enabled ? (next ? `下次 ${fmtDateTime(next)}` : (a.days.length === 0 ? '今日已触发或已过' : '')) : '已停用';
      return `${on} ${a.time}  ${describeDays(a.days).padEnd(10)}  ${a.label}${a.sound ? '  [响铃]' : ''}  ${nextText}${snoozeUntil}`;
    };
    drawListWindow(screen, listRect, { items: list, cursor: this.cursor, scroll: this.scroll, theme, renderRow, emptyText: '（暂无闹钟）' });
    this.scroll = ensureVisible(this.cursor, this.scroll, listRect.h, list.length);
    Text(screen, x0, rect.y + rect.h - 1, alarmNotificationSupport().label, w0, theme.style('muted'));
  }
}

export function registerAlarms(ctx) {
  const view = new AlarmsView({ store: ctx.store, bus: ctx.bus, ctx });
  ctx.registerView(view);
  return view;
}
