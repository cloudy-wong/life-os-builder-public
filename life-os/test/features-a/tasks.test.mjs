// 任务领域服务：CRUD、校验、优先级/标签/子任务、搜索、筛选、改期与结转、删除恢复、重启持久化。
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from '../core/helpers.mjs';
import { Store } from '../../core/storage/store.mjs';
import { localDateKey } from '../../core/storage/datetime.mjs';
import {
  createTask, updateTask, toggleDone, quickAddTask, getTask, deleteTask, restoreTask, listDeletedTasks,
  addSubtask, toggleSubtask, rescheduleTask, rolloverOverdueTasks, queryTasks, filterToQuery,
  listTaskTags, countTasksByFilter, TASK_FILTERS, TASK_SORTS,
} from '../../services/tasks.mjs';
import { openWithClock, at } from './_helpers.mjs';

test('任务 CRUD：默认值、输入校验、编辑保留未改字段、完成/恢复切换 completedAt', (t) => {
  const home = tmpHome(t);
  const store = Store.open({ home });
  assert.throws(() => createTask(store, { title: '   ' }), /标题/);
  assert.throws(() => createTask(store, { title: 'x', priority: 'p0' }), /优先级/);
  const a = createTask(store, { title: ' 写周报 ', priority: 'high', dueDate: '2026-12-20', tags: ['工作', '周报'], notes: '给团队' });
  assert.equal(a.title, '写周报');
  assert.equal(a.status, 'open');
  assert.equal(a.completedAt, null);
  assert.equal(a.deletedAt, null);
  assert.deepEqual(a.tags, ['工作', '周报']);
  assert.equal(a.notes, '给团队');

  const b = updateTask(store, a.id, { title: '写月报', priority: 'urgent' });
  assert.equal(b.title, '写月报');
  assert.equal(b.priority, 'urgent');
  assert.equal(b.notes, '给团队');
  assert.equal(b.dueDate, '2026-12-20');
  assert.equal(b.id, a.id);
  assert.throws(() => updateTask(store, a.id, { status: 'weird' }), /状态/);
  assert.throws(() => updateTask(store, a.id, { priority: 'p0' }), /优先级/);

  const d = toggleDone(store, a.id);
  assert.equal(d.status, 'done');
  assert.ok(d.completedAt);
  const r = toggleDone(store, a.id);
  assert.equal(r.status, 'open');
  assert.equal(r.completedAt, null);
  store.close();

  const reopened = Store.open({ home });
  assert.equal(getTask(reopened, a.id).title, '写月报');
  assert.equal(getTask(reopened, a.id).priority, 'urgent');
  reopened.close();
});

test('子任务、标签、备注搜索、状态筛选与排序', (t) => {
  const home = tmpHome(t);
  const { store } = openWithClock(home, '2026-03-10');
  const today = '2026-03-10';
  const a = createTask(store, { title: '交房租', priority: 'low', dueDate: today, tags: ['生活'] });
  const b = createTask(store, { title: '写周报', priority: 'urgent', dueDate: today, tags: ['工作'], notes: '给团队的一封信' });
  const c = createTask(store, { title: '修自行车', priority: 'high', dueDate: '2026-03-12' });
  const d = createTask(store, { title: '整理书桌', priority: 'medium', tags: ['生活', '整理'] });

  const withSub = addSubtask(store, b.id, '列提纲');
  assert.equal(withSub.subtasks.length, 1);
  assert.throws(() => addSubtask(store, b.id, '   '), /子任务/);
  const doneSub = toggleSubtask(store, b.id, withSub.subtasks[0].id);
  assert.equal(doneSub.subtasks[0].done, true);
  assert.throws(() => toggleSubtask(store, b.id, 'no-such'), /不存在/);

  // 搜索覆盖标题、备注、标签与子任务标题
  assert.deepEqual(queryTasks(store, { search: '提纲' }).map((x) => x.id), [b.id]);
  assert.deepEqual(queryTasks(store, { search: '一封信' }).map((x) => x.id), [b.id]);
  assert.deepEqual(queryTasks(store, { search: '整理' }).map((x) => x.id), [d.id]);
  assert.deepEqual(queryTasks(store, { tags: ['生活', '整理'] }).map((x) => x.id), [d.id]);
  assert.equal(queryTasks(store, { priority: 'urgent' }).length, 1);
  assert.equal(queryTasks(store, { priority: ['high', 'urgent'] }).length, 2);
  assert.equal(queryTasks(store, { projectId: 'none' }).length, 0);

  // 默认优先级排序：urgent 在前，其余按优先级降序
  const open = queryTasks(store, { status: 'open', sort: 'priority' });
  assert.deepEqual(open.map((x) => x.priority), ['urgent', 'high', 'medium', 'low']);
  // 到期日排序：有日期的在前
  const byDue = queryTasks(store, { status: 'open', sort: 'due', today });
  assert.equal(byDue[0].id, b.id); // 同一天到期：紧急优先
  assert.equal(byDue[1].id, a.id);
  assert.equal(byDue[byDue.length - 1].id, d.id);
  // 标题排序
  const byTitle = queryTasks(store, { status: 'open', sort: 'title', today }).map((x) => x.title);
  assert.deepEqual(byTitle, [...byTitle].sort((x, y) => x.localeCompare(y, 'zh-CN')));

  assert.equal(queryTasks(store, filterToQuery('today', { today })).length, 2);
  assert.equal(queryTasks(store, filterToQuery('open', { today })).length, 4);
  assert.equal(queryTasks(store, filterToQuery('done', { today })).length, 0);
  assert.equal(queryTasks(store, filterToQuery('all', { today })).length, 4);
  assert.equal(queryTasks(store, filterToQuery('all', { today, search: '自行车' })).length, 1);
  assert.deepEqual(listTaskTags(store), ['工作', '整理', '生活'] .sort((x, y) => x.localeCompare(y, 'zh-CN')));

  toggleDone(store, b.id);
  assert.equal(queryTasks(store, filterToQuery('done', { today })).length, 1);
  const counts = countTasksByFilter(store, today);
  assert.deepEqual(Object.keys(counts).sort(), [...TASK_FILTERS].sort());
  assert.equal(counts.open, 3);
  assert.equal(counts.done, 1);
  assert.equal(counts.today, 1);
  assert.equal(counts.all, 4); // 当前只有 4 个任务（含已完成），不含回收站
  assert.ok(TASK_SORTS.includes('created'));
  store.close();
});

test('删除进入回收站并可恢复；恢复后重新出现在查询中', (t) => {
  const home = tmpHome(t);
  const store = Store.open({ home });
  const a = createTask(store, { title: '待删除任务' });
  const trash = deleteTask(store, a.id);
  assert.equal(trash.collection, 'tasks');
  assert.equal(listDeletedTasks(store).length, 1);
  assert.throws(() => getTask(store, a.id), /不存在/);
  assert.equal(queryTasks(store, { status: 'all' }).length, 0);
  const restored = restoreTask(store, trash.id);
  assert.equal(restored.id, a.id);
  assert.equal(restored.title, '待删除任务');
  assert.equal(getTask(store, a.id).title, '待删除任务');
  assert.equal(listDeletedTasks(store).length, 0);
  store.close();
});

test('快捷添加、改期顺延到期日、逾期结转只影响未完成任务', (t) => {
  const home = tmpHome(t);
  const { store } = openWithClock(home, '2026-03-10');
  const today = localDateKey(store.now());
  assert.equal(today, '2026-03-10');
  const quick = quickAddTask(store, '交水费');
  assert.equal(quick.dueDate, today);
  assert.equal(quick.scheduledDate, today);
  assert.equal(quick.status, 'open');

  const moving = createTask(store, { title: '预约体检', dueDate: '2026-03-05', scheduledDate: '2026-03-05' });
  const moved = rescheduleTask(store, moving.id, '2026-03-12');
  assert.equal(moved.scheduledDate, '2026-03-12');
  assert.equal(moved.dueDate, '2026-03-12');
  assert.throws(() => rescheduleTask(store, moving.id, ''), /不能为空/);

  const overdue = createTask(store, { title: '报销发票', dueDate: '2026-03-01', scheduledDate: '2026-03-01' });
  const finishedOverdue = createTask(store, { title: '已完成的旧任务', dueDate: '2026-03-01', scheduledDate: '2026-03-01' });
  toggleDone(store, finishedOverdue.id);
  assert.equal(queryTasks(store, { status: 'open', due: 'overdue', today }).length, 1);
  assert.equal(queryTasks(store, { status: 'open', due: 'upcoming', today }).length, 1);

  const res = rolloverOverdueTasks(store, today);
  assert.equal(res.count, 1);
  assert.equal(res.tasks[0].id, overdue.id);
  const rolled = getTask(store, overdue.id);
  assert.equal(rolled.dueDate, today);
  assert.equal(rolled.scheduledDate, today);
  assert.equal(getTask(store, finishedOverdue.id).dueDate, '2026-03-01');
  assert.equal(rolloverOverdueTasks(store, today).count, 0);
  store.close();
});

test('任务服务校验非法日期与超长标题', (t) => {
  const store = Store.open({ home: tmpHome(t) });
  assert.throws(() => createTask(store, { title: 'x', dueDate: '2026-13-40' }), /日期/);
  assert.throws(() => createTask(store, { title: 'x'.repeat(201) }), /标题/);
  assert.throws(() => createTask(store, { title: 'x', estimateMinutes: -5 }), /预计耗时/);
  const saved = createTask(store, { title: '带预估', estimateMinutes: 30 });
  assert.equal(saved.estimateMinutes, 30);
  assert.ok(at('2026-03-10') instanceof Date);
  store.close();
});
