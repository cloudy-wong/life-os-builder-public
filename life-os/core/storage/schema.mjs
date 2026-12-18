// 文档 schema：集合定义、字段校验、默认值。所有写入都必须经过 validateRecord。
import crypto from 'node:crypto';
import { validationError } from './errors.mjs';
import { isValidDateKey, isValidTimeKey } from './datetime.mjs';

export const APP_VERSION = '1.0.0';
export const CURRENT_SCHEMA_VERSION = 4;
export const GOAL_HORIZONS = Object.freeze(['short', 'long']);

export const COLLECTIONS = Object.freeze([
  'tasks',
  'habits',
  'habitEntries',
  'goals',
  'plans',
  'notes',
  'projects',
  'milestones',
  'alarms',
  'drafts',
  'trash',
  'settings',
  'meta',
]);

export const SINGLETON_COLLECTIONS = Object.freeze(['settings', 'meta']);

export const TASK_STATUSES = Object.freeze(['open', 'done', 'cancelled']);
export const TASK_PRIORITIES = Object.freeze(['low', 'medium', 'high', 'urgent']);

export const DEFAULT_SETTINGS = Object.freeze({
  id: 'settings',
  theme: 'cyberpunk',
  language: 'zh-CN',
  unicode: true,
  color: true,
  editor: 'internal',
  extensions: { enabled: [] },
  files: { maxOpenBytes: 2 * 1024 * 1024, maxPreviewBytes: 512 * 1024 },
  alarms: { sound: false, notify: 'terminal' },
});

export function newId() {
  return crypto.randomUUID();
}

export function createEmptyDocument(now = new Date().toISOString()) {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    revision: 0,
    updatedAt: now,
    collections: {
      tasks: [],
      habits: [],
      habitEntries: [],
      goals: [],
      plans: [],
      notes: [],
      projects: [],
      milestones: [],
      alarms: [],
      drafts: [],
      trash: [],
      settings: [{ ...DEFAULT_SETTINGS, createdAt: now, updatedAt: now }],
      meta: [{ id: 'meta', appVersion: APP_VERSION, createdAt: now, updatedAt: now }],
    },
  };
}

const isStr = (v) => typeof v === 'string';
const isStrOrNull = (v) => v === null || typeof v === 'string';
const isStrArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isIntOrNull = (v) => v === null || (Number.isInteger(v) && v >= 0);

function assert(cond, collection, id, message) {
  if (!cond) throw validationError(`数据校验失败（${collection}/${id ?? '?'}）：${message}`, { collection, id, message });
}

/** 集合级字段校验（除通用 id/时间戳外的类型约束）。 */
export const validators = {
  tasks(r) {
    const problems = [];
    if (!isStr(r.title)) problems.push('title 必须是字符串');
    if (!isStr(r.notes)) problems.push('notes 必须是字符串');
    if (!TASK_STATUSES.includes(r.status)) problems.push(`status 必须是 ${TASK_STATUSES.join('/')}`);
    if (!TASK_PRIORITIES.includes(r.priority)) problems.push(`priority 必须是 ${TASK_PRIORITIES.join('/')}`);
    if (!(r.dueDate === null || isValidDateKey(r.dueDate))) problems.push('dueDate 必须是 YYYY-MM-DD 或 null');
    if (!isStrArray(r.tags)) problems.push('tags 必须是字符串数组');
    if (!Array.isArray(r.subtasks) || !r.subtasks.every((s) => s && isStr(s.id) && isStr(s.title) && typeof s.done === 'boolean')) {
      problems.push('subtasks 结构非法');
    }
    return problems;
  },
  habits(r) {
    const problems = [];
    if (!isStr(r.name)) problems.push('name 必须是字符串');
    if (!isStr(r.description)) problems.push('description 必须是字符串');
    if (!isStrArray(r.days)) problems.push('days 必须是字符串数组');
    if (typeof r.active !== 'boolean') problems.push('active 必须是布尔值');
    return problems;
  },
  habitEntries(r) {
    const problems = [];
    if (!isStr(r.habitId)) problems.push('habitId 必须是字符串');
    if (!isValidDateKey(r.date)) problems.push('date 必须是 YYYY-MM-DD');
    if (!['done', 'skipped'].includes(r.status)) problems.push('status 必须是 done/skipped');
    if (!isStr(r.note)) problems.push('note 必须是字符串');
    return problems;
  },
  goals(r) {
    const problems = [];
    if (!isStr(r.title)) problems.push('title 必须是字符串');
    if (!['active', 'paused', 'done'].includes(r.status)) problems.push('status 必须是 active/paused/done');
    if (!GOAL_HORIZONS.includes(r.horizon)) problems.push('horizon 必须是 short/long');
    if (!(r.targetDate === null || isValidDateKey(r.targetDate))) problems.push('targetDate 非法');
    return problems;
  },
  plans(r) {
    const problems = [];
    if (!isStr(r.title)) problems.push('title 必须是字符串');
    if (!['day', 'week', 'month'].includes(r.period)) problems.push('period 必须是 day/week/month');
    if (!(r.date === null || isValidDateKey(r.date))) problems.push('date 必须是 YYYY-MM-DD 或 null');
    if (typeof r.done !== 'boolean') problems.push('done 必须是布尔值');
    if (!isStrOrNull(r.completedAt)) problems.push('completedAt 必须是字符串或 null');
    if (!Array.isArray(r.timeBlocks)) problems.push('timeBlocks 必须是数组');
    else {
      for (const b of r.timeBlocks) {
        if (!b || !isStr(b.id) || !isStr(b.title) || !isStrOrNull(b.taskId ?? null) || !(b.start === null || isValidTimeKey(b.start)) || !(b.end === null || isValidTimeKey(b.end))) {
          problems.push('timeBlocks 元素结构非法');
          break;
        }
      }
    }
    return problems;
  },
  notes(r) {
    const problems = [];
    if (!isStr(r.title)) problems.push('title 必须是字符串');
    if (!isStr(r.content)) problems.push('content 必须是字符串');
    if (!['note', 'journal', 'quick'].includes(r.type)) problems.push('type 必须是 note/journal/quick');
    if (!(r.date === null || isValidDateKey(r.date))) problems.push('date 必须是 YYYY-MM-DD 或 null');
    if (!isStrArray(r.tags)) problems.push('tags 必须是字符串数组');
    if (!(r.projectId === null || isStr(r.projectId))) problems.push('projectId 必须是字符串或 null');
    return problems;
  },
  drafts(r) {
    const problems = [];
    if (r.kind !== 'note') problems.push('kind 必须是 note');
    if (!(r.noteId === null || isStr(r.noteId))) problems.push('noteId 必须是字符串或 null');
    if (!isStr(r.title)) problems.push('title 必须是字符串');
    if (!isStr(r.content)) problems.push('content 必须是字符串');
    if (!['note', 'journal', 'quick'].includes(r.type)) problems.push('type 非法');
    if (!(r.date === null || isValidDateKey(r.date))) problems.push('date 非法');
    if (!isStrArray(r.tags)) problems.push('tags 必须是字符串数组');
    if (!(r.projectId === null || isStr(r.projectId))) problems.push('projectId 非法');
    if (!isStr(r.savedAt)) problems.push('savedAt 必须是字符串');
    return problems;
  },
  projects(r) {
    const problems = [];
    if (!isStr(r.name)) problems.push('name 必须是字符串');
    if (!['active', 'paused', 'done', 'archived'].includes(r.status)) problems.push('status 必须是 active/paused/done/archived');
    if (!(r.dueDate === null || isValidDateKey(r.dueDate))) problems.push('dueDate 非法');
    if (!isStrArray(r.filePaths)) problems.push('filePaths 必须是字符串数组');
    return problems;
  },
  milestones(r) {
    const problems = [];
    if (!isStr(r.projectId)) problems.push('projectId 必须是字符串');
    if (!isStr(r.title)) problems.push('title 必须是字符串');
    if (typeof r.done !== 'boolean') problems.push('done 必须是布尔值');
    if (!(r.dueDate === null || isValidDateKey(r.dueDate))) problems.push('dueDate 非法');
    return problems;
  },
  alarms(r) {
    const problems = [];
    if (!isStr(r.label)) problems.push('label 必须是字符串');
    if (!isValidTimeKey(r.time)) problems.push('time 必须是 HH:MM');
    if (!Array.isArray(r.days) || !r.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) problems.push('days 必须是 0-6 的整数数组');
    if (typeof r.enabled !== 'boolean') problems.push('enabled 必须是布尔值');
    return problems;
  },
  trash(r) {
    const problems = [];
    if (!isStr(r.collection)) problems.push('collection 必须是字符串');
    if (!isStr(r.originalId)) problems.push('originalId 必须是字符串');
    if (!r.record || typeof r.record !== 'object') problems.push('record 必须是对象');
    if (!isStr(r.deletedAt)) problems.push('deletedAt 必须是字符串');
    return problems;
  },
  settings(r) {
    const problems = [];
    if (!['cyberpunk', 'book', 'fashion', 'high-contrast', 'default'].includes(r.theme)) problems.push('theme 必须是 cyberpunk、book、fashion、high-contrast 或 default');
    if (typeof r.unicode !== 'boolean') problems.push('unicode 必须是布尔值');
    if (typeof r.color !== 'boolean') problems.push('color 必须是布尔值');
    if (!r.extensions || !isStrArray(r.extensions.enabled)) problems.push('extensions.enabled 必须是字符串数组');
    if (!r.files || !Number.isInteger(r.files.maxOpenBytes) || r.files.maxOpenBytes <= 0) problems.push('files.maxOpenBytes 非法');
    return problems;
  },
  meta(r) {
    return [];
  },
};

/** 对单条记录做规范化（补全缺失字段、去掉未定义类型问题由后续校验报告）。 */
export function normalizeRecord(collection, input, now = new Date().toISOString()) {
  const rec = { ...input };
  if (!rec.id) rec.id = newId();
  if (!rec.createdAt) rec.createdAt = now;
  if (!rec.updatedAt) rec.updatedAt = now;
  return { id: rec.id, ...normalizeFields(collection, rec) };
}

function normalizeFields(collection, rec) {
  const base = { id: rec.id, createdAt: rec.createdAt, updatedAt: rec.updatedAt };
  const str = (v) => (typeof v === 'string' ? v : '');
  const nullableStr = (v) => (typeof v === 'string' && v !== '' ? v : null);
  const dateOrNull = (v) => (isValidDateKey(v) ? v : null);
  const arr = (v) => (Array.isArray(v) ? v : []);
  switch (collection) {
    case 'tasks':
      return {
        ...base,
        title: str(rec.title),
        notes: str(rec.notes),
        status: TASK_STATUSES.includes(rec.status) ? rec.status : 'open',
        priority: TASK_PRIORITIES.includes(rec.priority) ? rec.priority : 'medium',
        dueDate: dateOrNull(rec.dueDate),
        scheduledDate: dateOrNull(rec.scheduledDate),
        projectId: nullableStr(rec.projectId),
        goalId: nullableStr(rec.goalId),
        tags: arr(rec.tags).filter((t) => typeof t === 'string'),
        subtasks: arr(rec.subtasks)
          .filter((s) => s && typeof s === 'object')
          .map((s) => ({ id: s.id || newId(), title: str(s.title), done: s.done === true })),
        estimateMinutes: isIntOrNull(rec.estimateMinutes) ? rec.estimateMinutes : null,
        reminderAt: nullableStr(rec.reminderAt),
        completedAt: nullableStr(rec.completedAt),
        deletedAt: nullableStr(rec.deletedAt),
        order: Number.isFinite(rec.order) ? rec.order : 0,
      };
    case 'habits':
      return {
        ...base,
        name: str(rec.name),
        description: str(rec.description),
        days: arr(rec.days).filter((d) => typeof d === 'string'),
        active: rec.active !== false,
        order: Number.isFinite(rec.order) ? rec.order : 0,
        deletedAt: nullableStr(rec.deletedAt),
      };
    case 'habitEntries':
      return {
        ...base,
        habitId: str(rec.habitId),
        date: rec.date,
        status: rec.status,
        note: str(rec.note),
      };
    case 'goals':
      return {
        ...base,
        title: str(rec.title),
        description: str(rec.description),
        status: ['active', 'paused', 'done'].includes(rec.status) ? rec.status : 'active',
        horizon: GOAL_HORIZONS.includes(rec.horizon) ? rec.horizon : 'short',
        targetDate: dateOrNull(rec.targetDate),
        progress: Number.isFinite(rec.progress) ? Math.min(100, Math.max(0, rec.progress)) : 0,
        deletedAt: nullableStr(rec.deletedAt),
      };
    case 'plans':
      return {
        ...base,
        title: str(rec.title),
        period: ['day', 'week', 'month'].includes(rec.period) ? rec.period : 'day',
        date: dateOrNull(rec.date),
        weekStart: dateOrNull(rec.weekStart),
        month: typeof rec.month === 'string' ? rec.month : null,
        timeBlocks: arr(rec.timeBlocks)
          .filter((b) => b && typeof b === 'object')
          .map((b) => ({
            id: b.id || newId(),
            start: typeof b.start === 'string' && isValidTimeKey(b.start) ? b.start : null,
            end: typeof b.end === 'string' && isValidTimeKey(b.end) ? b.end : null,
            title: str(b.title),
            note: str(b.note),
            done: b.done === true,
            taskId: nullableStr(b.taskId),
          })),
        focus: arr(rec.focus).filter((f) => typeof f === 'string'),
        notes: str(rec.notes),
        done: rec.done === true,
        completedAt: nullableStr(rec.completedAt),
        deletedAt: nullableStr(rec.deletedAt),
      };
    case 'notes':
      return {
        ...base,
        title: str(rec.title),
        content: str(rec.content),
        type: ['note', 'journal', 'quick'].includes(rec.type) ? rec.type : 'note',
        date: dateOrNull(rec.date),
        tags: arr(rec.tags).filter((t) => typeof t === 'string'),
        pinned: rec.pinned === true,
        projectId: nullableStr(rec.projectId),
        deletedAt: nullableStr(rec.deletedAt),
      };
    case 'drafts':
      return {
        ...base,
        kind: 'note',
        noteId: nullableStr(rec.noteId),
        title: str(rec.title),
        content: str(rec.content),
        type: ['note', 'journal', 'quick'].includes(rec.type) ? rec.type : 'note',
        date: dateOrNull(rec.date),
        tags: arr(rec.tags).filter((t) => typeof t === 'string'),
        projectId: nullableStr(rec.projectId),
        pinned: rec.pinned === true,
        savedAt: typeof rec.savedAt === 'string' && rec.savedAt ? rec.savedAt : base.updatedAt,
      };
    case 'projects':
      return {
        ...base,
        name: str(rec.name),
        description: str(rec.description),
        status: ['active', 'paused', 'done', 'archived'].includes(rec.status) ? rec.status : 'active',
        color: typeof rec.color === 'string' ? rec.color : '',
        dueDate: dateOrNull(rec.dueDate),
        filePaths: arr(rec.filePaths).filter((t) => typeof t === 'string'),
        deletedAt: nullableStr(rec.deletedAt),
      };
    case 'milestones':
      return {
        ...base,
        projectId: str(rec.projectId),
        title: str(rec.title),
        dueDate: dateOrNull(rec.dueDate),
        done: rec.done === true,
        deletedAt: nullableStr(rec.deletedAt),
      };
    case 'alarms':
      return {
        ...base,
        label: str(rec.label),
        time: rec.time,
        days: arr(rec.days).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
        enabled: rec.enabled !== false,
        sound: rec.sound === true,
        lastFiredKey: typeof rec.lastFiredKey === 'string' ? rec.lastFiredKey : '',
        deletedAt: nullableStr(rec.deletedAt),
      };
    case 'trash':
      return { ...base, ...rec };
    case 'settings':
      return {
        ...DEFAULT_SETTINGS,
        // 旧版本保存过 web 配置；Web 端已整体移除，读取旧记录时丢弃该字段。
        ...Object.fromEntries(Object.entries(rec || {}).filter(([k]) => k !== 'web')),
        id: 'settings',
        extensions: { ...DEFAULT_SETTINGS.extensions, ...(rec.extensions || {}) },
        files: { ...DEFAULT_SETTINGS.files, ...(rec.files || {}) },
        alarms: { ...DEFAULT_SETTINGS.alarms, ...(rec.alarms || {}) },
      };
    case 'meta':
      return { ...base, ...rec, id: 'meta', appVersion: APP_VERSION };
    default:
      return { ...rec };
  }
}

export function validateRecord(collection, record) {
  if (!COLLECTIONS.includes(collection)) throw validationError(`未知集合：${collection}`, { collection });
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw validationError(`数据校验失败（${collection}）：记录必须是对象`, { collection });
  }
  assert(isStr(record.id) && record.id.length > 0, collection, record.id, 'id 必须是非空字符串');
  assert(isStr(record.createdAt) && record.createdAt.length > 0, collection, record.id, 'createdAt 必须是非空字符串');
  assert(isStr(record.updatedAt) && record.updatedAt.length > 0, collection, record.id, 'updatedAt 必须是非空字符串');
  const problems = validators[collection] ? validators[collection](record) : [];
  if (problems.length) {
    throw validationError(`数据校验失败（${collection}/${record.id}）：${problems.join('；')}`, { collection, id: record.id, problems });
  }
  return true;
}

export function validateDocument(doc, { forWrite = false } = {}) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw validationError('文档必须是对象');
  if (!Number.isInteger(doc.schemaVersion) || doc.schemaVersion < 1) throw validationError('schemaVersion 非法');
  if (!doc.collections || typeof doc.collections !== 'object' || Array.isArray(doc.collections)) {
    throw validationError('collections 缺失或非法');
  }
  for (const c of COLLECTIONS) {
    const list = doc.collections[c];
    if (list === undefined && !forWrite) continue;
    if (!Array.isArray(list)) throw validationError(`集合 ${c} 缺失或不是数组`, { collection: c });
    const seen = new Set();
    for (const rec of list) {
      validateRecord(c, rec);
      if (seen.has(rec.id)) throw validationError(`集合 ${c} 存在重复 id：${rec.id}`, { collection: c, id: rec.id });
      seen.add(rec.id);
    }
    if (SINGLETON_COLLECTIONS.includes(c) && list.length > 1) {
      throw validationError(`单例集合 ${c} 只能有一条记录`, { collection: c });
    }
  }
  return true;
}
