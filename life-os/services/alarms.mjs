// 闹钟服务：CRUD、重复规则、到期判定（以"分钟 + 日期"为键保证同一时刻只触发一次）、贪睡、重启恢复。
// 不承诺关闭应用后的后台守护：仅在应用运行期间触发；贪睡记录持久化在 meta.alarmSnoozes。
import { validationError, notFound } from '../core/storage/errors.mjs';
import { isValidTimeKey, localDateKey, localTimeKey } from '../core/storage/datetime.mjs';

export const DAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export const SNOOZE_MINUTES = 5;
export const DAY_PRESETS = {
  once: [],
  daily: [0, 1, 2, 3, 4, 5, 6],
  weekdays: [1, 2, 3, 4, 5],
  weekend: [0, 6],
};

const pad2 = (n) => String(n).padStart(2, '0');

export function validateAlarmTime(time) {
  if (typeof time !== 'string' || !/^\d{1,2}:\d{2}$/.test(time.trim())) throw validationError('时间格式应为 HH:MM（24 小时制），例如 07:30');
  const [h, m] = time.trim().split(':').map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) throw validationError('时间超出范围：小时 00-23，分钟 00-59');
  const out = `${pad2(h)}:${pad2(m)}`;
  if (!isValidTimeKey(out)) throw validationError('时间格式无效');
  return out;
}

/** 解析自定义星期输入："1,3,5"（0=周日 … 6=周六）。空输入表示一次性。 */
export function parseDaysText(text) {
  const s = String(text === null || text === undefined ? '' : text).trim();
  if (!s) return [];
  const parts = s.split(/[,，\s]+/).filter(Boolean);
  const days = new Set();
  for (const p of parts) {
    if (!/^[0-6]$/.test(p)) throw validationError(`星期取值应为 0-6（0=周日 … 6=周六），收到：${p}`);
    days.add(Number(p));
  }
  return [...days].sort((a, b) => a - b);
}

function cleanDays(days) {
  if (!Array.isArray(days)) throw validationError('重复规则 days 必须是数组');
  const out = new Set();
  for (const d of days) {
    if (!Number.isInteger(d) || d < 0 || d > 6) throw validationError('重复星期必须是 0-6 的整数（0=周日）');
    out.add(d);
  }
  return [...out].sort((a, b) => a - b);
}

export function listAlarms(store) {
  return store.list('alarms').filter((a) => a && !a.deletedAt).slice().sort((a, b) => String(a.time).localeCompare(String(b.time)) || String(a.label).localeCompare(String(b.label), 'zh-CN'));
}

export function getAlarm(store, id) {
  const a = store.find('alarms', id);
  if (!a || a.deletedAt) throw notFound('闹钟', id);
  return a;
}

export function createAlarm(store, input = {}) {
  const time = validateAlarmTime(input.time);
  const label = String(input.label === undefined || input.label === null ? '' : input.label).trim() || '闹钟';
  if (label.length > 60) throw validationError('闹钟标签过长（最多 60 个字符）');
  const days = cleanDays(input.days || []);
  const enabled = input.enabled !== false;
  const sound = input.sound === true;
  const res = store.transaction((tx) => tx.put('alarms', { label, time, days, enabled, sound, lastFiredKey: '' }));
  return res.result;
}

export function updateAlarm(store, id, patch = {}) {
  const existing = getAlarm(store, id);
  const next = { ...existing, ...patch };
  const time = validateAlarmTime(next.time);
  const label = String(next.label === undefined || next.label === null ? '' : next.label).trim() || '闹钟';
  if (label.length > 60) throw validationError('闹钟标签过长（最多 60 个字符）');
  const days = cleanDays(next.days || []);
  const enabled = next.enabled !== false;
  const sound = next.sound === true;
  // 修改了时间或重复规则后，旧的"已触发"标记不再适用
  const timeChanged = time !== existing.time || JSON.stringify(days) !== JSON.stringify(existing.days);
  const res = store.transaction((tx) => tx.put('alarms', {
    ...existing, label, time, days, enabled, sound,
    lastFiredKey: timeChanged || !enabled ? '' : (existing.lastFiredKey || ''),
  }));
  if (!enabled) clearSnooze(store, id);
  return res.result;
}

export function deleteAlarm(store, id) {
  getAlarm(store, id);
  clearSnooze(store, id);
  store.transaction((tx) => tx.remove('alarms', id));
  return { deleted: true, id };
}

export function toggleAlarm(store, id) {
  const a = getAlarm(store, id);
  return updateAlarm(store, id, { enabled: !a.enabled });
}

export function alarmKey(now, alarm) {
  return `${localDateKey(now)}T${alarm.time}`;
}

/** 该闹钟此刻是否到期（正常触发；不含贪睡）。纯函数，便于测试。 */
export function isAlarmDue(alarm, now) {
  if (!alarm || alarm.deletedAt || !alarm.enabled) return false;
  if (!isValidTimeKey(alarm.time)) return false;
  const days = Array.isArray(alarm.days) ? alarm.days : [];
  if (days.length > 0 && !days.includes(now.getDay())) return false;
  if (localTimeKey(now) !== alarm.time) return false;
  const key = alarmKey(now, alarm);
  return alarm.lastFiredKey !== key;
}

/** 下一次触发时间（用于界面展示）；一次性闹钟若今天的时刻已过或已触发，返回 null。 */
export function nextOccurrence(alarm, now = new Date()) {
  if (!alarm || alarm.deletedAt || !alarm.enabled) return null;
  const days = Array.isArray(alarm.days) ? alarm.days : [];
  const [hh, mm] = String(alarm.time).split(':').map(Number);
  for (let offset = 0; offset <= 7; offset += 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hh, mm, 0, 0);
    if (d.getTime() <= now.getTime()) continue;
    if (days.length > 0 && !days.includes(d.getDay())) continue;
    if (alarmKey(d, alarm) === alarm.lastFiredKey) continue;
    return d;
  }
  return null;
}

export function snoozesOf(store) {
  const meta = store.find('meta', 'meta');
  const raw = meta && meta.alarmSnoozes && typeof meta.alarmSnoozes === 'object' ? meta.alarmSnoozes : {};
  return raw;
}

function writeSnoozes(store, next) {
  store.transaction((tx) => {
    const meta = tx.get('meta', 'meta') || {};
    return tx.put('meta', { ...meta, alarmSnoozes: next });
  });
}

/** 贪睡 minutes 分钟（默认 5）：到期时间持久化到 meta.alarmSnoozes，重启后仍会补响。 */
export function snoozeAlarm(store, id, minutes = SNOOZE_MINUTES, now = new Date()) {
  getAlarm(store, id);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 24 * 60) throw validationError('贪睡分钟数应在 1 - 1440 之间');
  const until = new Date(now.getTime() + Math.round(minutes * 60 * 1000)).toISOString();
  const snoozes = { ...snoozesOf(store), [id]: until };
  writeSnoozes(store, snoozes);
  return { id, minutes, snoozedUntil: until };
}

export function clearSnooze(store, id) {
  const snoozes = snoozesOf(store);
  if (!(id in snoozes)) return false;
  const next = { ...snoozes };
  delete next[id];
  writeSnoozes(store, next);
  return true;
}

/**
 * 检查到期闹钟并推进状态（一次事务内完成）：
 *  - 贪睡到期的闹钟优先触发（键为 snooze:<id>:<until>）；
 *  - 普通到期闹钟按 日期+时间 键只触发一次；
 *  - 同一事务内更新 lastFiredKey 并移除已触发的贪睡项，所以重启后不会重复触发。
 * 返回 [{alarm, reason:'schedule'|'snooze', key, snoozed}]
 */
export function checkDueAlarms(store, now = new Date()) {
  const fired = [];
  const alarms = listAlarms(store);
  const snoozes = snoozesOf(store);
  const nextSnoozes = { ...snoozes };
  const updates = new Map();
  for (const a of alarms) {
    if (!a.enabled) continue;
    const until = snoozes[a.id];
    if (until) {
      const dueTime = new Date(until);
      if (Number.isFinite(dueTime.getTime()) && dueTime.getTime() <= now.getTime()) {
        const key = `snooze:${a.id}:${until}`;
        updates.set(a.id, { ...a, lastFiredKey: key });
        delete nextSnoozes[a.id];
        fired.push({ alarm: updates.get(a.id), reason: 'snooze', key });
        continue;
      }
    }
    if (isAlarmDue(a, now)) {
      const key = alarmKey(now, a);
      updates.set(a.id, { ...a, lastFiredKey: key });
      fired.push({ alarm: updates.get(a.id), reason: 'schedule', key });
    }
  }
  const snoozeChanged = JSON.stringify(nextSnoozes) !== JSON.stringify(snoozes);
  if (updates.size === 0 && !snoozeChanged) return fired;
  store.transaction((tx) => {
    for (const a of updates.values()) tx.put('alarms', a);
    if (snoozeChanged) {
      const meta = tx.get('meta', 'meta') || {};
      tx.put('meta', { ...meta, alarmSnoozes: nextSnoozes });
    }
  });
  return fired;
}

/** 清除已不存在/已停用闹钟的贪睡残留（数据自愈）。 */
export function pruneSnoozes(store) {
  const snoozes = snoozesOf(store);
  const valid = new Set(listAlarms(store).filter((a) => a.enabled).map((a) => a.id));
  const next = {};
  let changed = false;
  for (const [id, until] of Object.entries(snoozes)) {
    if (valid.has(id) && Number.isFinite(new Date(until).getTime())) next[id] = until; else changed = true;
  }
  if (changed) writeSnoozes(store, next);
  return changed;
}

/** 平台通知能力说明：未实现系统托盘/原生通知时明确告知只做应用内提醒。 */
export function alarmNotificationSupport() {
  return { system: false, terminal: true, label: '系统通知不可用：以终端内提醒代替（应用运行期间有效）' };
}

export function describeDays(days) {
  const d = Array.isArray(days) ? days.slice().sort((a, b) => a - b) : [];
  if (d.length === 0) return '仅一次';
  if (d.length === 7) return '每天';
  if (d.join(',') === '1,2,3,4,5') return '工作日';
  if (d.join(',') === '0,6') return '周末';
  const ordered = d.includes(0) ? [...d.filter((x) => x !== 0), 0] : d;
  return ordered.map((x) => DAY_NAMES[x]).join('、');
}
