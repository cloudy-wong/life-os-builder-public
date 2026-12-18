// 习惯领域服务：频率（星期集合）解析、习惯 CRUD、每日打卡/跳过、撤销最近打卡、连续记录与统计。
// days 字段保存星期缩写数组（mon/tue/wed/thu/fri/sat/sun），与 schema 的字符串数组约定一致。
import { validationError, notFound } from '../core/storage/errors.mjs';
import { isValidDateKey, localDateKey, parseDateKey, addDaysKey, dateRangeKeys } from '../core/storage/datetime.mjs';
import { softDelete } from '../core/storage/trash.mjs';

export const DAY_TOKENS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
export const DAY_LABELS = Object.freeze({ mon: '周一', tue: '周二', wed: '周三', thu: '周四', fri: '周五', sat: '周六', sun: '周日' });
export const SCHEDULE_PRESETS = Object.freeze({
  daily: { label: '每天', days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] },
  weekdays: { label: '工作日（周一至周五）', days: ['mon', 'tue', 'wed', 'thu', 'fri'] },
  weekends: { label: '周末（周六、周日）', days: ['sat', 'sun'] },
});
// JS getDay(): 0=周日 … 6=周六
const JS_TO_TOKEN = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_ALIASES = {
  mon: 'mon', monday: 'mon', '周一': 'mon', '星期一': 'mon',
  tue: 'tue', tues: 'tue', tuesday: 'tue', '周二': 'tue', '星期二': 'tue',
  wed: 'wed', wednesday: 'wed', '周三': 'wed', '星期三': 'wed',
  thu: 'thu', thur: 'thu', thurs: 'thu', thursday: 'thu', '周四': 'thu', '星期四': 'thu',
  fri: 'fri', friday: 'fri', '周五': 'fri', '星期五': 'fri',
  sat: 'sat', saturday: 'sat', '周六': 'sat', '星期六': 'sat',
  sun: 'sun', sunday: 'sun', '周日': 'sun', '周天': 'sun', '星期日': 'sun', '星期天': 'sun',
};

export function weekdayToken(dateKey) {
  const d = parseDateKey(dateKey);
  if (!d) throw validationError('日期非法');
  return JS_TO_TOKEN[d.getDay()];
}

/** 排序并去重，只保留合法星期缩写。 */
export function normalizeDays(days) {
  if (!Array.isArray(days)) return [];
  const set = new Set(days.map((d) => (typeof d === 'string' ? d.toLowerCase() : '')).filter((d) => DAY_LABELS[d]));
  return DAY_TOKENS.filter((d) => set.has(d));
}

/** 解析用户输入（中文/英文/逗号分隔）→ 星期缩写数组。无法识别的项抛校验错误。 */
export function parseDaysInput(text) {
  if (Array.isArray(text)) return normalizeDays(text);
  if (typeof text !== 'string' || !text.trim()) return [];
  const out = new Set();
  for (const raw of text.split(/[\s,，、;；/|]+/)) {
    const part = raw.trim().toLowerCase();
    if (!part) continue;
    const token = DAY_ALIASES[part];
    if (!token) throw validationError(`无法识别的星期：${raw}（可用：周一~周日，或 mon/tue/wed/thu/fri/sat/sun）`);
    out.add(token);
  }
  return DAY_TOKENS.filter((d) => out.has(d));
}

export function daysToText(days) {
  return normalizeDays(days).map((d) => DAY_LABELS[d]).join('、');
}

/** 频率类型：每天 / 工作日 / 周末 / 自定义。 */
export function scheduleType(days) {
  const norm = normalizeDays(days);
  if (norm.length === 7) return 'daily';
  if (norm.join(',') === 'mon,tue,wed,thu,fri') return 'weekdays';
  if (norm.join(',') === 'sat,sun') return 'weekends';
  return 'custom';
}

export function scheduleLabel(days) {
  const type = scheduleType(days);
  if (type !== 'custom') return SCHEDULE_PRESETS[type].label;
  return `自定义：${daysToText(days)}`;
}

/** 由表单的频率选择与自定义输入得到 days。 */
export function resolveSchedule({ frequency = 'daily', customDays = '' } = {}) {
  if (frequency === 'custom') {
    const days = parseDaysInput(customDays);
    if (!days.length) throw validationError('自定义频率至少选择一天（例如：周一,周三,周五）');
    return days;
  }
  const preset = SCHEDULE_PRESETS[frequency];
  if (!preset) throw validationError('频率只能是每天/工作日/周末/自定义');
  return [...preset.days];
}

function cleanName(name) {
  const s = typeof name === 'string' ? name.trim() : '';
  if (!s) throw validationError('习惯名称不能为空');
  if (s.length > 100) throw validationError('习惯名称不能超过 100 个字符');
  return s;
}

export function createHabit(store, input = {}) {
  const name = cleanName(input.name);
  const description = typeof input.description === 'string' ? input.description.slice(0, 2000) : '';
  let days;
  if (input.days !== undefined) {
    days = normalizeDays(input.days);
    if (!days.length) throw validationError('习惯频率至少需要一天');
  } else {
    days = resolveSchedule({ frequency: input.frequency || 'daily', customDays: input.customDays || '' });
  }
  const order = Number.isFinite(input.order) ? input.order : store.list('habits').filter((h) => !h.deletedAt).length;
  return store.transaction((tx) => tx.put('habits', {
    name, description, days, active: input.active !== false, order,
  })).result;
}

export function updateHabit(store, id, patch = {}) {
  const existing = requireHabit(store, id);
  const next = {
    ...existing,
    name: patch.name !== undefined ? cleanName(patch.name) : existing.name,
    description: patch.description !== undefined ? String(patch.description).slice(0, 2000) : existing.description,
    active: patch.active !== undefined ? patch.active !== false : existing.active,
  };
  if (patch.days !== undefined) {
    next.days = normalizeDays(patch.days);
    if (!next.days.length) throw validationError('习惯频率至少需要一天');
  } else if (patch.frequency !== undefined) {
    next.days = resolveSchedule({ frequency: patch.frequency, customDays: patch.customDays || '' });
  }
  return store.transaction((tx) => tx.put('habits', next)).result;
}

export function toggleActive(store, id) {
  const h = requireHabit(store, id);
  return updateHabit(store, id, { active: !h.active });
}

export function deleteHabit(store, id) {
  const h = requireHabit(store, id);
  return softDelete(store, 'habits', id, { label: `习惯：${h.name}` });
}

function requireHabit(store, id) {
  const h = store.find('habits', id);
  if (!h || h.deletedAt) throw notFound('习惯', id);
  return h;
}

export function listHabits(store, { includeInactive = true } = {}) {
  return store.list('habits')
    .filter((h) => !h.deletedAt && (includeInactive || h.active))
    .sort((a, b) => a.order - b.order || String(a.createdAt).localeCompare(String(b.createdAt)));
}

export function isScheduledOn(habit, dateKey) {
  if (!habit || !Array.isArray(habit.days) || !habit.days.length) return false;
  return habit.days.includes(weekdayToken(dateKey));
}

export function getEntry(store, habitId, dateKey) {
  if (!isValidDateKey(dateKey)) return null;
  return store.list('habitEntries').find((e) => e.habitId === habitId && e.date === dateKey) || null;
}

/**
 * 每日打卡。同一天重复打卡是幂等的（更新说明，不产生重复记录）。
 * input.date 缺省为今天；input.note 可选的备注。
 */
export function checkIn(store, habitId, input = {}) {
  const habit = requireHabit(store, habitId);
  if (!habit.active) throw validationError('习惯已停用，请先重新启用再打卡');
  const date = input.date || localDateKey(store.now());
  if (!isValidDateKey(date)) throw validationError('打卡日期必须是 YYYY-MM-DD');
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : '';
  const existing = getEntry(store, habitId, date);
  const rec = store.transaction((tx) => tx.put('habitEntries', {
    ...(existing || {}), habitId, date, status: 'done', note: note || (existing && existing.status === 'done' ? existing.note : ''),
  })).result;
  return { entry: rec, habit };
}

/** 跳过（例外）：必须填写原因；已有该日记录则覆盖为 skipped。 */
export function skipHabit(store, habitId, input = {}) {
  const habit = requireHabit(store, habitId);
  if (!habit.active) throw validationError('习惯已停用，请先重新启用再跳过');
  const date = input.date || localDateKey(store.now());
  if (!isValidDateKey(date)) throw validationError('跳过日期必须是 YYYY-MM-DD');
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (!note) throw validationError('跳过习惯时必须填写原因');
  if (note.length > 500) throw validationError('原因不能超过 500 个字符');
  const existing = getEntry(store, habitId, date);
  const rec = store.transaction((tx) => tx.put('habitEntries', {
    ...(existing || {}), habitId, date, status: 'skipped', note,
  })).result;
  return { entry: rec, habit };
}

export function removeEntry(store, entryId) {
  const entry = store.find('habitEntries', entryId);
  if (!entry) throw notFound('打卡记录', entryId);
  store.transaction((tx) => tx.remove('habitEntries', entryId));
  return entry;
}

/**
 * 撤销最近一次“已打卡”记录。habitId 为空时在所有习惯里找最近一条。
 * 返回被撤销的记录与被撤销习惯；没有可撤销记录时返回 null。
 */
export function undoLastCheckIn(store, habitId = null) {
  const entries = store.list('habitEntries').filter((e) => e.status === 'done' && (!habitId || e.habitId === habitId));
  if (!entries.length) return null;
  entries.sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const last = entries[0];
  const habit = store.find('habits', last.habitId) || null;
  store.transaction((tx) => tx.remove('habitEntries', last.id));
  return { entry: last, habit };
}

export function history(store, habitId, { limit = 30 } = {}) {
  return store.list('habitEntries')
    .filter((e) => e.habitId === habitId)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .slice(0, limit);
}

function entryMap(store, habitId) {
  const map = new Map();
  for (const e of store.list('habitEntries')) if (e.habitId === habitId) map.set(e.date, e);
  return map;
}

/**
 * 连续记录统计。
 * 规则（与测试约定一致）：
 *  - 只看习惯的“计划日”（habit.days 包含该星期）；非计划日的记录不计入连续，也不打断连续。
 *  - 计划日 status=skipped 视为豁免：既不加连续天数，也不打断连续。
 *  - 计划日没有记录（漏打）：打断当前连续（之后重新计数）。
 *  - 今天若是计划日且尚未打卡：不打断当前连续（当前连续截至昨天）；一旦今天打卡则 +1。
 *  - 当前连续从 today 往前数到第一个漏打的计划日为止；从 createdAt 所在日期起算，最多回看 730 天。
 */
export function computeStats(store, habit, today = null) {
  const day = today || localDateKey(store.now());
  const createdKey = localDateKey(habit.createdAt);
  const startKey = createdKey < addDaysKey(day, -730) ? addDaysKey(day, -730) : createdKey;
  const entries = entryMap(store, habit.id);
  const keys = dateRangeKeys(startKey, day);
  let longest = 0;
  let run = 0;
  let scheduledDays = 0;
  let doneOnScheduled = 0;
  let skippedOnScheduled = 0;
  for (const k of keys) {
    if (!isScheduledOn(habit, k)) continue;
    scheduledDays += 1;
    const e = entries.get(k);
    if (e && e.status === 'done') { run += 1; doneOnScheduled += 1; if (run > longest) longest = run; }
    else if (e && e.status === 'skipped') { skippedOnScheduled += 1; /* 豁免：不打断也不加 */ }
    else if (k === day) { /* 今天尚未打卡：不打断 */ }
    else run = 0;
  }
  // 当前连续：从今天往回，直到漏打的那个计划日（不含）；跳过与未到期的今天都不影响。
  let current = 0;
  let cursor = day;
  const earliest = startKey;
  for (let i = 0; i < 800 && cursor >= earliest; i += 1) {
    if (isScheduledOn(habit, cursor)) {
      const e = entries.get(cursor);
      if (e && e.status === 'done') current += 1;
      else if (e && e.status === 'skipped') { /* 豁免 */ }
      else if (cursor === day) { /* 今天尚未打卡 */ }
      else break;
    }
    cursor = addDaysKey(cursor, -1);
  }
  // 累计口径：totalDone/totalSkipped 统计该习惯全部已记录的日子（含非计划日），与完成率的分母 scheduledDays 不同。
  const all = [...entries.values()];
  const totalDone = all.filter((e) => e.status === 'done').length;
  const totalSkipped = all.filter((e) => e.status === 'skipped').length;
  const completionRate = scheduledDays > 0 ? Math.round((doneOnScheduled / scheduledDays) * 100) : 0;
  return {
    habitId: habit.id,
    date: day,
    currentStreak: current,
    longestStreak: Math.max(longest, current),
    totalDone,
    totalSkipped,
    scheduledDays,
    doneOnScheduled,
    skippedOnScheduled,
    completionRate,
  };
}

export function currentStreak(store, habitId, today = null) {
  const habit = requireHabit(store, habitId);
  return computeStats(store, habit, today).currentStreak;
}

/** 今日待打卡状态：'done' | 'skipped' | 'pending' | 'notScheduled' */
export function todayStatus(store, habit, today = null) {
  const day = today || localDateKey(store.now());
  if (!isScheduledOn(habit, day)) return 'notScheduled';
  const e = getEntry(store, habit.id, day);
  if (!e) return 'pending';
  return e.status === 'done' ? 'done' : 'skipped';
}

export function todaySummary(store, habit, today = null) {
  const day = today || localDateKey(store.now());
  const entry = getEntry(store, habit.id, day);
  const stats = computeStats(store, habit, day);
  return { status: todayStatus(store, habit, day), entry, streak: stats.currentStreak, stats };
}
