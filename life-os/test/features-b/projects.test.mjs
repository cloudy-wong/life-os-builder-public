// features-b：项目与里程碑领域服务测试（CRUD、关联、进度一致性、删除仅软删项目、持久化）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from '../core/helpers.mjs';
import { Store } from '../../core/storage/store.mjs';
import { createTask, toggleDone } from '../../services/tasks.mjs';
import { createNote } from '../../services/notes.mjs';
import {
  createProject, getProject, updateProject, deleteProject, restoreProject, listProjects, projectCounts,
  addMilestone, getMilestone, updateMilestone, toggleMilestone, deleteMilestone, listMilestones,
  linkTaskToProject, unlinkTaskFromProject, linkNoteToProject, unlinkNoteFromProject,
  addProjectFileLink, removeProjectFileLink, projectProgress, projectTasks, projectNotes, projectOverview,
  projectSummaries, cleanFilePath, normalizeFilePaths, taskProjectId,
  PROJECT_STATUSES, PROJECT_STATUS_LABELS,
} from '../../services/projects.mjs';
import { openWithClock } from '../features-a/_helpers.mjs';

function open(t) {
  const home = tmpHome(t);
  const { store, clock } = openWithClock(home, '2026-03-02');
  t.after(() => { try { store.close(); } catch { /* ignore */ } });
  return { home, store, clock };
}

test('createProject：默认值、名称必填、状态/日期/颜色/文件入口校验与规范化', (t) => {
  const { store } = open(t);
  const p = createProject(store, { name: '  网站改版  ', description: '目标：提升体验', filePaths: [' docs/设计.md ', 'docs/设计.md', 'README.md'] });
  assert.equal(p.name, '网站改版');
  assert.equal(p.description, '目标：提升体验');
  assert.equal(p.status, 'active');
  assert.equal(p.dueDate, null);
  assert.equal(p.color, '');
  assert.deepEqual(p.filePaths, ['docs/设计.md', 'README.md']);
  assert.equal(p.deletedAt, null);

  const p2 = createProject(store, { name: '带颜色', status: 'paused', dueDate: '2026-12-31', color: ' #4a90d9 ' });
  assert.equal(p2.status, 'paused');
  assert.equal(p2.dueDate, '2026-12-31');
  assert.equal(p2.color, '#4a90d9');
  assert.deepEqual(p2.filePaths, []);

  assert.throws(() => createProject(store, { name: '   ' }), /名称/);
  assert.throws(() => createProject(store, {}), /名称/);
  assert.throws(() => createProject(store, { name: 'x', status: 'bogus' }), /状态/);
  assert.throws(() => createProject(store, { name: 'x', dueDate: '2026-13-45' }), /日期/);
  assert.throws(() => createProject(store, { name: 'x', filePaths: ['a\u0007b'] }), /控制字符/);
  assert.throws(() => createProject(store, { name: 'x', filePaths: 'not-array' }), /路径列表/);
  assert.throws(() => createProject(store, { name: 'x', filePaths: Array.from({ length: 51 }, (_, i) => `f${i}.md`) }), /最多 50/);
  assert.deepEqual(PROJECT_STATUSES, ['active', 'paused', 'done', 'archived']);
  assert.equal(PROJECT_STATUS_LABELS.archived, '已归档');
});

test('文件入口仅登记路径文本：空白/控制字符/过长被拒，不读写真实文件', (t) => {
  const { store } = open(t);
  assert.equal(cleanFilePath('  notes/todo.md '), 'notes/todo.md');
  assert.equal(cleanFilePath('C:\\data\\不存在的文件.txt'), 'C:\\data\\不存在的文件.txt');
  assert.throws(() => cleanFilePath('   '), /不能为空/);
  assert.throws(() => cleanFilePath(42), /路径文本/);
  assert.throws(() => cleanFilePath('a\nb'), /控制字符/);
  assert.throws(() => cleanFilePath('x'.repeat(501)), /过长/);
  assert.deepEqual(normalizeFilePaths(['a', 'a', 'b']), ['a', 'b']);
  assert.deepEqual(normalizeFilePaths(null), []);
  assert.throws(() => normalizeFilePaths([1]), /路径文本/);
  assert.throws(() => normalizeFilePaths('a'), /路径列表/);
});

test('updateProject 局部更新、删除仅软删项目、恢复保留关联数据', (t) => {
  const { store } = open(t);
  const p = createProject(store, { name: '项目A', description: '描述', filePaths: ['a.md'] });
  const task = createTask(store, { title: '关联任务', projectId: p.id });
  const note = createNote(store, { title: '关联笔记', content: '正文', projectId: p.id });
  const ms = addMilestone(store, p.id, { title: '里程碑一', dueDate: '2026-06-01' });
  const u = updateProject(store, p.id, { status: 'done', color: '#ff0000' });
  assert.equal(u.status, 'done');
  assert.equal(u.color, '#ff0000');
  assert.equal(u.name, '项目A');
  assert.equal(u.description, '描述');
  assert.deepEqual(u.filePaths, ['a.md']);
  assert.throws(() => updateProject(store, p.id, { name: '' }), /名称/);
  assert.throws(() => updateProject(store, 'missing', { name: 'x' }), /不存在/);

  const tr = deleteProject(store, p.id);
  assert.equal(tr.collection, 'projects');
  assert.throws(() => getProject(store, p.id), /不存在/);
  assert.equal(listProjects(store).length, 0);
  // 关联数据保留
  assert.equal(store.find('tasks', task.id).projectId, p.id);
  assert.equal(store.find('notes', note.id).projectId, p.id);
  assert.equal(store.find('milestones', ms.id).projectId, p.id);
  // 删除项目后不能再关联新任务
  assert.throws(() => linkTaskToProject(store, createTask(store, { title: '新任务' }).id, p.id), /不存在/);
  // 恢复项目
  const restored = restoreProject(store, tr.id);
  assert.equal(restored.id, p.id);
  assert.equal(getProject(store, p.id).name, '项目A');
  const ov = projectOverview(store, p.id);
  assert.equal(ov.tasks.length, 1);
  assert.equal(ov.notes.length, 1);
  assert.equal(ov.milestones.length, 1);
  assert.deepEqual(ov.filePaths, ['a.md']);
});

test('listProjects：状态筛选、关键词搜索、按状态/截止/名称排序；projectCounts', (t) => {
  const { store } = open(t);
  const a = createProject(store, { name: '甲项目', description: '网站', status: 'active' });
  const b = createProject(store, { name: '乙项目', description: '移动端', status: 'paused', dueDate: '2026-05-01' });
  const c = createProject(store, { name: '丙项目', description: '网站改版', status: 'done' });
  const d = createProject(store, { name: '丁项目', description: '归档', status: 'archived' });
  assert.deepEqual(listProjects(store).map((p) => p.id), [a.id, b.id, c.id, d.id]);
  assert.deepEqual(listProjects(store, { status: 'active' }).map((p) => p.id), [a.id]);
  assert.deepEqual(listProjects(store, { status: 'paused' }).map((p) => p.id), [b.id]);
  assert.deepEqual(listProjects(store, { query: '网站' }).map((p) => p.id), [a.id, c.id]);
  assert.deepEqual(listProjects(store, { query: '移动' }).map((p) => p.id), [b.id]);
  assert.deepEqual(listProjects(store, { query: '网站', status: 'done' }).map((p) => p.id), [c.id]);
  assert.throws(() => listProjects(store, { status: 'nope' }), /状态/);
  // 同名状态按截止日期升序（无截止排后）
  const e = createProject(store, { name: '早截止', status: 'active', dueDate: '2026-01-01' });
  assert.deepEqual(listProjects(store, { status: 'active' }).map((p) => p.id), [e.id, a.id]);
  assert.deepEqual(projectCounts(store), { all: 5, active: 2, paused: 1, done: 1, archived: 1 });
  // 副本
  const list = listProjects(store);
  list[0].name = '篡改';
  assert.notEqual(getProject(store, list[0].id).name, '篡改');
});

test('里程碑：添加/更新/切换完成/删除，未完成在前并按截止排序，项目必须存在', (t) => {
  const { store } = open(t);
  const p = createProject(store, { name: '带里程碑' });
  assert.throws(() => addMilestone(store, 'missing', { title: 'x' }), /不存在/);
  assert.throws(() => addMilestone(store, p.id, { title: '  ' }), /标题/);
  assert.throws(() => addMilestone(store, p.id, { title: 'x', dueDate: 'bad' }), /日期/);
  const m1 = addMilestone(store, p.id, { title: '设计稿', dueDate: '2026-06-01' });
  const m2 = addMilestone(store, p.id, { title: '开发', dueDate: '2026-04-01' });
  const m3 = addMilestone(store, p.id, { title: '上线' });
  assert.equal(m1.done, false);
  assert.equal(m1.projectId, p.id);
  assert.deepEqual(listMilestones(store, p.id).map((m) => m.id), [m2.id, m1.id, m3.id]);
  const toggled = toggleMilestone(store, m1.id);
  assert.equal(toggled.done, true);
  // 完成的排到未完成之后
  assert.deepEqual(listMilestones(store, p.id).map((m) => m.id), [m2.id, m3.id, m1.id]);
  const upd = updateMilestone(store, m2.id, { title: '开发完成', done: true });
  assert.equal(upd.title, '开发完成');
  assert.equal(upd.done, true);
  assert.equal(upd.dueDate, '2026-04-01');
  assert.throws(() => updateMilestone(store, 'missing', { title: 'x' }), /不存在/);
  const tr = deleteMilestone(store, m3.id);
  assert.equal(tr.collection, 'milestones');
  assert.throws(() => getMilestone(store, m3.id), /不存在/);
  assert.deepEqual(listMilestones(store, p.id).map((m) => m.id), [m2.id, m1.id]);
  // 软删除会移入回收站，原集合只剩 2 条
  assert.equal(listMilestones(store, p.id, { includeDeleted: true }).length, 2);
  assert.equal(store.list('trash').filter((t) => t.collection === 'milestones').length, 1);
});

test('关联：任务/笔记挂到项目与解除；无效关联被拒绝；文件入口增删去重', (t) => {
  const { store } = open(t);
  const p = createProject(store, { name: '关联项目' });
  const t1 = createTask(store, { title: '任务一' });
  assert.equal(t1.projectId, null);
  const linked = linkTaskToProject(store, t1.id, p.id);
  assert.equal(linked.projectId, p.id);
  assert.equal(taskProjectId(store, t1.id), p.id);
  const unlinked = unlinkTaskFromProject(store, t1.id);
  assert.equal(unlinked.projectId, null);
  assert.equal(taskProjectId(store, t1.id), null);
  assert.throws(() => linkTaskToProject(store, 'missing', p.id), /不存在/);
  assert.throws(() => linkTaskToProject(store, t1.id, 'missing'), /不存在/);

  const n1 = createNote(store, { title: '笔记一', content: 'x' });
  assert.equal(n1.projectId, null);
  assert.equal(linkNoteToProject(store, n1.id, p.id).projectId, p.id);
  assert.equal(unlinkNoteFromProject(store, n1.id).projectId, null);
  assert.throws(() => linkNoteToProject(store, 'missing', p.id), /不存在/);
  assert.throws(() => linkNoteToProject(store, n1.id, 'missing'), /不存在/);

  const p2 = addProjectFileLink(store, p.id, 'docs/a.md');
  assert.deepEqual(p2.filePaths, ['docs/a.md']);
  const p3 = addProjectFileLink(store, p.id, 'docs/a.md');
  assert.deepEqual(p3.filePaths, ['docs/a.md'], '重复路径不重复添加');
  assert.throws(() => addProjectFileLink(store, p.id, '  '), /不能为空/);
  const p4 = addProjectFileLink(store, p.id, 'README.md');
  assert.deepEqual(p4.filePaths, ['docs/a.md', 'README.md']);
  const p5 = removeProjectFileLink(store, p.id, 'docs/a.md');
  assert.deepEqual(p5.filePaths, ['README.md']);
  assert.throws(() => removeProjectFileLink(store, p.id, 'nope.md'), /不存在/);
  assert.throws(() => addProjectFileLink(store, 'missing', 'x.md'), /不存在/);
});

test('进度一致性：完成/取消任务、切换里程碑后百分比与计数同步更新', (t) => {
  const { store } = open(t);
  const p = createProject(store, { name: '进度项目' });
  const t1 = createTask(store, { title: '任务1', projectId: p.id });
  const t2 = createTask(store, { title: '任务2', projectId: p.id });
  const t3 = createTask(store, { title: '任务3', projectId: p.id });
  const m1 = addMilestone(store, p.id, { title: '里程碑1', done: true });
  const m2 = addMilestone(store, p.id, { title: '里程碑2' });
  // 初态：3 任务未完成 + 2 里程碑（1 完成）→ 1/5 = 20%
  let pr = projectProgress(store, p.id);
  assert.equal(pr.percent, 20);
  assert.equal(pr.doneItems, 1);
  assert.equal(pr.totalItems, 5);
  assert.deepEqual(pr.milestones, { total: 2, done: 1, open: 1 });

  toggleDone(store, t1.id);
  toggleDone(store, t2.id);
  pr = projectProgress(store, p.id);
  // 2 完成 + 1 完成里程碑 / (3 + 2) = 60%
  assert.equal(pr.percent, 60);
  assert.equal(pr.doneItems, 3);
  assert.deepEqual(pr.tasks, { total: 3, active: 3, done: 2, open: 1, cancelled: 0 });

  // 取消一个未完成任务：不计入分母
  updateTaskStatus(store, t3.id, 'cancelled');
  pr = projectProgress(store, p.id);
  assert.deepEqual(pr.tasks, { total: 3, active: 2, done: 2, open: 0, cancelled: 1 });
  assert.equal(pr.totalItems, 4);
  assert.equal(pr.percent, 75);

  // 里程碑全部完成 → (2 + 2) / 4 = 100%
  toggleMilestone(store, m1.id); // 取消完成
  assert.equal(projectProgress(store, p.id).percent, 50);
  toggleMilestone(store, m1.id);
  toggleMilestone(store, m2.id);
  pr = projectProgress(store, p.id);
  assert.equal(pr.percent, 100);
  assert.deepEqual(pr.milestones, { total: 2, done: 2, open: 0 });

  // 空项目 0%
  const empty = createProject(store, { name: '空项目' });
  const pe = projectProgress(store, empty.id);
  assert.equal(pe.percent, 0);
  assert.equal(pe.totalItems, 0);
  assert.equal(pe.doneItems, 0);
  assert.throws(() => projectProgress(store, 'missing'), /不存在/);

  // 已删除任务不参与
  const t4 = createTask(store, { title: '将被删除', projectId: p.id });
  updateTaskStatus(store, t4.id, 'open');
  deleteTaskHard(store, t4.id);
  assert.equal(projectProgress(store, p.id).tasks.total, 3);
  const viaTasks = projectTasks(store, p.id);
  assert.equal(viaTasks.length, 3);
  // 未完成在前
  assert.ok(viaTasks.findIndex((x) => x.status !== 'done') < viaTasks.findIndex((x) => x.status === 'done'));
});

test('projectOverview / projectSummaries 汇总字段与副本语义', (t) => {
  const { store } = open(t);
  const p = createProject(store, { name: '汇总项目', filePaths: ['a.md'] });
  const task = createTask(store, { title: '汇总任务', projectId: p.id });
  toggleDone(store, task.id);
  const note = createNote(store, { title: '汇总笔记', content: '内容', projectId: p.id });
  addMilestone(store, p.id, { title: '汇总里程碑' });
  const ov = projectOverview(store, p.id);
  assert.equal(ov.project.id, p.id);
  assert.equal(ov.progress.percent, 50);
  assert.equal(ov.tasks.length, 1);
  assert.equal(ov.notes.length, 1);
  assert.equal(ov.milestones.length, 1);
  assert.deepEqual(ov.filePaths, ['a.md']);
  assert.equal(ov.notes[0].id, note.id);
  ov.filePaths.push('hack.md');
  ov.project.filePaths.push('hack.md');
  assert.deepEqual(getProject(store, p.id).filePaths, ['a.md']);
  const sums = projectSummaries(store, { status: 'active' });
  assert.equal(sums.length, 1);
  assert.equal(sums[0].taskCount, 1);
  assert.equal(sums[0].milestoneCount, 1);
  assert.equal(sums[0].noteCount, 1);
  assert.equal(sums[0].progress.percent, 50);
  assert.throws(() => projectOverview(store, 'missing'), /不存在/);
});

test('重启持久化：项目、里程碑、文件入口与关联关系保留且进度一致', (t) => {
  const home = tmpHome(t);
  const o = openWithClock(home, '2026-03-02');
  const p = createProject(o.store, { name: '持久项目', filePaths: ['docs/x.md'] });
  const task = createTask(o.store, { title: '持久任务', projectId: p.id });
  const note = createNote(o.store, { title: '持久笔记', content: 'c', projectId: p.id });
  const ms = addMilestone(o.store, p.id, { title: '持久里程碑' });
  toggleMilestone(o.store, ms.id);
  o.store.close();
  const s2 = Store.open({ home, now: () => new Date(o.clock.current) });
  const again = getProject(s2, p.id);
  assert.equal(again.name, '持久项目');
  assert.deepEqual(again.filePaths, ['docs/x.md']);
  assert.equal(s2.find('tasks', task.id).projectId, p.id);
  assert.equal(s2.find('notes', note.id).projectId, p.id);
  assert.equal(listMilestones(s2, p.id)[0].done, true);
  // 任务未完成、里程碑完成 → 1/2
  assert.equal(projectProgress(s2, p.id).percent, 50);
  s2.close();
});

// 辅助：通过任务服务取消/删除，避免直接操作存储。
import { updateTask, deleteTask } from '../../services/tasks.mjs';
function updateTaskStatus(store, id, status) { return updateTask(store, id, { status }); }
function deleteTaskHard(store, id) { return deleteTask(store, id); }
