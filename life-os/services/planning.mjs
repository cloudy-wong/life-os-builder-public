// 计划领域服务：目标（短期/长期）、日/周/月计划、时间块与任务关联、完成状态联动与结转。
import { validationError, notFound } from '../core/storage/errors.mjs';
import { isValidDateKey, isValidTimeKey, localDateKey, parseDateKey, addDaysKey, startOfWeek, addDays } from '../core/storage/datetime.mjs';
import { newId } from '../core/storage/schema.mjs';
import { softDelete } from '../core/storage/trash.mjs';

export const PERIODS = Object.freeze(['day', 'week', 'month']);
export const PERIOD_LABELS = Object.freeze({ day: '日', week: '周', month: '月' });
export const GOAL_STATUS_LABELS = Object.freeze({ active: '进行中', paused: '已暂停', done: '已完成' });
export const HORIZON_LABELS = Object.freeze({ short: '短期', long: '长期' });

function cleanTitle(v, label = '标题', max = 200) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw validationError(`${label}不能为空`);
  if (s.length > max) throw validationError(`${label}不能超过 ${max} 个字符`);
  return s;
}

function cleanDate(v, label) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !isValidDateKey(v)) throw validationError(`${label}必须是有效日期（YYYY-MM-DD）`);
  return v;
}

function cleanTime(v, label) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !isValidTimeKey(v)) throw validationError(`${label}必须是 HH:MM（00:00–23:59）`);
  return v;
}

function cleanFocus(v) {
  if (v === undefined || v === null) return [];
  const arr = Array.isArray(v) ? v : String(v).split(/[\n,，]+/);
  return arr.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean).slice(0, 20);
}

// ---------- 周期定位 ----------

export function todayKey(store) {
  return localDateKey(store.now());
}

/** 把任意日期规整为某周期的定位键：day→YYYY-MM-DD；week→该周周一；month→YYYY-MM-01。 */
export function periodAnchor(period, dateKey, store = null) {
  const key = dateKey || (store ? todayKey(store) : localDateKey(new Date()));
  if (!isValidDateKey(key)) throw validationError('日期必须是 YYYY-MM-DD');
  if (period === 'day') return key;
  if (period === 'week') return localDateKey(startOfWeek(parseDateKey(key)));
  if (period === 'month') return `${key.slice(0, 7)}-01`;
  throw validationError('周期只能是 day/week/month');
}

export function shiftAnchor(period, anchorKey, delta) {
  const base = parseDateKey(periodAnchor(period, anchorKey));
  if (period === 'day') return addDaysKey(anchorKey, delta);
  if (period === 'week') return addDaysKey(periodAnchor('week', anchorKey), delta * 7);
  const d = new Date(base.getFullYear(), base.getMonth() + delta, 1);
  return localDateKey(d);
}

export function nextAnchor(period, anchorKey) {
  return shiftAnchor(period, anchorKey, 1);
}

/** 计划所处周期的规范定位键（旧数据或手工构造的计划也容错）。 */
export function planAnchor(plan) {
  if (plan.period === 'day') return plan.date || null;
  if (plan.period === 'week') return plan.weekStart || null;
  return plan.month ? `${plan.month}-01` : null;
}

export function anchorFields(period, dateKey) {
  const p = periodAnchor(period, dateKey);
  if (period === 'day') return { date: p, weekStart: null, month: null };
  if (period === 'week') return { date: null, weekStart: p, month: null };
  return { date: null, weekStart: null, month: p.slice(0, 7) };
}

export function anchorLabel(period, anchorKey) {
  const p = periodAnchor(period, anchorKey);
  if (period === 'day') return p;
  if (period === 'week') return `${p} ~ ${addDaysKey(p, 6)}`;
  return p.slice(0, 7);
}

/** 某日期落在哪些周期里（用于今日聚合：日计划 + 本周的周计划 + 本月的月计划）。 */
export function anchorsForDate(dateKey) {
  return { day: periodAnchor('day', dateKey), week: periodAnchor('week', dateKey), month: periodAnchor('month', dateKey) };
}

// ---------- 目标 ----------

function cleanGoal(input, existing = null) {
  const base = existing || {};
  const pick = (k, fb) => (input && Object.prototype.hasOwnProperty.call(input, k) ? input[k] : fb);
  const status = pick('status', base.status ?? 'active');
  if (!Object.keys(GOAL_STATUS_LABELS).includes(status)) throw validationError('目标状态只能是 active/paused/done');
  const horizon = pick('horizon', base.horizon ?? 'short');
  if (!Object.keys(HORIZON_LABELS).includes(horizon)) throw validationError('目标周期只能是 short（短期）或 long（长期）');
  let progress = pick('progress', base.progress ?? 0);
  if (typeof progress === 'string' && progress.trim() !== '') progress = Number(progress);
  if (!Number.isFinite(progress)) throw validationError('进度必须是 0–100 的数字');
  progress = Math.round(Math.min(100, Math.max(0, progress)));
  return {
    title: cleanTitle(pick('title', base.title), '目标标题'),
    description: typeof pick('description', base.description ?? '') === 'string' ? String(pick('description', base.description ?? '')).slice(0, 5000) : '',
    status,
    horizon,
    targetDate: cleanDate(pick('targetDate', base.targetDate ?? null), '目标日期'),
    progress,
  };
}

export function createGoal(store, input = {}) {
  const fields = cleanGoal(input);
  return store.transaction((tx) => tx.put('goals', fields)).result;
}

function requireGoal(store, id) {
  const g = store.find('goals', id);
  if (!g || g.deletedAt) throw notFound('目标', id);
  return g;
}

export function updateGoal(store, id, patch = {}) {
  const existing = requireGoal(store, id);
  const fields = cleanGoal(patch, existing);
  return store.transaction((tx) => tx.put('goals', { ...fields, id })).result;
}

export function toggleGoalDone(store, id) {
  const g = requireGoal(store, id);
  if (g.status === 'done') return updateGoal(store, id, { status: 'active' });
  return updateGoal(store, id, { status: 'done', progress: 100 });
}

/** 调整进度（delta 为正负数，夹在 0–100）。进度达到 100 不会自动完成，完成由用户明确操作。 */
export function adjustGoalProgress(store, id, delta) {
  const g = requireGoal(store, id);
  const n = Number(delta);
  if (!Number.isFinite(n)) throw validationError('进度调整量必须是数字');
  return updateGoal(store, id, { progress: g.progress + n });
}

export function deleteGoal(store, id) {
  const g = requireGoal(store, id);
  return softDelete(store, 'goals', id, { label: `目标：${g.title}` });
}

/** 列出目标。options：horizon('short'|'long'|'all')、status('active'|'paused'|'done'|'all')、search。 */
export function listGoals(store, options = {}) {
  const horizon = options.horizon || 'all';
  const status = options.status || 'all';
  const search = typeof options.search === 'string' ? options.search.trim().toLowerCase() : '';
  return store.list('goals')
    .filter((g) => {
      if (g.deletedAt) return false;
      if (horizon !== 'all' && g.horizon !== horizon) return false;
      if (status !== 'all' && g.status !== status) return false;
      if (search && ![g.title, g.description].join('\n').toLowerCase().includes(search)) return false;
      return true;
    })
    .sort((a, b) => {
      const ad = a.status === 'done' ? 1 : 0;
      const bd = b.status === 'done' ? 1 : 0;
      if (ad !== bd) return ad - bd;
      return (a.targetDate || '9999-12-31').localeCompare(b.targetDate || '9999-12-31') || String(a.createdAt).localeCompare(String(b.createdAt));
    });
}

export function getGoal(store, id) {
  return requireGoal(store, id);
}

// ---------- 计划 ----------

export function createPlan(store, input = {}) {
  const title = cleanTitle(input.title, '计划标题');
  const period = input.period || 'day';
  if (!PERIODS.includes(period)) throw validationError('计划周期只能是 day/week/month');
  const anchor = input.anchor || input.date || todayKey(store);
  const fields = { title, period, ...anchorFields(period, anchor), focus: cleanFocus(input.focus), notes: typeof input.notes === 'string' ? input.notes.slice(0, 5000) : '', timeBlocks: [], done: false, completedAt: null };
  return store.transaction((tx) => tx.put('plans', fields)).result;
}

function requirePlan(store, id) {
  const p = store.find('plans', id);
  if (!p || p.deletedAt) throw notFound('计划', id);
  return p;
}

export function getPlan(store, id) {
  return requirePlan(store, id);
}

/** 更新计划基本信息（标题、重点、备注）。周期与日期不可改；如需换周期请新建。 */
export function updatePlan(store, id, patch = {}) {
  const existing = requirePlan(store, id);
  const next = { ...existing };
  if (patch.title !== undefined) next.title = cleanTitle(patch.title, '计划标题');
  if (patch.focus !== undefined) next.focus = cleanFocus(patch.focus);
  if (patch.notes !== undefined) next.notes = typeof patch.notes === 'string' ? patch.notes.slice(0, 5000) : '';
  return store.transaction((tx) => tx.put('plans', next)).result;
}

export function deletePlan(store, id) {
  const p = requirePlan(store, id);
  return softDelete(store, 'plans', id, { label: `计划：${p.title}` });
}

/** 某周期的计划列表（不过滤完成状态）。 */
export function listPlans(store, period, anchorKey, { includeDeleted = false } = {}) {
  if (!PERIODS.includes(period)) throw validationError('计划周期只能是 day/week/month');
  const p = periodAnchor(period, anchorKey);
  return store.list('plans')
    .filter((plan) => (includeDeleted || !plan.deletedAt) && plan.period === period && planAnchor(plan) === p)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

/** 覆盖某日期的所有计划：当日日计划 + 当周周计划 + 当月月计划。daily-todo 用它做今日计划聚合。 */
export function plansForDate(store, dateKey, { includeDeleted = false } = {}) {
  const a = anchorsForDate(dateKey);
  return {
    day: listPlans(store, 'day', a.day, { includeDeleted }),
    week: listPlans(store, 'week', a.week, { includeDeleted }),
    month: listPlans(store, 'month', a.month, { includeDeleted }),
  };
}

function findPlanForAnchor(store, period, anchorKey) {
  const all = listPlans(store, period, anchorKey);
  return all.find((p) => !p.done) || all[0] || null;
}

/** 确保某周期存在一个计划（用于结转目标）；不存在则新建。 */
export function ensurePlanForPeriod(store, period, anchorKey, title) {
  const existing = findPlanForAnchor(store, period, anchorKey);
  if (existing) return existing;
  return createPlan(store, { title: title || `${PERIOD_LABELS[period]}计划`, period, anchor: anchorKey });
}

// ---------- 时间块 ----------

function cleanBlock(store, input, existing = null) {
  const base = existing || {};
  const pick = (k, fb) => (input && Object.prototype.hasOwnProperty.call(input, k) ? input[k] : fb);
  const title = cleanTitle(pick('title', base.title), '时间块标题');
  const start = cleanTime(pick('start', base.start ?? null), '开始时间');
  const end = cleanTime(pick('end', base.end ?? null), '结束时间');
  if (start && end && end < start) throw validationError('结束时间不能早于开始时间');
  let taskId = pick('taskId', base.taskId ?? null);
  if (taskId === '') taskId = null;
  if (taskId !== null) {
    if (typeof taskId !== 'string') throw validationError('关联任务非法');
    const task = store.find('tasks', taskId);
    if (!task || task.deletedAt) throw validationError('要关联的任务不存在或已删除');
  }
  const note = typeof pick('note', base.note ?? '') === 'string' ? String(pick('note', base.note ?? '')).slice(0, 2000) : '';
  return { id: base.id || newId(), title, start, end, note, done: base.done === true, taskId };
}

function recomputePlanDone(plan) {
  const blocks = plan.timeBlocks || [];
  if (blocks.length === 0) return { done: plan.done === true, completedAt: plan.completedAt ?? null };
  const allDone = blocks.every((b) => b.done);
  if (allDone) return { done: true, completedAt: plan.completedAt || new Date().toISOString() };
  return { done: false, completedAt: null };
}

export function addTimeBlock(store, planId, input = {}) {
  const plan = requirePlan(store, planId);
  const block = cleanBlock(store, input);
  let done = block.done;
  if (block.taskId) {
    const task = store.find('tasks', block.taskId);
    if (task && task.status === 'done') done = true;
  }
  const blocks = [...plan.timeBlocks, { ...block, done }];
  const next = { ...plan, timeBlocks: blocks };
  if (!done) { next.done = false; next.completedAt = null; }
  else Object.assign(next, recomputePlanDone({ ...next, done: false }));
  const saved = store.transaction((tx) => tx.put('plans', next)).result;
  return { plan: saved, block: saved.timeBlocks[saved.timeBlocks.length - 1] };
}

export function updateTimeBlock(store, planId, blockId, patch = {}) {
  const plan = requirePlan(store, planId);
  const idx = plan.timeBlocks.findIndex((b) => b.id === blockId);
  if (idx < 0) throw notFound('时间块', blockId);
  const block = cleanBlock(store, patch, plan.timeBlocks[idx]);
  const blocks = plan.timeBlocks.map((b) => (b.id === blockId ? block : b));
  const next = { ...plan, timeBlocks: blocks };
  Object.assign(next, recomputePlanDone(next));
  const saved = store.transaction((tx) => tx.put('plans', next)).result;
  return { plan: saved, block: saved.timeBlocks.find((b) => b.id === blockId) };
}

export function removeTimeBlock(store, planId, blockId) {
  const plan = requirePlan(store, planId);
  if (!plan.timeBlocks.some((b) => b.id === blockId)) throw notFound('时间块', blockId);
  const next = { ...plan, timeBlocks: plan.timeBlocks.filter((b) => b.id !== blockId) };
  Object.assign(next, recomputePlanDone(next));
  return { plan: store.transaction((tx) => tx.put('plans', next)).result, removed: blockId };
}

/** 关联/取消关联任务：taskId=null 取消关联。关联一个已完成任务时时间块同步为已完成。 */
export function setBlockTask(store, planId, blockId, taskId) {
  const plan = requirePlan(store, planId);
  const block = plan.timeBlocks.find((b) => b.id === blockId);
  if (!block) throw notFound('时间块', blockId);
  let patch = { taskId: taskId || null };
  if (taskId) {
    const task = store.find('tasks', taskId);
    if (!task || task.deletedAt) throw validationError('要关联的任务不存在或已删除');
    patch.done = task.status === 'done' || block.done;
  }
  return updateTimeBlock(store, planId, blockId, patch);
}

/** 把任务的完成状态同步到所有关联它的时间块，并重算计划完成状态。返回受影响计划数。 */
export function syncTaskStatusIntoPlans(store, task) {
  const done = task.status === 'done';
  let changed = 0;
  const plans = store.list('plans').filter((p) => !p.deletedAt && p.timeBlocks.some((b) => b.taskId === task.id));
  if (!plans.length) return 0;
  store.transaction((tx) => {
    for (const plan of plans) {
      const blocks = plan.timeBlocks.map((b) => (b.taskId === task.id && b.done !== done ? { ...b, done } : b));
      const next = { ...plan, timeBlocks: blocks };
      Object.assign(next, recomputePlanDone(next));
      // 只写回实际有变化的计划，避免无意义 revision 增长
      if (JSON.stringify(next) !== JSON.stringify(plan)) { tx.put('plans', next); changed += 1; }
    }
  });
  return changed;
}

/**
 * 切换计划完成状态。
 *  markDone=true：计划完成、全部时间块完成、关联的未完成任务一并完成；完成时间记录为 now。
 *  markDone=false：计划恢复未完成、清除完成时间；时间块保持原状。
 */
export function togglePlanDone(store, planId, markDone = null) {
  const plan = requirePlan(store, planId);
  const target = markDone === null ? !plan.done : markDone !== false;
  const nowIso = store.now().toISOString();
  const saved = store.transaction((tx) => {
    let blocks = plan.timeBlocks;
    if (target) {
      blocks = blocks.map((b) => ({ ...b, done: true }));
      const linked = [...new Set(blocks.map((b) => b.taskId).filter(Boolean))];
      for (const taskId of linked) {
        const task = tx.get('tasks', taskId);
        if (task && !task.deletedAt && task.status === 'open') tx.put('tasks', { ...task, status: 'done', completedAt: nowIso });
      }
    }
    return tx.put('plans', { ...plan, timeBlocks: blocks, done: target, completedAt: target ? nowIso : null });
  });
  return saved.result;
}

/**
 * 切换时间块完成状态；若关联任务存在，则同步任务完成/恢复；随后重算计划完成状态。
 * 返回 { plan, block, task }。
 */
export function toggleBlockDone(store, planId, blockId) {
  const plan = requirePlan(store, planId);
  const block = plan.timeBlocks.find((b) => b.id === blockId);
  if (!block) throw notFound('时间块', blockId);
  const target = !block.done;
  const nowIso = store.now().toISOString();
  const saved = store.transaction((tx) => {
    let task = null;
    if (block.taskId) {
      const t = tx.get('tasks', block.taskId);
      if (t && !t.deletedAt) {
        task = tx.put('tasks', { ...t, status: target ? 'done' : 'open', completedAt: target ? nowIso : null });
      }
    }
    const blocks = plan.timeBlocks.map((b) => (b.id === blockId ? { ...b, done: target } : b));
    const next = { ...plan, timeBlocks: blocks };
    Object.assign(next, recomputePlanDone(next));
    return tx.put('plans', next);
    // task 在事务外通过 saved 关联返回
  });
  const savedPlan = saved.result;
  let task = null;
  if (block.taskId) task = store.find('tasks', block.taskId) || null;
  return { plan: savedPlan, block: savedPlan.timeBlocks.find((b) => b.id === blockId), task };
}

/**
 * 结转：把选中计划里未完成的时间块移到下一个周期（或指定的 toDate 所在周期），保留关联任务与备注。
 * 目标周期没有计划时自动创建一个。已完成的时间块留在原计划。
 * 返回 { moved, sourcePlan, targetPlan }；没有可结转项时 moved=0、targetPlan=null。
 */
export function rolloverPlan(store, planId, { toDate = null } = {}) {
  const plan = requirePlan(store, planId);
  const curAnchor = planAnchor(plan);
  if (!curAnchor) throw validationError('计划缺少周期定位日期，无法结转');
  const targetDate = toDate || nextAnchor(plan.period, curAnchor);
  if (!isValidDateKey(targetDate)) throw validationError('结转目标日期必须是 YYYY-MM-DD');
  const targetAnchor = periodAnchor(plan.period, targetDate);
  if (targetAnchor === curAnchor) throw validationError('目标周期与当前周期相同，无需结转');
  if (targetDate < curAnchor) throw validationError('只能结转到之后的周期');
  const pending = plan.timeBlocks.filter((b) => !b.done);
  if (!pending.length) return { moved: 0, sourcePlan: plan, targetPlan: null };
  const result = store.transaction((tx) => {
    const remaining = plan.timeBlocks.filter((b) => b.done);
    const sourceNext = { ...plan, timeBlocks: remaining };
    Object.assign(sourceNext, recomputePlanDone(sourceNext));
    const srcSaved = tx.put('plans', sourceNext);
    const candidates = tx.all('plans').filter((p) => !p.deletedAt && p.id !== plan.id && p.period === plan.period && planAnchor(p) === targetAnchor)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    let target = candidates[0];
    if (!target) {
      const fields = { title: `${plan.title}（结转）`, period: plan.period, ...anchorFields(plan.period, targetAnchor), focus: [], notes: plan.notes || '', timeBlocks: [], done: false, completedAt: null };
      target = tx.put('plans', fields);
    }
    const existingIds = new Set(target.timeBlocks.map((b) => b.id));
    const moved = pending.map((b) => ({ ...b, id: existingIds.has(b.id) ? newId() : b.id }));
    const merged = [...target.timeBlocks, ...moved];
    const targetNext = { ...target, timeBlocks: merged };
    Object.assign(targetNext, recomputePlanDone({ ...targetNext, done: false }));
    const tgtSaved = tx.put('plans', targetNext);
    return { moved: pending.length, sourcePlan: srcSaved, targetPlan: tgtSaved };
  });
  return result.result;
}

/** 计划进度摘要：时间块完成数/总数、关联任务数。 */
export function planSummary(plan) {
  const total = plan.timeBlocks.length;
  const doneBlocks = plan.timeBlocks.filter((b) => b.done).length;
  return { total, doneBlocks, linked: plan.timeBlocks.filter((b) => b.taskId).length };
}
