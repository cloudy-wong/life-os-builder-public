// 计划领域服务：目标进度/完成、日周月周期定位、计划 CRUD、时间块校验与排序、任务双向联动、计划完成、结转。
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from '../core/helpers.mjs';
import {
  createGoal, updateGoal, toggleGoalDone, adjustGoalProgress, deleteGoal, listGoals, getGoal,
  createPlan, getPlan, updatePlan, deletePlan, listPlans, plansForDate, ensurePlanForPeriod,
  addTimeBlock, updateTimeBlock, removeTimeBlock, setBlockTask, syncTaskStatusIntoPlans,
  togglePlanDone, toggleBlockDone, rolloverPlan, planSummary, periodAnchor, shiftAnchor, nextAnchor, anchorLabel,
} from '../../services/planning.mjs';
import { createTask, toggleDone } from '../../services/tasks.mjs';
import { openWithClock } from './_helpers.mjs';

test('目标：默认值、校验、进度夹取与取整、完成切换、筛选与软删除', (t) => {
  const { store } = openWithClock(tmpHome(t), '2026-03-02');
  assert.throws(() => createGoal(store, { title: '  ' }), /标题/);
  assert.throws(() => createGoal(store, { title: 'x', horizon: 'mid' }), /horizon|短期|长期/);
  assert.throws(() => createGoal(store, { title: 'x', progress: 'abc' }), /进度/);
  const g = createGoal(store, { title: '跑一场马拉松', horizon: 'long', targetDate: '2026-11-01', progress: 30 });
  assert.equal(g.status, 'active');
  assert.equal(g.horizon, 'long');
  assert.equal(g.progress, 30);
  assert.equal(g.targetDate, '2026-11-01');
  assert.equal(adjustGoalProgress(store, g.id, 20.6).progress, 51);
  assert.equal(adjustGoalProgress(store, g.id, 500).progress, 100);
  assert.equal(adjustGoalProgress(store, g.id, -500).progress, 0);
  assert.throws(() => adjustGoalProgress(store, g.id, 'abc'), /数字/);

  const done = toggleGoalDone(store, g.id);
  assert.equal(done.status, 'done');
  assert.equal(done.progress, 100);
  const reopened = toggleGoalDone(store, g.id);
  assert.equal(reopened.status, 'active');

  const short = createGoal(store, { title: '读完三本书', horizon: 'short' });
  assert.equal(short.horizon, 'short');
  assert.equal(listGoals(store).length, 2);
  assert.deepEqual(listGoals(store, { horizon: 'long' }).map((x) => x.id), [g.id]);
  assert.deepEqual(listGoals(store, { search: '三本' }).map((x) => x.id), [short.id]);
  const paused = updateGoal(store, short.id, { status: 'paused', description: '每周一本' });
  assert.equal(paused.status, 'paused');
  assert.equal(paused.description, '每周一本');
  assert.throws(() => updateGoal(store, short.id, { status: 'archived' }), /状态/);
  assert.deepEqual(listGoals(store, { status: 'paused' }).map((x) => x.id), [short.id]);

  const tr = deleteGoal(store, g.id);
  assert.equal(tr.collection, 'goals');
  assert.equal(listGoals(store).length, 1);
  assert.throws(() => getGoal(store, g.id), /不存在/);
  store.close();
});

test('周期定位：任意日期规整到日/周（周一）/月（1 日），前后移动跨月跨年', (t) => {
  assert.equal(periodAnchor('day', '2026-03-04'), '2026-03-04');
  assert.equal(periodAnchor('week', '2026-03-04'), '2026-03-02');
  assert.equal(periodAnchor('week', '2026-03-08'), '2026-03-02'); // 周日仍属本周
  assert.equal(periodAnchor('month', '2026-03-04'), '2026-03-01');
  assert.equal(shiftAnchor('day', '2026-03-02', 1), '2026-03-03');
  assert.equal(shiftAnchor('day', '2026-03-02', -2), '2026-02-28');
  assert.equal(shiftAnchor('week', '2026-03-02', 1), '2026-03-09');
  assert.equal(nextAnchor('week', '2026-03-30'), '2026-04-06');
  assert.equal(shiftAnchor('month', '2026-01-15', 1), '2026-02-01');
  assert.equal(shiftAnchor('month', '2026-12-01', 1), '2027-01-01');
  assert.equal(shiftAnchor('month', '2026-03-01', -1), '2026-02-01');
  assert.equal(anchorLabel('week', '2026-03-04'), '2026-03-02 ~ 2026-03-08');
  assert.equal(anchorLabel('month', '2026-03-04'), '2026-03');
  assert.throws(() => periodAnchor('year', '2026-03-04'), /周期/);
  assert.throws(() => periodAnchor('day', '2026-13-01'), /日期/);
});

test('计划 CRUD 与周期归类：日/周/月计划落入正确周期，标题/聚焦/备注可改', (t) => {
  const { store } = openWithClock(tmpHome(t), '2026-03-02');
  assert.throws(() => createPlan(store, { title: '' }), /标题/);
  assert.throws(() => createPlan(store, { title: 'x', period: 'year' }), /周期/);
  const day = createPlan(store, { title: '今日专注', period: 'day', anchor: '2026-03-04', focus: '写作，复盘' });
  assert.equal(day.date, '2026-03-04');
  assert.equal(day.period, 'day');
  assert.deepEqual(day.focus, ['写作', '复盘']);
  assert.deepEqual(day.timeBlocks, []);
  assert.equal(day.done, false);
  const week = createPlan(store, { title: '本周复盘', period: 'week', anchor: '2026-03-04' });
  assert.equal(week.weekStart, '2026-03-02');
  assert.equal(week.date, null);
  const month = createPlan(store, { title: '三月阅读', period: 'month', anchor: '2026-03-04' });
  assert.equal(month.month, '2026-03');

  assert.deepEqual(listPlans(store, 'week', '2026-03-02').map((x) => x.id), [week.id]);
  assert.deepEqual(listPlans(store, 'week', '2026-03-09'), []);
  const grouped = plansForDate(store, '2026-03-04');
  assert.deepEqual(grouped.day.map((x) => x.id), [day.id]);
  assert.deepEqual(grouped.week.map((x) => x.id), [week.id]);
  assert.deepEqual(grouped.month.map((x) => x.id), [month.id]);

  const edited = updatePlan(store, day.id, { title: '修改后的标题', focus: '只做重要的事', notes: '备注', period: 'month', anchor: '2026-01-01' });
  assert.equal(edited.title, '修改后的标题');
  assert.deepEqual(edited.focus, ['只做重要的事']);
  assert.equal(edited.notes, '备注');
  assert.equal(edited.period, 'day'); // 周期与日期不可通过 updatePlan 修改
  assert.equal(edited.date, '2026-03-04');
  assert.throws(() => updatePlan(store, day.id, { title: '  ' }), /标题/);

  const ensured = ensurePlanForPeriod(store, 'week', '2026-03-02', '不应重复创建');
  assert.equal(ensured.id, week.id);
  const created = ensurePlanForPeriod(store, 'day', '2026-03-09', '周一计划');
  assert.equal(created.date, '2026-03-09');

  const tr = deletePlan(store, day.id);
  assert.equal(tr.collection, 'plans');
  assert.throws(() => getPlan(store, day.id), /不存在/);
  assert.deepEqual(listPlans(store, 'day', '2026-03-04'), []);
  store.close();
});

test('时间块：时间校验、任务关联校验、更新/删除与摘要', (t) => {
  const { store } = openWithClock(tmpHome(t), '2026-03-02');
  const p = createPlan(store, { title: '今日专注', period: 'day', anchor: '2026-03-02' });
  assert.throws(() => addTimeBlock(store, p.id, { title: '  ' }), /标题/);
  assert.throws(() => addTimeBlock(store, p.id, { title: 'x', start: '25:00' }), /开始时间/);
  assert.throws(() => addTimeBlock(store, p.id, { title: 'x', start: '10:00', end: '09:00' }), /结束时间/);
  assert.throws(() => addTimeBlock(store, p.id, { title: 'x', taskId: 'nope' }), /任务/);
  assert.throws(() => addTimeBlock(store, 'no-such-plan', { title: 'x' }), /不存在/);
  const task = createTask(store, { title: '写初稿', dueDate: '2026-03-02' });
  const r = addTimeBlock(store, p.id, { title: ' 深度写作 ', start: '09:00', end: '10:30', taskId: task.id, note: '关闭通知' });
  const b = r.block;
  assert.equal(b.title, '深度写作');
  assert.equal(b.start, '09:00');
  assert.equal(b.end, '10:30');
  assert.equal(b.taskId, task.id);
  assert.equal(b.done, false);
  assert.equal(r.plan.timeBlocks.length, 1);
  assert.deepEqual(planSummary(r.plan), { total: 1, doneBlocks: 0, linked: 1 });

  const b2 = addTimeBlock(store, p.id, { title: '复盘' }).block;
  assert.equal(b2.start, null);
  assert.equal(getPlan(store, p.id).timeBlocks.length, 2);
  const upd = updateTimeBlock(store, p.id, b2.id, { title: '复盘总结', start: '11:00', end: '12:00' });
  assert.equal(upd.block.title, '复盘总结');
  assert.equal(upd.block.start, '11:00');
  assert.throws(() => updateTimeBlock(store, p.id, b2.id, { start: '12:00', end: '11:00' }), /结束时间/);
  assert.throws(() => updateTimeBlock(store, p.id, 'nope', { title: 'x' }), /不存在/);
  assert.throws(() => removeTimeBlock(store, p.id, 'nope'), /不存在/);
  const rem = removeTimeBlock(store, p.id, b2.id);
  assert.equal(rem.removed, b2.id);
  assert.equal(rem.plan.timeBlocks.length, 1);
  assert.throws(() => setBlockTask(store, p.id, b.id, 'nope'), /不存在/);
  const unlinked = setBlockTask(store, p.id, b.id, null);
  assert.equal(unlinked.block.taskId, null);
  assert.deepEqual(planSummary(getPlan(store, p.id)), { total: 1, doneBlocks: 0, linked: 0 });
  store.close();
});

test('联动：时间块↔任务双向同步完成状态，计划完成级联任务，重新打开不回滚时间块', (t) => {
  const { store } = openWithClock(tmpHome(t), '2026-03-02');
  const p = createPlan(store, { title: '今日专注', period: 'day', anchor: '2026-03-02' });
  const task = createTask(store, { title: '写初稿', dueDate: '2026-03-02', priority: 'high' });
  const b1 = addTimeBlock(store, p.id, { title: '深度写作', start: '09:00', end: '10:30', taskId: task.id }).block;
  const b2 = addTimeBlock(store, p.id, { title: '复盘' }).block;

  // 时间块 → 任务
  let r = toggleBlockDone(store, p.id, b1.id);
  assert.equal(r.block.done, true);
  assert.equal(r.task.id, task.id);
  assert.equal(r.task.status, 'done');
  assert.ok(r.task.completedAt);
  assert.equal(r.plan.done, false); // 还有未完成的块
  // 再切回：任务恢复为进行中
  r = toggleBlockDone(store, p.id, b1.id);
  assert.equal(r.block.done, false);
  assert.equal(r.task.status, 'open');
  assert.equal(r.task.completedAt, null);

  // 任务 → 时间块（toggleDone 走 setTaskStatus → syncTaskStatusIntoPlans）
  toggleDone(store, task.id);
  let plan = getPlan(store, p.id);
  assert.equal(plan.timeBlocks.find((b) => b.id === b1.id).done, true);
  assert.equal(plan.done, false);
  toggleDone(store, task.id);
  plan = getPlan(store, p.id);
  assert.equal(plan.timeBlocks.find((b) => b.id === b1.id).done, false);

  // 未关联任务的块不影响任务
  const r2 = toggleBlockDone(store, p.id, b2.id);
  assert.equal(r2.task, null);
  assert.equal(r2.plan.done, false);
  toggleBlockDone(store, p.id, b2.id);

  // 关联已完成任务时块直接完成
  toggleDone(store, task.id);
  const b3 = addTimeBlock(store, p.id, { title: '二次校对', taskId: task.id }).block;
  assert.equal(b3.done, true);
  // setBlockTask 关联已完成任务也会同步为已完成
  const t2 = createTask(store, { title: '发邮件' });
  assert.equal(setBlockTask(store, p.id, b2.id, t2.id).block.done, false);
  toggleDone(store, t2.id);
  assert.equal(getPlan(store, p.id).timeBlocks.find((b) => b.id === b2.id).done, true);
  assert.equal(syncTaskStatusIntoPlans(store, store.find('tasks', t2.id)), 0); // 无变化时不写回

  // 计划完成：所有块完成，关联的未完成任务一并完成
  const t3 = createTask(store, { title: '写总结' });
  addTimeBlock(store, p.id, { title: '总结', taskId: t3.id });
  const done = togglePlanDone(store, p.id, true);
  assert.equal(done.done, true);
  assert.ok(done.completedAt);
  assert.ok(done.timeBlocks.every((b) => b.done));
  assert.equal(store.find('tasks', t3.id).status, 'done');
  assert.ok(store.find('tasks', t3.id).completedAt);

  // 重新打开计划：时间块保持已完成，仅清除计划完成标记
  const reopened = togglePlanDone(store, p.id);
  assert.equal(reopened.done, false);
  assert.equal(reopened.completedAt, null);
  assert.ok(reopened.timeBlocks.every((b) => b.done));
  // 在已完成的计划里新增未完成块会重新打开计划
  togglePlanDone(store, p.id, true);
  const added = addTimeBlock(store, p.id, { title: '临时插曲' });
  assert.equal(added.block.done, false);
  assert.equal(added.plan.done, false);
  assert.equal(added.plan.completedAt, null);
  store.close();
});

test('结转：未完成时间块移入下一周期并保留关联任务，已完成块留在原计划；无待办不创建目标', (t) => {
  const { store } = openWithClock(tmpHome(t), '2026-03-02');
  const task = createTask(store, { title: '继续写作', dueDate: '2026-03-02' });
  const p = createPlan(store, { title: '周一计划', period: 'day', anchor: '2026-03-02', focus: '写作' });
  const doneBlock = addTimeBlock(store, p.id, { title: '已完成的事' }).block;
  toggleBlockDone(store, p.id, doneBlock.id);
  const pending = addTimeBlock(store, p.id, { title: '未完成的事', taskId: task.id, note: '保留' }).block;
  const pending2 = addTimeBlock(store, p.id, { title: '另一件未完成' }).block;

  const res = rolloverPlan(store, p.id);
  assert.equal(res.moved, 2);
  assert.equal(res.sourcePlan.timeBlocks.length, 1);
  assert.equal(res.sourcePlan.timeBlocks[0].id, doneBlock.id);
  assert.equal(res.sourcePlan.done, true); // 剩余块全部完成
  assert.equal(res.targetPlan.date, '2026-03-03');
  assert.equal(res.targetPlan.title, '周一计划（结转）');
  assert.deepEqual(res.targetPlan.focus, []);
  assert.deepEqual(res.targetPlan.timeBlocks.map((b) => b.id), [pending.id, pending2.id]);
  assert.equal(res.targetPlan.timeBlocks[0].taskId, task.id);
  assert.equal(res.targetPlan.timeBlocks[0].note, '保留');
  assert.equal(res.targetPlan.timeBlocks[1].done, false);
  assert.equal(res.targetPlan.done, false);
  assert.ok(listPlans(store, 'day', '2026-03-03').some((x) => x.id === res.targetPlan.id));

  // 再次结转：源计划只剩已完成块，不移动任何东西
  const again = rolloverPlan(store, p.id);
  assert.equal(again.moved, 0);
  assert.equal(again.targetPlan, null);
  assert.equal(listPlans(store, 'day', '2026-03-03').length, 1);

  assert.throws(() => rolloverPlan(store, p.id, { toDate: '2026-03-02' }), /相同/);
  assert.throws(() => rolloverPlan(store, p.id, { toDate: '2026-02-28' }), /之后/);

  // 多次结转到同一目标周期 → 合并进已有目标计划
  const p2 = createPlan(store, { title: '周二计划', period: 'day', anchor: '2026-03-03' });
  const b = addTimeBlock(store, p2.id, { title: '周二新事项' }).block;
  assert.equal(b.done, false);
  const merge = rolloverPlan(store, p2.id);
  assert.equal(merge.moved, 1);
  assert.equal(listPlans(store, 'day', '2026-03-04').length, 1);

  // 周计划与月计划
  const w = createPlan(store, { title: '本周', period: 'week', anchor: '2026-03-02' });
  addTimeBlock(store, w.id, { title: '周复盘' });
  const wr = rolloverPlan(store, w.id);
  assert.equal(wr.targetPlan.period, 'week');
  assert.equal(wr.targetPlan.weekStart, '2026-03-09');
  const m = createPlan(store, { title: '三月', period: 'month', anchor: '2026-03-05' });
  addTimeBlock(store, m.id, { title: '月报' });
  const mr = rolloverPlan(store, m.id);
  assert.equal(mr.targetPlan.month, '2026-04');
  assert.equal(listPlans(store, 'day', '2026-03-10').length, 0);
  store.close();
});
