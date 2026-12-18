// 习惯领域服务：频率解析、打卡/跳过幂等与覆盖、撤销、连续/最长连续统计（跳过豁免、漏打打断、今天未打卡不打断）、启停与删除。
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from '../core/helpers.mjs';
import {
  createHabit, updateHabit, toggleActive, deleteHabit, listHabits, isScheduledOn, getEntry, checkIn, skipHabit,
  undoLastCheckIn, history, computeStats, currentStreak, todayStatus, todaySummary, parseDaysInput,
  resolveSchedule, scheduleLabel, scheduleType, daysToText, normalizeDays,
} from '../../services/habits.mjs';
import { openWithClock } from './_helpers.mjs';

test('频率解析：预设、自定义输入、标签与非法值校验', (t) => {
  const store = openWithClock(tmpHome(t)).store;
  assert.deepEqual(resolveSchedule({ frequency: 'daily' }), ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
  assert.deepEqual(resolveSchedule({ frequency: 'weekdays' }), ['mon', 'tue', 'wed', 'thu', 'fri']);
  assert.deepEqual(resolveSchedule({ frequency: 'weekends' }), ['sat', 'sun']);
  assert.deepEqual(resolveSchedule({ frequency: 'custom', customDays: '周三，周五 mon' }), ['mon', 'wed', 'fri']);
  assert.throws(() => resolveSchedule({ frequency: 'custom', customDays: '' }), /至少/);
  assert.throws(() => resolveSchedule({ frequency: 'monthly' }), /频率/);
  assert.throws(() => parseDaysInput('周八'), /无法识别/);
  assert.equal(scheduleType(['mon', 'tue', 'wed', 'thu', 'fri']), 'weekdays');
  assert.equal(scheduleType(['mon', 'wed']), 'custom');
  assert.equal(scheduleLabel(['sat', 'sun']), '周末（周六、周日）');
  assert.equal(daysToText(['mon', 'wed']), '周一、周三');
  assert.deepEqual(normalizeDays(['wed', 'mon', 'bad', 'mon']), ['mon', 'wed']);

  const daily = createHabit(store, { name: ' 每天喝水 ', frequency: 'daily' });
  assert.equal(daily.name, '每天喝水');
  assert.equal(daily.days.length, 7);
  assert.equal(daily.active, true);
  const custom = createHabit(store, { name: '跑步', frequency: 'custom', customDays: '周一,周三' });
  assert.deepEqual(custom.days, ['mon', 'wed']);
  assert.equal(scheduleLabel(custom.days), '自定义：周一、周三');
  assert.equal(isScheduledOn(custom, '2026-03-02'), true); // 周一
  assert.equal(isScheduledOn(custom, '2026-03-03'), false); // 周二
  assert.throws(() => createHabit(store, { name: '   ' }), /名称/);
  assert.throws(() => createHabit(store, { name: 'x', days: [] }), /至少/);
  assert.throws(() => updateHabit(store, daily.id, { days: [] }), /至少/);
  store.close();
});

test('打卡/跳过：幂等、覆盖、原因必填与按日过滤', (t) => {
  const { store } = openWithClock(tmpHome(t), '2026-03-02');
  const h = createHabit(store, { name: '阅读', frequency: 'daily' });
  // 默认日期来自注入时钟
  const first = checkIn(store, h.id);
  assert.equal(first.entry.date, '2026-03-02');
  assert.equal(first.entry.status, 'done');
  assert.equal(first.habit.id, h.id);
  const again = checkIn(store, h.id, { note: '读了 20 页' });
  assert.equal(again.entry.id, first.entry.id);
  assert.equal(again.entry.note, '读了 20 页');
  assert.equal(store.list('habitEntries').filter((e) => e.habitId === h.id && e.date === '2026-03-02').length, 1);
  // 不写备注时重复打卡保留已有备注
  assert.equal(checkIn(store, h.id).entry.note, '读了 20 页');

  const skipped = skipHabit(store, h.id, { date: '2026-03-03', note: '出差' });
  assert.equal(skipped.entry.status, 'skipped');
  assert.equal(skipped.entry.note, '出差');
  assert.equal(todayStatus(store, h, '2026-03-03'), 'skipped');
  assert.equal(todayStatus(store, h, '2026-03-02'), 'done');
  assert.equal(todayStatus(store, h, '2026-03-04'), 'pending');
  // 跳过后再打卡 → 覆盖为 done，原因不再保留
  const recheck = checkIn(store, h.id, { date: '2026-03-03' });
  assert.equal(recheck.entry.id, skipped.entry.id);
  assert.equal(recheck.entry.status, 'done');
  assert.equal(recheck.entry.note, '');
  // 已打卡后跳过 → 覆盖为 skipped 并记录原因
  const reskip = skipHabit(store, h.id, { date: '2026-03-03', note: '临时有事' });
  assert.equal(reskip.entry.status, 'skipped');
  assert.equal(reskip.entry.note, '临时有事');
  assert.equal(history(store, h.id).length, 2);

  assert.throws(() => skipHabit(store, h.id, { date: '2026-03-04', note: '   ' }), /原因/);
  assert.throws(() => checkIn(store, h.id, { date: '2026-13-01' }), /日期/);
  assert.throws(() => skipHabit(store, h.id, { date: 'bad', note: 'x' }), /日期/);
  assert.throws(() => checkIn(store, 'no-such-habit'), /不存在/);
  assert.equal(getEntry(store, h.id, 'not-a-date'), null);
  // 停用的习惯不能打卡
  toggleActive(store, h.id);
  assert.throws(() => checkIn(store, h.id), /停用/);
  assert.throws(() => skipHabit(store, h.id, { note: 'x' }), /停用/);
  store.close();
});

test('连续统计：跳过豁免、漏打打断、今天未打卡不打断、最长连续与完成率', (t) => {
  const { store } = openWithClock(tmpHome(t), '2026-03-02');
  const h = createHabit(store, { name: '晨跑', frequency: 'daily' }); // createdAt 2026-03-02 周一
  checkIn(store, h.id, { date: '2026-03-02' });
  checkIn(store, h.id, { date: '2026-03-03' });
  skipHabit(store, h.id, { date: '2026-03-04', note: '感冒' });
  checkIn(store, h.id, { date: '2026-03-06' });

  const wed = computeStats(store, h, '2026-03-04');
  assert.equal(wed.currentStreak, 2); // 跳过不打断
  assert.equal(wed.longestStreak, 2);
  assert.equal(wed.totalDone, 3); // 累计打卡含非计划日/未来预填记录；完成率只看计划日
  assert.equal(wed.totalSkipped, 1);
  assert.equal(wed.scheduledDays, 3);
  assert.equal(wed.doneOnScheduled, 2);
  assert.equal(wed.skippedOnScheduled, 1);
  assert.equal(wed.completionRate, 67);

  const thu = computeStats(store, h, '2026-03-05'); // 周四漏打，但“今天”尚未打卡不打断
  assert.equal(thu.currentStreak, 2);

  const fri = computeStats(store, h, '2026-03-06'); // 周四漏打 → 当前连续从周五重新起算
  assert.equal(fri.currentStreak, 1);
  assert.equal(fri.longestStreak, 2);
  assert.equal(fri.scheduledDays, 5);
  assert.equal(fri.doneOnScheduled, 3);
  assert.equal(fri.completionRate, 60);
  assert.equal(currentStreak(store, h.id, '2026-03-06'), 1);

  const sat = computeStats(store, h, '2026-03-07');
  assert.equal(sat.currentStreak, 1);
  const summary = todaySummary(store, h, '2026-03-04');
  assert.equal(summary.status, 'skipped');
  assert.equal(summary.entry.note, '感冒');
  assert.equal(summary.streak, 2);
  store.close();
});

test('修订频率后只统计计划日；非计划日今天为 notScheduled', (t) => {
  const { store } = openWithClock(tmpHome(t), '2026-03-02');
  const h = createHabit(store, { name: '力量训练', frequency: 'weekdays' });
  // 2026-03-02 周一、03-04 周三、03-05 周四 打卡；03-03 周二漏打会打断周一的连续
  checkIn(store, h.id, { date: '2026-03-02' });
  checkIn(store, h.id, { date: '2026-03-04' });
  checkIn(store, h.id, { date: '2026-03-07' }); // 周六非计划日记录：不计入连续与完成率
  const st = computeStats(store, h, '2026-03-04');
  assert.equal(st.currentStreak, 1);
  assert.equal(st.totalDone, 3);
  assert.equal(st.doneOnScheduled, 2);
  assert.equal(st.scheduledDays, 3);
  assert.equal(todayStatus(store, h, '2026-03-07'), 'notScheduled');
  // 改为周一/周三/周五自定义后，周二/周四不再是计划日：周一、周三连续为 2
  const updated = updateHabit(store, h.id, { frequency: 'custom', customDays: '周一,周三,周五' });
  assert.deepEqual(updated.days, ['mon', 'wed', 'fri']);
  assert.equal(computeStats(store, updated, '2026-03-04').currentStreak, 2);
  assert.equal(computeStats(store, updated, '2026-03-06').currentStreak, 2); // 今天（周五）未打卡不打断
  store.close();
});

test('撤销最近打卡、启停与删除（软删除进回收站）', (t) => {
  const { store } = openWithClock(tmpHome(t), '2026-03-02');
  const h = createHabit(store, { name: '冥想', frequency: 'daily' });
  checkIn(store, h.id, { date: '2026-03-02' });
  checkIn(store, h.id, { date: '2026-03-03' });
  skipHabit(store, h.id, { date: '2026-03-04', note: '出门' });

  const undone = undoLastCheckIn(store, h.id);
  assert.equal(undone.entry.date, '2026-03-03'); // 跳过记录不会被撤销
  assert.equal(store.list('habitEntries').filter((e) => e.habitId === h.id).length, 2);
  assert.equal(getEntry(store, h.id, '2026-03-03'), null);
  assert.equal(undoLastCheckIn(store, h.id).entry.date, '2026-03-02');
  assert.equal(undoLastCheckIn(store, h.id), null);

  const off = toggleActive(store, h.id);
  assert.equal(off.active, false);
  assert.deepEqual(listHabits(store, { includeInactive: false }).map((x) => x.id), []);
  assert.equal(listHabits(store).length, 1);
  assert.equal(toggleActive(store, h.id).active, true);

  const tr = deleteHabit(store, h.id);
  assert.equal(tr.collection, 'habits');
  assert.equal(listHabits(store).length, 0);
  assert.equal(store.find('habits', h.id), undefined); // 记录已从原集合移到回收站
  assert.ok(store.list('trash').some((x) => x.id === tr.id && x.collection === 'habits' && x.originalId === h.id));
  assert.throws(() => checkIn(store, h.id), /不存在/);
  store.close();
});
