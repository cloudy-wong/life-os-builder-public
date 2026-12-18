// 任务领域服务：校验、CRUD、完成/恢复、子任务、改期、逾期结转与查询（筛选/排序/搜索）。
// 所有写入都在 store.transaction 内完成；视图层只调用这里的函数。
import { AppError, ErrorCodes, validationError, notFound } from '../core/storage/errors.mjs';
import {
  TASK_STATUSES,
  TASK_PRIORITIES,
} from '../core/storage/schema.mjs';
import { isValidDateKey, localDateKey } from '../core/storage/datetime.mjs';
import { softDelete, restoreFromTrash } from '../core/storage/trash.mjs';
import { newId } from '../core/storage/schema.mjs';
import { syncTaskStatusIntoPlans } from './planning.mjs';

export const PRIORITY_LABELS = Object.freeze({ low: '低', medium: '中', high: '高', urgent: '紧急' });
export const STATUS_LABELS = Object.freeze({ open: '进行中', done: '已完成', cancelled: '已取消' });
export const PRIORITY_RANK = Object.freeze({ urgent: 0, high: 1, medium: 2, low: 3 });
export const SORT_LABELS = Object.freeze({ priority: '优先级', due: '到期日', created: '创建时间', title: '标题' });
export const FILTER_LABELS = Object.freeze({ open: '进行中', today: '今天到期', overdue: '已逾期', done: '已完成', all: '全部' });
export const TASK_FILTERS = Object.freeze(['open', 'today', 'overdue', 'done', 'all']);
export const TASK_SORTS = Object.freeze(['priority', 'due', 'created', 'title']);

const MAX_TEXT = 100000;

function cleanTitle(title) {
  const s = typeof title === 'string' ? title.trim() : '';
  if (!s) throw validationError('标题不能为空');
  if (s.length > 200) throw validationError('标题不能超过 200 个字符');
  return s;
}

function cleanText(v, label, max = MAX_TEXT) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw validationError(`${label}必须是文本`);
  if (v.length > max) throw validationError(`${label}过长（最多 ${max} 个字符）`);
  return v;
}

function cleanDate(v, label) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !isValidDateKey(v)) throw validationError(`${label}必须是有效日期（YYYY-MM-DD）`);
  return v;
}

function cleanTags(v) {
  if (v === undefined || v === null) return [];
  if (typeof v === 'string') v = [v];
  if (!Array.isArray(v)) throw validationError('标签必须是数组');
  const out = [];
  for (const raw of v) {
    if (typeof raw !== 'string') throw validationError('标签必须是文本');
    for (const part of raw.split(/[,，\s]+/)) {
      const t = part.replace(/^#+/, '').trim();
      if (!t) continue;
      if (t.length > 30) throw validationError('单个标签不能超过 30 个字符');
      if (!out.includes(t)) out.push(t);
    }
    if (out.length > 30) throw validationError('标签数量不能超过 30 个');
  }
  return out;
}

function cleanSubtasks(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw validationError('子任务必须是数组');
  if (v.length > 100) throw validationError('子任务数量不能超过 100 个');
  return v.map((s) => {
    if (!s || typeof s !== 'object') throw validationError('子任务结构非法');
    const title = typeof s.title === 'string' ? s.title.trim() : '';
    if (!title) throw validationError('子任务标题不能为空');
    return { id: typeof s.id === 'string' && s.id ? s.id : newId(), title: title.slice(0, 200), done: s.done === true };
  });
}

function cleanEstimate(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'string' ? Number(v) : v;
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 100000) throw validationError('预计耗时必须是非负整数（分钟）');
  return n;
}

function cleanOptionalText(v, label) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw validationError(`${label}必须是文本`);
  return v.trim().slice(0, 200) || null;
}

/** 把用户输入整理成可写入的任务字段（不含 id/createdAt/updatedAt）。 */
export function buildTaskFields(input, existing = null) {
  const base = existing || {};
  const pick = (k, fallback) => (input && Object.prototype.hasOwnProperty.call(input, k) ? input[k] : fallback);
  const title = pick('title', base.title);
  const statusRaw = pick('status', base.status ?? 'open');
  if (!TASK_STATUSES.includes(statusRaw)) throw validationError('任务状态非法');
  const priority = pick('priority', base.priority ?? 'medium');
  if (!TASK_PRIORITIES.includes(priority)) throw validationError('优先级非法');
  const fields = {
    title: cleanTitle(title),
    notes: cleanText(pick('notes', base.notes ?? ''), '备注'),
    status: statusRaw,
    priority,
    dueDate: cleanDate(pick('dueDate', base.dueDate ?? null), '到期日期'),
    scheduledDate: cleanDate(pick('scheduledDate', base.scheduledDate ?? null), '计划日期'),
    projectId: cleanOptionalText(pick('projectId', base.projectId ?? null), '项目'),
    goalId: cleanOptionalText(pick('goalId', base.goalId ?? null), '目标'),
    tags: cleanTags(pick('tags', base.tags ?? [])),
    subtasks: cleanSubtasks(pick('subtasks', base.subtasks ?? [])),
    estimateMinutes: cleanEstimate(pick('estimateMinutes', base.estimateMinutes ?? null)),
    reminderAt: cleanOptionalText(pick('reminderAt', base.reminderAt ?? null), '提醒时间'),
    completedAt: base.completedAt ?? null,
    deletedAt: base.deletedAt ?? null,
    order: Number.isFinite(base.order) ? base.order : 0,
  };
  if (fields.status === 'done' && !fields.completedAt) {
    // completedAt 由调用方在事务中补：这里返回标记，由调用方设置。
    fields.completedAt = null;
  }
  if (fields.status !== 'done') fields.completedAt = null;
  return fields;
}

function requireTask(store, id) {
  const task = store.find('tasks', id);
  if (!task || task.deletedAt) throw notFound('任务', id);
  return task;
}

/** 新建任务。input 缺省 dueDate/scheduledDate 时使用 date 参数（若有）。 */
export function createTask(store, input = {}) {
  const fields = buildTaskFields(input);
  const nowIso = store.now().toISOString();
  if (fields.status === 'done') fields.completedAt = nowIso;
  return store.transaction((tx) => tx.put('tasks', fields)).result;
}

/** 更新任务：只覆盖 input 中出现的字段。 */
export function updateTask(store, id, patch = {}) {
  const existing = requireTask(store, id);
  const fields = buildTaskFields(patch, existing);
  const nowIso = store.now().toISOString();
  if (fields.status === 'done' && existing.status !== 'done') fields.completedAt = nowIso;
  return store.transaction((tx) => tx.put('tasks', { ...fields, id })).result;
}

/** 切换完成/恢复。已取消的任务会先恢复为进行中。 */
export function toggleDone(store, id) {
  const task = requireTask(store, id);
  const target = task.status === 'done' ? 'open' : 'done';
  return setTaskStatus(store, id, target);
}

export function setTaskStatus(store, id, status) {
  if (!TASK_STATUSES.includes(status)) throw validationError('任务状态非法');
  const updated = updateTask(store, id, { status });
  // 计划与关联任务状态保持一致：任务完成/恢复时同步它所在时间块与计划的完成状态。
  syncTaskStatusIntoPlans(store, updated);
  return updated;
}

/** 快捷添加：标题 + 日期（默认今天），用于每日视图与快速记录。 */
export function quickAddTask(store, input, date = null) {
  const data = typeof input === 'string' ? { title: input } : { ...(input || {}) };
  const day = cleanDate(date, '计划日期') || localDateKey(store.now());
  if (!data.dueDate) data.dueDate = day;
  data.scheduledDate = data.scheduledDate || day;
  return createTask(store, data);
}

export function getTask(store, id) {
  return requireTask(store, id);
}

/** 删除任务：进入回收站，可由 restoreTask 恢复。 */
export function deleteTask(store, id) {
  const task = requireTask(store, id);
  return softDelete(store, 'tasks', id, { label: `任务：${task.title}` });
}

/** 从回收站恢复最近删除的任务。 */
export function restoreTask(store, trashId) {
  return restoreFromTrash(store, trashId);
}

/** 列出回收站中的任务。 */
export function listDeletedTasks(store) {
  // 回收站记录的 deletedAt 是删除时间（不是二次删除标记）；任务集合里已不再保留该记录。
  return store.list('trash').filter((t) => t.collection === 'tasks');
}

export function toggleSubtask(store, taskId, subtaskId) {
  const task = requireTask(store, taskId);
  const subtasks = task.subtasks.map((s) => (s.id === subtaskId ? { ...s, done: !s.done } : s));
  if (!task.subtasks.some((s) => s.id === subtaskId)) throw notFound('子任务', subtaskId);
  return updateTask(store, taskId, { subtasks });
}

export function addSubtask(store, taskId, title) {
  const task = requireTask(store, taskId);
  const t = typeof title === 'string' ? title.trim() : '';
  if (!t) throw validationError('子任务标题不能为空');
  return updateTask(store, taskId, { subtasks: [...task.subtasks, { id: newId(), title: t.slice(0, 200), done: false }] });
}

/** 改期：把计划日期改到 date；到期日若已早于新日期则一并顺延，避免继续显示逾期。 */
export function rescheduleTask(store, id, date, { moveDue = true } = {}) {
  const task = requireTask(store, id);
  const next = cleanDate(date, '新日期');
  if (!next) throw validationError('新日期不能为空');
  const dueDate = moveDue && task.dueDate && task.dueDate < next ? next : task.dueDate;
  return updateTask(store, id, { scheduledDate: next, dueDate });
}

/** 结转逾期/过期未完成的任务到 today（默认今天）。返回 { count, tasks }。 */
export function rolloverOverdueTasks(store, today = null, toDate = null) {
  const day = cleanDate(today, '日期') || localDateKey(store.now());
  const target = cleanDate(toDate, '目标日期') || day;
  const due = store.list('tasks').filter(
    (t) => !t.deletedAt && t.status === 'open' && ((t.dueDate && t.dueDate < day) || (t.scheduledDate && t.scheduledDate < day)),
  );
  if (!due.length) return { count: 0, tasks: [] };
  const nowIso = store.now().toISOString();
  const tasks = [];
  store.transaction((tx) => {
    for (const t of due) {
      const dueDate = t.dueDate && t.dueDate < day ? target : t.dueDate;
      tasks.push(tx.put('tasks', { ...t, scheduledDate: target, dueDate, updatedAt: nowIso }));
    }
  });
  return { count: tasks.length, tasks };
}

function compareTasks(a, b, mode) {
  const rank = (t) => PRIORITY_RANK[t.priority] ?? 9;
  if (mode === 'title') return a.title.localeCompare(b.title, 'zh-CN');
  if (mode === 'created') return String(b.createdAt).localeCompare(String(a.createdAt)) || a.order - b.order;
  if (mode === 'due') {
    const ad = a.dueDate || '9999-99-99';
    const bd = b.dueDate || '9999-99-99';
    return ad.localeCompare(bd) || rank(a) - rank(b) || a.order - b.order;
  }
  // priority（默认）：未完成在前，然后优先级、到期日、手动顺序
  const ao = a.status === 'open' ? 0 : 1;
  const bo = b.status === 'open' ? 0 : 1;
  return ao - bo || rank(a) - rank(b) || (a.dueDate || '9999-99-99').localeCompare(b.dueDate || '9999-99-99') || a.order - b.order;
}

/**
 * 查询任务。options:
 *  status: 'open'|'done'|'cancelled'|'all'（默认 'all'）
 *  due: 'today'|'overdue'|'upcoming'|'none'|null
 *  priority: 单个或数组
 *  tags: 字符串数组（全部包含）
 *  projectId/goalId: 精确匹配
 *  search: 在标题、备注、标签、子任务标题中不区分大小写搜索
 *  sort: 'priority'|'due'|'created'|'title'
 */
export function queryTasks(store, options = {}) {
  const today = options.today || localDateKey(store.now());
  const status = options.status || 'all';
  const search = typeof options.search === 'string' ? options.search.trim().toLowerCase() : '';
  const priorities = options.priority ? (Array.isArray(options.priority) ? options.priority : [options.priority]) : null;
  const tags = options.tags || [];
  const list = store.list('tasks').filter((t) => {
    if (t.deletedAt) return false;
    if (status !== 'all' && t.status !== status) return false;
    if (priorities && !priorities.includes(t.priority)) return false;
    if (options.projectId && t.projectId !== options.projectId) return false;
    if (options.goalId && t.goalId !== options.goalId) return false;
    if (tags.length && !tags.every((tag) => t.tags.includes(tag))) return false;
    if (options.due === 'today' && t.dueDate !== today) return false;
    if (options.due === 'overdue' && !(t.dueDate && t.dueDate < today && t.status === 'open')) return false;
    if (options.due === 'upcoming' && !(t.dueDate && t.dueDate > today)) return false;
    if (options.due === 'none' && t.dueDate) return false;
    if (search) {
      const hay = [t.title, t.notes, t.tags.join(' '), t.subtasks.map((s) => s.title).join(' ')].join('\n').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
  const sort = TASK_SORTS.includes(options.sort) ? options.sort : 'priority';
  list.sort((a, b) => compareTasks(a, b, sort));
  return list;
}

/** 视图筛选（FILTERS）到 queryTasks 选项的映射。 */
export function filterToQuery(filter, { today, search = '', tag = '', sort = 'priority' } = {}) {
  const base = { search, sort, today, tags: tag ? [tag] : [] };
  switch (filter) {
    case 'open': return { ...base, status: 'open' };
    case 'today': return { ...base, status: 'open', due: 'today' };
    case 'overdue': return { ...base, status: 'open', due: 'overdue' };
    case 'done': return { ...base, status: 'done' };
    case 'all': return { ...base, status: 'all' };
    default: return { ...base, status: 'open' };
  }
}

/** 所有任务里出现过的标签（用于标签筛选）。 */
export function listTaskTags(store) {
  const set = new Set();
  for (const t of store.list('tasks')) if (!t.deletedAt) for (const tag of t.tags) set.add(tag);
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

/** 统计各筛选下的数量（当前搜索/标签之外的基础数量）。 */
export function countTasksByFilter(store, today = localDateKey(store.now())) {
  // 侧栏/工具栏每个视图帧只需要数量：一次线性扫描，避免为每个筛选各做一次完整排序。
  const out = {};
  for (const f of TASK_FILTERS) out[f] = 0;
  for (const t of store.list('tasks')) {
    if (t.deletedAt) continue;
    out.all += 1;
    if (t.status === 'open') {
      out.open += 1;
      if (t.dueDate === today) out.today += 1;
      if (t.dueDate && t.dueDate < today) out.overdue += 1;
    } else if (t.status === 'done') {
      out.done += 1;
    }
  }
  return out;
}

export { AppError, ErrorCodes };
