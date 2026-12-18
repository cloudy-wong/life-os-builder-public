// 项目服务：项目元数据/状态、里程碑、任务/笔记关联、文件入口与进度汇总。
import { validationError, notFound } from '../core/storage/errors.mjs';
import { isValidDateKey } from '../core/storage/datetime.mjs';
import { softDelete, restoreFromTrash } from '../core/storage/trash.mjs';
import { createTask, updateTask, toggleDone } from './tasks.mjs';
import { updateNote } from './notes.mjs';

export const PROJECT_STATUSES = Object.freeze(['active', 'paused', 'done', 'archived']);
export const PROJECT_STATUS_LABELS = Object.freeze({ active: '进行中', paused: '已暂停', done: '已完成', archived: '已归档' });
export const PROJECT_STATUS_MARKS = Object.freeze({ active: '●', paused: '‖', done: '✓', archived: '▣' });
export const PROJECT_NAME_MAX = 120;
export const PROJECT_DESC_MAX = 20000;
export const PROJECT_FILE_MAX = 50;
export const PROJECT_FILE_PATH_MAX = 500;
const STATUS_RANK = Object.freeze({ active: 0, paused: 1, done: 2, archived: 3 });

function has(o, k) { return o && Object.prototype.hasOwnProperty.call(o, k); }

function cleanName(v) {
  if (typeof v !== 'string' || !v.trim()) throw validationError('项目名称不能为空');
  const name = v.trim();
  if (name.length > PROJECT_NAME_MAX) throw validationError(`项目名称过长（最多 ${PROJECT_NAME_MAX} 字）`);
  return name;
}

function cleanDescription(v) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw validationError('项目描述必须是文本');
  if (v.length > PROJECT_DESC_MAX) throw validationError(`项目描述过长（最多 ${PROJECT_DESC_MAX} 字）`);
  return v.replace(/\r\n?/g, '\n');
}

function cleanDate(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !isValidDateKey(v.trim())) throw validationError('日期格式应为 YYYY-MM-DD');
  return v.trim();
}

function cleanStatus(v) {
  if (!PROJECT_STATUSES.includes(v)) throw validationError('项目状态非法（应为 active/paused/done/archived）');
  return v;
}

function cleanColor(v) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw validationError('颜色必须是文本');
  return v.trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 24);
}

/** 文件入口只登记路径文本，不读取、不执行、不写入任何文件。 */
export function cleanFilePath(v) {
  if (typeof v !== 'string') throw validationError('文件入口必须是路径文本');
  const p = v.trim();
  if (!p) throw validationError('文件入口路径不能为空');
  if (p.length > PROJECT_FILE_PATH_MAX) throw validationError(`文件入口路径过长（最多 ${PROJECT_FILE_PATH_MAX} 字符）`);
  if (/[\u0000-\u001f\u007f]/.test(p)) throw validationError('文件入口路径包含控制字符');
  return p;
}

export function normalizeFilePaths(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw validationError('文件入口必须是路径列表');
  const out = [];
  const seen = new Set();
  for (const raw of input) {
    const p = cleanFilePath(raw);
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
    if (out.length > PROJECT_FILE_MAX) throw validationError(`文件入口最多 ${PROJECT_FILE_MAX} 个`);
  }
  return out;
}

export function createProject(store, input = {}) {
  const fields = {
    name: cleanName(input.name),
    description: cleanDescription(input.description),
    status: input.status === undefined ? 'active' : cleanStatus(input.status),
    color: cleanColor(input.color),
    dueDate: cleanDate(input.dueDate),
    filePaths: normalizeFilePaths(input.filePaths),
  };
  return store.transaction((tx) => tx.put('projects', fields)).result;
}

export function getProject(store, id) {
  const p = store.find('projects', id);
  if (!p || p.deletedAt) throw notFound('项目', id);
  return p;
}

export function updateProject(store, id, patch = {}) {
  const existing = getProject(store, id);
  const fields = {
    name: has(patch, 'name') ? cleanName(patch.name) : existing.name,
    description: has(patch, 'description') ? cleanDescription(patch.description) : existing.description,
    status: has(patch, 'status') ? cleanStatus(patch.status) : existing.status,
    color: has(patch, 'color') ? cleanColor(patch.color) : existing.color,
    dueDate: has(patch, 'dueDate') ? cleanDate(patch.dueDate) : existing.dueDate,
    filePaths: has(patch, 'filePaths') ? normalizeFilePaths(patch.filePaths) : existing.filePaths,
  };
  return store.transaction((tx) => tx.put('projects', { ...existing, ...fields, id })).result;
}

/** 删除项目仅把项目本身移入回收站；关联任务/笔记/里程碑/文件入口保留，不级联删除。 */
export function deleteProject(store, id) {
  const p = getProject(store, id);
  return softDelete(store, 'projects', id, { label: `项目：${p.name}` });
}

export function restoreProject(store, trashId) {
  return restoreFromTrash(store, trashId);
}

export function listProjects(store, { status = 'all', query = '' } = {}) {
  if (status !== 'all' && !PROJECT_STATUSES.includes(status)) throw validationError('项目状态筛选非法');
  const q = String(query || '').trim().toLowerCase();
  const out = store.list('projects').filter((p) => {
    if (p.deletedAt) return false;
    if (status !== 'all' && p.status !== status) return false;
    if (q && !`${p.name}\n${p.description}`.toLowerCase().includes(q)) return false;
    return true;
  });
  out.sort((a, b) => {
    const r = (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
    if (r !== 0) return r;
    const da = a.dueDate || '9999-99-99';
    const db = b.dueDate || '9999-99-99';
    if (da !== db) return da.localeCompare(db);
    return String(a.name).localeCompare(String(b.name), 'zh-CN');
  });
  return out.map((p) => ({ ...p }));
}

// ---------- 里程碑 ----------
function cleanMilestoneTitle(v) {
  if (typeof v !== 'string' || !v.trim()) throw validationError('里程碑标题不能为空');
  const t = v.trim();
  if (t.length > 200) throw validationError('里程碑标题过长（最多 200 字）');
  return t;
}

function requireMilestone(store, id) {
  const m = store.find('milestones', id);
  if (!m || m.deletedAt) throw notFound('里程碑', id);
  return m;
}

export function addMilestone(store, projectId, input = {}) {
  const project = getProject(store, projectId);
  const fields = { projectId: project.id, title: cleanMilestoneTitle(input.title), dueDate: cleanDate(input.dueDate), done: input.done === true };
  return store.transaction((tx) => tx.put('milestones', fields)).result;
}

export function getMilestone(store, id) { return requireMilestone(store, id); }

export function updateMilestone(store, id, patch = {}) {
  const existing = requireMilestone(store, id);
  const fields = {
    projectId: existing.projectId,
    title: has(patch, 'title') ? cleanMilestoneTitle(patch.title) : existing.title,
    dueDate: has(patch, 'dueDate') ? cleanDate(patch.dueDate) : existing.dueDate,
    done: has(patch, 'done') ? patch.done === true : existing.done,
  };
  return store.transaction((tx) => tx.put('milestones', { ...existing, ...fields, id })).result;
}

export function toggleMilestone(store, id) {
  const m = requireMilestone(store, id);
  return updateMilestone(store, id, { done: !m.done });
}

export function deleteMilestone(store, id) {
  const m = requireMilestone(store, id);
  return softDelete(store, 'milestones', id, { label: `里程碑：${m.title}` });
}

export function listMilestones(store, projectId, { includeDeleted = false } = {}) {
  const out = store.list('milestones').filter((m) => m.projectId === projectId && (includeDeleted || !m.deletedAt));
  out.sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    const da = a.dueDate || '9999-99-99';
    const db = b.dueDate || '9999-99-99';
    if (da !== db) return da.localeCompare(db);
    return String(a.createdAt).localeCompare(String(b.createdAt));
  });
  return out.map((m) => ({ ...m }));
}

// ---------- 关联 ----------
function cleanLinkProjectId(store, projectId) {
  if (projectId === undefined || projectId === null || projectId === '') return null;
  if (typeof projectId !== 'string') throw validationError('项目编号必须是文本');
  const p = store.find('projects', projectId);
  if (!p || p.deletedAt) throw notFound('项目', projectId);
  return p.id;
}

/** 关联任务到项目（projectId=null 解除关联）。任务不存在/已删除时报错。 */
export function linkTaskToProject(store, taskId, projectId) {
  const task = store.find('tasks', taskId);
  if (!task || task.deletedAt) throw notFound('任务', taskId);
  const pid = cleanLinkProjectId(store, projectId);
  return updateTask(store, taskId, { projectId: pid });
}

export function unlinkTaskFromProject(store, taskId) { return linkTaskToProject(store, taskId, null); }

export function linkNoteToProject(store, noteId, projectId) {
  const note = store.find('notes', noteId);
  if (!note || note.deletedAt) throw notFound('笔记', noteId);
  const pid = cleanLinkProjectId(store, projectId);
  return updateNote(store, noteId, { projectId: pid });
}

export function unlinkNoteFromProject(store, noteId) { return linkNoteToProject(store, noteId, null); }

export function addProjectFileLink(store, projectId, filePath) {
  const project = getProject(store, projectId);
  const p = cleanFilePath(filePath);
  if ((project.filePaths || []).includes(p)) return project;
  if ((project.filePaths || []).length >= PROJECT_FILE_MAX) throw validationError(`文件入口最多 ${PROJECT_FILE_MAX} 个`);
  return updateProject(store, projectId, { filePaths: [...(project.filePaths || []), p] });
}

export function removeProjectFileLink(store, projectId, filePath) {
  const project = getProject(store, projectId);
  const list = project.filePaths || [];
  if (!list.includes(filePath)) throw notFound('文件入口', String(filePath));
  return updateProject(store, projectId, { filePaths: list.filter((x) => x !== filePath) });
}

// ---------- 进度与汇总 ----------
/** 进度 = 已完成(未取消任务 + 里程碑) / 全部(未取消任务 + 里程碑)，0 项时为 0。 */
export function projectProgress(store, projectId) {
  getProject(store, projectId);
  const tasks = store.list('tasks').filter((t) => !t.deletedAt && t.projectId === projectId);
  const milestones = store.list('milestones').filter((m) => !m.deletedAt && m.projectId === projectId);
  const activeTasks = tasks.filter((t) => t.status !== 'cancelled');
  const tasksDone = activeTasks.filter((t) => t.status === 'done').length;
  const milestonesDone = milestones.filter((m) => m.done).length;
  const totalItems = activeTasks.length + milestones.length;
  const doneItems = tasksDone + milestonesDone;
  const percent = totalItems > 0 ? Math.round((doneItems / totalItems) * 100) : 0;
  return {
    percent,
    doneItems,
    totalItems,
    tasks: { total: tasks.length, active: activeTasks.length, done: tasksDone, open: activeTasks.length - tasksDone, cancelled: tasks.length - activeTasks.length },
    milestones: { total: milestones.length, done: milestonesDone, open: milestones.length - milestonesDone },
  };
}

export function projectTasks(store, projectId) {
  const out = store.list('tasks').filter((t) => !t.deletedAt && t.projectId === projectId);
  out.sort((a, b) => {
    const ad = a.status === 'done' ? 1 : 0;
    const bd = b.status === 'done' ? 1 : 0;
    if (ad !== bd) return ad - bd;
    return String(a.createdAt).localeCompare(String(b.createdAt));
  });
  return out.map((t) => ({ ...t }));
}

export function projectNotes(store, projectId) {
  return store.list('notes').filter((n) => !n.deletedAt && n.projectId === projectId)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).map((n) => ({ ...n }));
}

export function projectOverview(store, projectId) {
  const project = getProject(store, projectId);
  return {
    project: { ...project, filePaths: [...(project.filePaths || [])] },
    progress: projectProgress(store, projectId),
    tasks: projectTasks(store, projectId),
    milestones: listMilestones(store, projectId),
    notes: projectNotes(store, projectId),
    filePaths: [...(project.filePaths || [])],
  };
}

/** 项目卡片摘要（列表视图用）。 */
export function projectSummaries(store, options = {}) {
  return listProjects(store, options).map((p) => ({
    ...p,
    progress: projectProgress(store, p.id),
    taskCount: projectProgress(store, p.id).tasks.total,
    milestoneCount: projectProgress(store, p.id).milestones.total,
    noteCount: projectNotes(store, p.id).length,
  }));
}

export function projectCounts(store) {
  const counts = { all: 0, active: 0, paused: 0, done: 0, archived: 0 };
  for (const p of store.list('projects')) {
    if (p.deletedAt) continue;
    counts.all += 1;
    if (counts[p.status] !== undefined) counts[p.status] += 1;
  }
  return counts;
}

/** 记录阅读位置等用途的跳转辅助。 */
export function taskProjectId(store, taskId) {
  const t = store.find('tasks', taskId);
  if (!t || t.deletedAt) throw notFound('任务', taskId);
  return t.projectId || null;
}

export { createTask, toggleDone };
