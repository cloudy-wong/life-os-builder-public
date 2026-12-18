// 每日待办聚合服务：把任务、习惯、计划时间块按“今天”聚合，并提供一键结转未完成项。
import { validationError } from '../core/storage/errors.mjs';
import { isValidDateKey, localDateKey, parseDateKey, weekdayName } from '../core/storage/datetime.mjs';
import { PRIORITY_RANK } from './tasks.mjs';
import { listHabits, todayStatus, computeStats, getEntry } from './habits.mjs';
import { plansForDate, periodAnchor, planAnchor, rolloverPlan } from './planning.mjs';
import { rolloverOverdueTasks } from './tasks.mjs';

export const REASON_LABELS = Object.freeze({ overdue: '逾期', due: '今日到期', scheduled: '今日计划' });
export const PERIOD_ORDER = Object.freeze({ day: 0, week: 1, month: 2 });

export function resolveToday(store, today = null) {
  if (today === null || today === undefined) return localDateKey(store.now());
  if (!isValidDateKey(today)) throw validationError('日期必须是 YYYY-MM-DD');
  return today;
}

/** 任务在 day 视角下的归属原因；不属于今日待办返回空数组。 */
export function taskReasons(task, day) {
  if (!task || task.deletedAt || task.status !== 'open') return [];
  const reasons = [];
  if ((task.dueDate && task.dueDate < day) || (task.scheduledDate && task.scheduledDate < day)) reasons.push('overdue');
  if (task.dueDate === day && !reasons.includes('overdue')) reasons.push('due');
  if (task.scheduledDate === day && !reasons.includes('overdue')) reasons.push('scheduled');
  return reasons;
}

/**
 * 聚合某天的待办视图数据。
 *  - 任务：未完成且（到期日或计划日 ≤ 今天）；分为逾期 / 今日到期 / 今日计划，去重。
 *  - 习惯：今天需要执行的启用习惯，附带今日状态（done/skipped/pending）与连续统计。
 *  - 时间块：今天所在日/周/月计划的全部时间块；未完成进入待办列表，已完成计入统计。
 *  - 已经完成的任务（completedAt 落在当天）单独列出，用于“今日已完成”反馈。
 */
export function aggregateToday(store, today = null) {
  const day = resolveToday(store, today);

  // --- 任务 ---
  const overdue = [];
  const dueToday = [];
  const scheduledOnly = [];
  for (const t of store.list('tasks')) {
    const reasons = taskReasons(t, day);
    if (!reasons.length) continue;
    const item = { type: 'task', id: t.id, task: t, reasons, title: t.title };
    if (reasons.includes('overdue')) overdue.push(item);
    else if (reasons.includes('due')) dueToday.push(item);
    else scheduledOnly.push(item);
  }
  const byPriority = (a, b) => (PRIORITY_RANK[a.task.priority] ?? 9) - (PRIORITY_RANK[b.task.priority] ?? 9) || (a.task.dueDate || '9999-99-99').localeCompare(b.task.dueDate || '9999-99-99');
  overdue.sort(byPriority);
  dueToday.sort(byPriority);
  scheduledOnly.sort(byPriority);
  const completedToday = [];
  for (const t of store.list('tasks')) {
    if (t.deletedAt || t.status !== 'done' || !t.completedAt) continue;
    if (localDateKey(new Date(t.completedAt)) === day) completedToday.push(t);
  }

  // --- 习惯 ---
  const habits = [];
  for (const h of listHabits(store, { includeInactive: false })) {
    if (h.days && h.days.length && !h.days.includes(weekdayTokenFor(day))) continue;
    const status = todayStatus(store, h, day);
    const stats = computeStats(store, h, day);
    const entry = getEntry(store, h.id, day);
    habits.push({ type: 'habit', id: h.id, habit: h, title: h.name, status, entry, stats });
  }
  // 待处理在前，已跳过/已完成在后
  const statusRank = { pending: 0, skipped: 1, done: 2, notScheduled: 3 };
  habits.sort((a, b) => (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9) || (a.habit.order ?? 0) - (b.habit.order ?? 0));

  // --- 时间块 ---
  const grouped = plansForDate(store, day);
  const blocks = [];
  let planCount = 0;
  let doneBlocks = 0;
  for (const period of ['day', 'week', 'month']) {
    const plansSorted = [...grouped[period]].sort((a, b) => period === 'day' ? 0 : String(a.createdAt).localeCompare(String(b.createdAt)));
    for (const plan of plansSorted) {
      planCount += 1;
      for (const block of plan.timeBlocks) {
        if (block.done) { doneBlocks += 1; continue; }
        const task = block.taskId ? store.find('tasks', block.taskId) || null : null;
        blocks.push({ type: 'block', id: `${plan.id}:${block.id}`, planId: plan.id, blockId: block.id, block, plan, period: plan.period, task, title: block.title });
      }
    }
  }
  blocks.sort((a, b) => PERIOD_ORDER[a.period] - PERIOD_ORDER[b.period] || (a.block.start || '99:99').localeCompare(b.block.start || '99:99'));

  const items = [...overdue, ...dueToday, ...scheduledOnly, ...habits, ...blocks];
  const counts = {
    tasks: { overdue: overdue.length, dueToday: dueToday.length, scheduledOnly: scheduledOnly.length, total: overdue.length + dueToday.length + scheduledOnly.length, completedToday: completedToday.length },
    habits: {
      scheduled: habits.length,
      done: habits.filter((h) => h.status === 'done').length,
      skipped: habits.filter((h) => h.status === 'skipped').length,
      pending: habits.filter((h) => h.status === 'pending').length,
    },
    blocks: { pending: blocks.length, done: doneBlocks, plans: planCount },
  };
  return { date: day, weekday: weekdayName(day), tasks: { overdue, dueToday, scheduledOnly, completedToday }, habits, blocks: { items: blocks, doneCount: doneBlocks, planCount }, items, counts };
}

function weekdayTokenFor(dateKey) {
  const d = parseDateKey(dateKey);
  // JS getDay(): 0=周日; tokens 与 habits 服务保持一致（mon..sun）
  return ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][d.getDay()];
}

/**
 * 一键结转：
 *  - 逾期/过期的未完成任务 → 今天；
 *  - 日计划（早于今天）→ 今天；周计划（早于本周）→ 本周；月计划（早于本月）→ 本月：未完成时间块移入对应周期的计划（不存在则创建）。
 * 不删除任何数据；已完成的块与任务保持原位。
 */
export function rolloverUnfinished(store, { today = null } = {}) {
  const day = resolveToday(store, today);
  const taskResult = rolloverOverdueTasks(store, day, day);
  let movedBlocks = 0;
  let movedPlans = 0;
  const thisWeek = periodAnchor('week', day);
  const thisMonth = `${day.slice(0, 7)}-01`;
  const plans = store.list('plans').filter((p) => !p.deletedAt).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  for (const plan of plans) {
    const anchor = planAnchor(plan);
    if (!anchor) continue;
    let outdated = false;
    if (plan.period === 'day') outdated = anchor < day;
    else if (plan.period === 'week') outdated = anchor < thisWeek;
    else if (plan.period === 'month') outdated = anchor < thisMonth;
    if (!outdated) continue;
    if (!plan.timeBlocks.some((b) => !b.done)) continue;
    const r = rolloverPlan(store, plan.id, { toDate: day });
    if (r.moved > 0) { movedBlocks += r.moved; movedPlans += 1; }
  }
  return { date: day, tasks: taskResult.count, blocks: movedBlocks, plansAffected: movedPlans };
}
