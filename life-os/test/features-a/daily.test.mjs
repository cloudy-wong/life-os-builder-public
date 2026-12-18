// 今日待办聚合与一键结转：任务原因分类、习惯按频率过滤、时间块汇总、计数、结转幂等。
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from '../core/helpers.mjs';
import { createTask, toggleDone, deleteTask, getTask } from '../../services/tasks.mjs';
import { createHabit, checkIn, skipHabit, toggleActive } from '../../services/habits.mjs';
import { createPlan, addTimeBlock, toggleBlockDone, getPlan } from '../../services/planning.mjs';
import { aggregateToday, rolloverUnfinished } from '../../services/daily.mjs';
import { openWithClock } from './_helpers.mjs';

test('今日聚合：逾期/今日到期/今日计划/今日完成、习惯状态与频率、时间块按日周月归集并计数', (t) => {
  const { store } = openWithClock(tmpHome(t), '2026-03-10'); // 周二
  const today = '2026-03-10';
  const overdue = createTask(store, { title: '逾期报告', priority: 'medium', dueDate: '2026-03-08', scheduledDate: '2026-03-08' });
  const dueToday = createTask(store, { title: '今日到期任务', priority: 'urgent', dueDate: today, scheduledDate: today });
  const scheduledOnly = createTask(store, { title: '今日计划任务', priority: 'low', scheduledDate: today });
  const future = createTask(store, { title: '未来的任务', dueDate: '2026-03-15', scheduledDate: '2026-03-15' });
  const doneToday = createTask(store, { title: '今天已完成', dueDate: today });
  toggleDone(store, doneToday.id);
  const deleted = createTask(store, { title: '已删除的今日任务', dueDate: today });
  deleteTask(store, deleted.id);

  const h1 = createHabit(store, { name: '每天喝水', frequency: 'daily' });
  const h2 = createHabit(store, { name: '每天阅读', frequency: 'daily' });
  const h3 = createHabit(store, { name: '周一才做', days: ['mon'] }); // 周二不在计划日
  const h4 = createHabit(store, { name: '已停用习惯', frequency: 'daily' });
  toggleActive(store, h4.id);
  checkIn(store, h1.id, { date: today });
  skipHabit(store, h2.id, { date: today, note: '太忙' });

  // 今日日计划（含一个已完成块、一个待完成块） + 本周周计划 + 本月月计划
  const dayPlan = createPlan(store, { title: '今日计划', period: 'day', anchor: today });
  const bDone = addTimeBlock(store, dayPlan.id, { title: '晨间整理', start: '08:00', end: '08:30' }).block;
  toggleBlockDone(store, dayPlan.id, bDone.id);
  const bDay = addTimeBlock(store, dayPlan.id, { title: '深度工作', start: '09:00', end: '11:00', taskId: dueToday.id }).block;
  const weekPlan = createPlan(store, { title: '本周计划', period: 'week', anchor: '2026-03-09' });
  addTimeBlock(store, weekPlan.id, { title: '周复盘', start: '16:00', end: '17:00' });
  const monthPlan = createPlan(store, { title: '本月计划', period: 'month', anchor: '2026-03-01' });
  addTimeBlock(store, monthPlan.id, { title: '月报' }); // 无时间 → 排在最后
  // 不属于今天的计划不应出现
  const otherDay = createPlan(store, { title: '明天计划', period: 'day', anchor: '2026-03-11' });
  addTimeBlock(store, otherDay.id, { title: '明天的块' });
  const otherWeek = createPlan(store, { title: '下周计划', period: 'week', anchor: '2026-03-16' });
  addTimeBlock(store, otherWeek.id, { title: '下周的块' });

  const a = aggregateToday(store, today);
  assert.equal(a.date, today);
  assert.equal(a.weekday, '周二');
  assert.deepEqual(a.tasks.overdue.map((x) => x.task.id), [overdue.id]);
  assert.deepEqual(a.tasks.dueToday.map((x) => x.task.id), [dueToday.id]);
  assert.deepEqual(a.tasks.scheduledOnly.map((x) => x.task.id), [scheduledOnly.id]);
  assert.deepEqual(a.tasks.completedToday.map((x) => x.id), [doneToday.id]);
  assert.ok(a.tasks.overdue[0].reasons.includes('overdue'));
  assert.ok(a.tasks.dueToday[0].reasons.includes('due'));
  assert.ok(a.tasks.scheduledOnly[0].reasons.includes('scheduled'));
  assert.ok(!JSON.stringify(a).includes('未来的任务'));
  assert.ok(!JSON.stringify(a).includes('已删除的今日任务'));

  // 习惯：仅启用且今天是计划日的习惯；已完成排在前面
  assert.deepEqual(a.habits.map((x) => x.id).sort(), [h1.id, h2.id].sort());
  assert.equal(a.habits.find((x) => x.id === h1.id).status, 'done');
  assert.equal(a.habits.find((x) => x.id === h1.id).stats.currentStreak, 1);
  assert.equal(a.habits.find((x) => x.id === h2.id).status, 'skipped');
  assert.equal(a.habits.find((x) => x.id === h2.id).entry.note, '太忙');
  assert.ok(!a.habits.some((x) => x.id === h3.id || x.id === h4.id));

  // 时间块：今天的日计划 + 本周的周计划 + 本月的月计划；已完成的块不计入待办清单
  assert.deepEqual(a.blocks.items.map((x) => x.title), ['深度工作', '周复盘', '月报']);
  assert.equal(a.blocks.doneCount, 1);
  assert.equal(a.blocks.planCount, 3);
  assert.equal(a.blocks.items[0].planId, dayPlan.id);
  assert.equal(a.blocks.items[0].task.id, dueToday.id);
  assert.equal(a.blocks.items[1].period, 'week');
  assert.equal(a.blocks.items[2].title, '月报');

  assert.deepEqual(a.counts.tasks, { overdue: 1, dueToday: 1, scheduledOnly: 1, total: 3, completedToday: 1 });
  assert.deepEqual(a.counts.habits, { scheduled: 2, done: 1, skipped: 1, pending: 0 });
  assert.deepEqual(a.counts.blocks, { pending: 3, done: 1, plans: 3 });
  // items 顺序：任务（逾期→到期→计划）→ 习惯 → 时间块
  const types = a.items.map((x) => x.type);
  assert.deepEqual(types.slice(0, 3), ['task', 'task', 'task']);
  assert.deepEqual(types.slice(3, 5), ['habit', 'habit']);
  assert.deepEqual(types.slice(5), ['block', 'block', 'block']);
  assert.deepEqual(a.items.slice(0, 3).map((x) => x.id), [overdue.id, dueToday.id, scheduledOnly.id]);

  // 默认日期参数等价于传入今天
  assert.deepEqual(aggregateToday(store).counts, a.counts);
  store.close();
});

test('一键结转：逾期未完成任务移到今天、过期日/周/月计划的未完成时间块并入对应今天所在周期，已完成保持不变', (t) => {
  const { store } = openWithClock(tmpHome(t), '2026-03-10');
  const today = '2026-03-10';
  // 逾期任务与今天到期的任务
  const overdue = createTask(store, { title: '逾期任务', dueDate: '2026-03-05', scheduledDate: '2026-03-05' });
  const overdueDone = createTask(store, { title: '逾期但已完成', dueDate: '2026-03-05', scheduledDate: '2026-03-05' });
  toggleDone(store, overdueDone.id);
  const todayTask = createTask(store, { title: '今天到期', dueDate: today, scheduledDate: today });
  const future = createTask(store, { title: '未来任务', dueDate: '2026-03-20', scheduledDate: '2026-03-20' });

  // 昨天（周一）的日计划：一个已完成块 + 一个待完成块
  const oldDay = createPlan(store, { title: '周一日计划', period: 'day', anchor: '2026-03-09' });
  const oldDone = addTimeBlock(store, oldDay.id, { title: '昨天做完的' }).block;
  toggleBlockDone(store, oldDay.id, oldDone.id);
  const oldPending = addTimeBlock(store, oldDay.id, { title: '昨天遗留的' }).block;
  // 今天已有的日计划
  const todayPlan = createPlan(store, { title: '周二日计划', period: 'day', anchor: today });
  addTimeBlock(store, todayPlan.id, { title: '今天原本的块' });
  // 上周的周计划与上月的月计划
  const oldWeek = createPlan(store, { title: '上周计划', period: 'week', anchor: '2026-03-02' });
  addTimeBlock(store, oldWeek.id, { title: '上周遗留' });
  const oldMonth = createPlan(store, { title: '上月计划', period: 'month', anchor: '2026-02-01' });
  addTimeBlock(store, oldMonth.id, { title: '上月遗留' });
  // 今天所在周的周计划与所在月的月计划（不应被结转）
  const thisWeek = createPlan(store, { title: '本周计划', period: 'week', anchor: '2026-03-09' });
  addTimeBlock(store, thisWeek.id, { title: '本周待办' });
  const thisMonth = createPlan(store, { title: '本月计划', period: 'month', anchor: '2026-03-01' });
  addTimeBlock(store, thisMonth.id, { title: '本月待办' });

  const res = rolloverUnfinished(store, { today });
  assert.equal(res.date, today);
  assert.equal(res.tasks, 1);
  assert.equal(res.blocks, 3);
  assert.equal(res.plansAffected, 3);

  // 任务
  const rolled = getTask(store, overdue.id);
  assert.equal(rolled.dueDate, today);
  assert.equal(rolled.scheduledDate, today);
  assert.equal(getTask(store, overdueDone.id).dueDate, '2026-03-05');
  assert.equal(getTask(store, todayTask.id).dueDate, today);
  assert.equal(getTask(store, future.id).dueDate, '2026-03-20');

  // 昨天的日计划：只留已完成块；遗留块并入今天已有的日计划
  const src = getPlan(store, oldDay.id);
  assert.deepEqual(src.timeBlocks.map((b) => b.title), ['昨天做完的']);
  const tgt = getPlan(store, todayPlan.id);
  assert.deepEqual(tgt.timeBlocks.map((b) => b.title).sort(), ['今天原本的块', '昨天遗留的'].sort());
  assert.ok(tgt.timeBlocks.some((b) => b.id === oldPending.id));
  assert.equal(tgt.done, false);

  // 上周/上月计划：未完成块移入已存在的本周/本月计划
  assert.deepEqual(getPlan(store, oldWeek.id).timeBlocks, []);
  assert.deepEqual(getPlan(store, oldMonth.id).timeBlocks, []);
  assert.deepEqual(getPlan(store, thisWeek.id).timeBlocks.map((b) => b.title).sort(), ['上周遗留', '本周待办'].sort());
  assert.deepEqual(getPlan(store, thisMonth.id).timeBlocks.map((b) => b.title).sort(), ['上月遗留', '本月待办'].sort());

  // 再结转一次没有可移动的内容
  const again = rolloverUnfinished(store, { today });
  assert.deepEqual(again, { date: today, tasks: 0, blocks: 0, plansAffected: 0 });

  // 结转后的今日聚合：逾期清零，昨天的块今天出现
  const agg = aggregateToday(store, today);
  assert.equal(agg.counts.tasks.overdue, 0);
  assert.equal(agg.counts.tasks.dueToday, 2); // 今日到期任务 + 结转过来的原逾期任务（已完成的旧任务不计）
  assert.ok(agg.blocks.items.some((x) => x.title === '昨天遗留的'));
  store.close();
});

test('结转目标周期不存在时自动创建，且不改动已完成任务/计划的完成状态', (t) => {
  const { store } = openWithClock(tmpHome(t), '2026-03-10');
  const today = '2026-03-10';
  const old = createPlan(store, { title: '旧计划', period: 'day', anchor: '2026-03-08' });
  addTimeBlock(store, old.id, { title: '遗留块' });
  const doneOld = createPlan(store, { title: '已完成的旧计划', period: 'day', anchor: '2026-03-08' });
  const db = addTimeBlock(store, doneOld.id, { title: '做完的块' }).block;
  toggleBlockDone(store, doneOld.id, db.id);
  const res = rolloverUnfinished(store, { today });
  assert.equal(res.blocks, 1);
  assert.equal(res.plansAffected, 1);
  const created = store.list('plans').filter((p) => p.date === today && !p.deletedAt);
  assert.equal(created.length, 1);
  assert.equal(created[0].title, '旧计划（结转）');
  assert.deepEqual(created[0].timeBlocks.map((b) => b.title), ['遗留块']);
  assert.equal(getPlan(store, doneOld.id).done, true);
  assert.equal(getPlan(store, doneOld.id).timeBlocks.length, 1);
  store.close();
});
