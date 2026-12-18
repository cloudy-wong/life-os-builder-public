// features-c 闹钟：时间/星期校验、一次性触发键、按星期重复、贪睡持久化（重启后补响且只响一次）、停用/删除清理。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../../core/storage/store.mjs';
import {
  DAY_NAMES, SNOOZE_MINUTES, validateAlarmTime, parseDaysText, listAlarms, getAlarm,
  createAlarm, updateAlarm, deleteAlarm, toggleAlarm, alarmKey, isAlarmDue, nextOccurrence,
  snoozesOf, snoozeAlarm, clearSnooze, checkDueAlarms, pruneSnoozes, alarmNotificationSupport, describeDays,
} from '../../services/alarms.mjs';
import { localDateKey, localTimeKey } from '../../core/storage/datetime.mjs';
import { tmpDir, openStore } from './_helpers.mjs';

// 2026-12-17 是星期四（getDay() === 4），全部用本地时间构造避免时区偏差。
const THU = () => new Date(2026, 11, 17, 7, 30, 0, 0);
const at = (h, m, s = 0) => new Date(2026, 11, 17, h, m, s, 0);

test('时间与星期解析：归一化、非法输入抛 VALIDATION、星期可用逗号/空格混写', () => {
  assert.equal(validateAlarmTime('7:05'), '07:05');
  assert.equal(validateAlarmTime(' 23:59 '), '23:59');
  assert.equal(validateAlarmTime('00:00'), '00:00');
  for (const bad of ['', '24:00', '12:60', 'abc', '7', '07:5', '-1:00', null]) {
    assert.throws(() => validateAlarmTime(bad), (e) => e.code === 'VALIDATION', `非法时间：${JSON.stringify(bad)}`);
  }
  assert.deepEqual(parseDaysText('1,3,5'), [1, 3, 5]);
  assert.deepEqual(parseDaysText('1 3  5'), [1, 3, 5]);
  assert.deepEqual(parseDaysText('5,1,5,3'), [1, 3, 5], '重复星期去重并排序');
  assert.deepEqual(parseDaysText(''), []);
  assert.deepEqual(parseDaysText('   '), []);
  assert.deepEqual(parseDaysText('0,6'), [0, 6]);
  for (const bad of ['7', '-1', '1,9', 'abc', '1;2', '1.5']) {
    assert.throws(() => parseDaysText(bad), (e) => e.code === 'VALIDATION', `非法星期：${JSON.stringify(bad)}`);
  }
  assert.equal(DAY_NAMES.length, 7);
  assert.equal(DAY_NAMES[4], '周四');
  assert.equal(describeDays([]), '仅一次');
  assert.equal(describeDays([1, 2, 3, 4, 5]), '工作日');
  assert.equal(describeDays([0, 6]), '周末');
  assert.equal(describeDays([0, 1, 2, 3, 4, 5, 6]), '每天');
  assert.equal(describeDays([4]), '周四');
  assert.equal(describeDays([4, 5]), '周四、周五');
  assert.equal(describeDays([0, 4]), '周四、周日');
});

test('闹钟增删改查：默认值、标签清洗、按时间与标签排序、改时间清空触发记录、停用与删除清理贪睡', (t) => {
  const store = openStore(t, tmpDir(t));
  const a = createAlarm(store, { time: '7:30', label: '  起床  ', days: [5, 1, 5], sound: true });
  assert.match(a.id, /^[0-9a-f]{8}-[0-9a-f-]{27}$/);
  assert.equal(a.time, '07:30');
  assert.equal(a.label, '起床');
  assert.deepEqual(a.days, [1, 5]);
  assert.equal(a.enabled, true);
  assert.equal(a.sound, true);
  assert.equal(a.lastFiredKey, '');
  const b = createAlarm(store, { time: '06:00', label: '   ' });
  assert.equal(b.label, '闹钟', '空标签回退默认名');
  assert.deepEqual(b.days, []);
  assert.equal(b.enabled, true);
  assert.equal(b.sound, false);
  const c = createAlarm(store, { time: '06:00', label: '喝水' });
  const d = createAlarm(store, { time: '22:00', label: '睡觉', enabled: false });
  assert.throws(() => createAlarm(store, { time: '25:00' }), (e) => e.code === 'VALIDATION');

  assert.deepEqual(listAlarms(store).map((x) => `${x.time}|${x.label}`), ['06:00|喝水', '06:00|闹钟', '07:30|起床', '22:00|睡觉']);
  assert.equal(getAlarm(store, a.id).label, '起床');
  assert.throws(() => getAlarm(store, 'alarm-missing'), (e) => e.code === 'NOT_FOUND');

  // 触发后修改时间应清空 lastFiredKey；修改标签不影响
  store.transaction((tx) => tx.put('alarms', { ...tx.get('alarms', a.id), lastFiredKey: '2026-12-17T07:30' }));
  const renamed = updateAlarm(store, a.id, { label: '早起' });
  assert.equal(renamed.label, '早起');
  assert.equal(renamed.lastFiredKey, '2026-12-17T07:30', '只改标签不清空触发记录');
  const moved = updateAlarm(store, a.id, { time: '08:15' });
  assert.equal(moved.time, '08:15');
  assert.equal(moved.lastFiredKey, '', '改时间后重新武装');
  assert.throws(() => updateAlarm(store, a.id, { time: '9:99' }), (e) => e.code === 'VALIDATION');
  assert.throws(() => updateAlarm(store, 'alarm-missing', { label: 'x' }), (e) => e.code === 'NOT_FOUND');

  // 停用 + 贪睡清理
  snoozeAlarm(store, c.id, 5, THU());
  assert.ok(snoozesOf(store)[c.id]);
  const off = toggleAlarm(store, c.id);
  assert.equal(off.enabled, false);
  assert.equal(snoozesOf(store)[c.id], undefined, '停用闹钟时清除贪睡');
  const on = toggleAlarm(store, c.id);
  assert.equal(on.enabled, true);
  snoozeAlarm(store, c.id, 10, THU());
  const del = deleteAlarm(store, c.id);
  assert.deepEqual(del, { deleted: true, id: c.id });
  assert.equal(listAlarms(store).some((x) => x.id === c.id), false);
  assert.equal(snoozesOf(store)[c.id], undefined);
  assert.throws(() => deleteAlarm(store, c.id), (e) => e.code === 'NOT_FOUND');

  // 持久化
  const idsBefore = listAlarms(store).map((x) => x.id);
  store.close();
  const reopened = openStore(t, store.home);
  assert.deepEqual(listAlarms(reopened).map((x) => x.id), idsBefore);
});

test('到期判定：精确到分钟、按星期过滤、停用/已触发/已删除不响；nextOccurrence 返回严格未来的时刻', () => {
  const base = { id: 'alarm-x', time: '07:30', label: 'x', days: [], enabled: true, sound: false, lastFiredKey: '', deletedAt: null };
  const now = THU();
  assert.equal(isAlarmDue(base, now), true);
  assert.equal(isAlarmDue(base, at(7, 29)), false, '提前一分钟不响');
  assert.equal(isAlarmDue(base, at(7, 31)), false, '过了一分钟不补响（由 checkDue 的贪睡补响负责）');
  assert.equal(isAlarmDue({ ...base, lastFiredKey: alarmKey(now, base) }, now), false, '同一分钟只响一次');
  assert.equal(isAlarmDue({ ...base, enabled: false }, now), false);
  assert.equal(isAlarmDue({ ...base, deletedAt: '2026-12-17T00:00:00.000Z' }, now), false);
  assert.equal(isAlarmDue({ ...base, days: [4] }, now), true, 'days 包含周四');
  assert.equal(isAlarmDue({ ...base, days: [1, 2, 3, 5] }, now), false, 'days 不含周四');
  assert.equal(isAlarmDue({ ...base, time: 'bad' }, now), false);
  assert.equal(alarmKey(now, base), `${localDateKey(now)}T07:30`);
  assert.equal(localTimeKey(now), '07:30');

  // nextOccurrence
  const morning = at(7, 0);
  const n1 = nextOccurrence({ ...base, time: '08:00' }, morning);
  assert.equal(n1.getTime(), at(8, 0).getTime(), '今天稍后');
  const n2 = nextOccurrence(base, THU()); // 当前 07:30，时刻正好等于现在 → 跳到下一次
  assert.ok(n2.getTime() > now.getTime());
  const n3 = nextOccurrence({ ...base, time: '07:30', days: [4] }, THU());
  assert.equal(n3.getTime(), new Date(2026, 11, 24, 7, 30).getTime(), '每周四 07:30 的下一次是下周四');
  const n4 = nextOccurrence({ ...base, time: '07:30', enabled: false }, morning);
  assert.equal(n4, null);
  const n5 = nextOccurrence({ ...base, time: '07:30', lastFiredKey: alarmKey(at(7, 30), base) }, at(7, 20));
  assert.notEqual(n5, null);
  assert.ok(n5.getTime() > at(7, 20).getTime());
  assert.ok(nextOccurrence({ ...base, days: [1] }, THU()).getDay() === 1, '只在周一触发');
  assert.equal(nextOccurrence({ ...base, time: '07:30', deletedAt: '2026-12-17T00:00:00.000Z' }, morning), null);
});

test('checkDueAlarms：按时间触发并推进 lastFiredKey、同一分钟/重启不重复、跨周再次触发、多闹钟同时到期全部返回', (t) => {
  const home = tmpDir(t);
  let store = openStore(t, home);
  const once = createAlarm(store, { time: '07:30', label: '一次' });
  const thu = createAlarm(store, { time: '07:30', label: '周四', days: [4] });
  const fri = createAlarm(store, { time: '07:30', label: '周五', days: [5] });
  const off = createAlarm(store, { time: '07:30', label: '停用', enabled: false });
  const later = createAlarm(store, { time: '09:00', label: '稍后' });

  const fired = checkDueAlarms(store, THU());
  assert.deepEqual(fired.map((f) => f.alarm.id).sort(), [once.id, thu.id].sort());
  assert.ok(fired.every((f) => f.reason === 'schedule'));
  assert.ok(fired.every((f) => f.key === '2026-12-17T07:30'));
  assert.equal(getAlarm(store, once.id).lastFiredKey, '2026-12-17T07:30');
  assert.equal(getAlarm(store, thu.id).lastFiredKey, '2026-12-17T07:30');
  assert.equal(getAlarm(store, fri.id).lastFiredKey, '', '不在当天星期列表里的不动');
  assert.equal(getAlarm(store, off.id).lastFiredKey, '');
  assert.equal(getAlarm(store, later.id).lastFiredKey, '');
  assert.deepEqual(checkDueAlarms(store, THU()), [], '同一分钟第二次检查不再触发');
  assert.deepEqual(checkDueAlarms(store, at(7, 30, 59)), [], '同一分钟内多次轮询不重复');
  assert.deepEqual(checkDueAlarms(store, at(7, 31)), [], '过了整分钟不再补触发普通闹钟');
  assert.deepEqual(checkDueAlarms(store, at(9, 0)).map((f) => f.alarm.id), [later.id]);

  // 模拟重启：重新打开同一 home，同一分钟不再触发；下周四再次触发
  store.close();
  store = Store.open({ home });
  assert.deepEqual(checkDueAlarms(store, THU()), [], '重启后同一分钟不重复触发');
  const nextWeek = new Date(2026, 11, 24, 7, 30, 0, 0);
  assert.equal(nextWeek.getDay(), 4);
  const again = checkDueAlarms(store, nextWeek);
  assert.deepEqual(again.map((f) => f.alarm.id).sort(), [once.id, thu.id].sort());
  assert.ok(again.every((f) => f.key === '2026-12-24T07:30'));
  const friday = new Date(2026, 11, 18, 7, 30, 0, 0);
  assert.deepEqual(checkDueAlarms(store, friday).map((f) => f.alarm.id).sort(), [once.id, fri.id].sort());
});

test('贪睡：默认 5 分钟、校验范围、到期优先按贪睡键触发、触发后清除且只响一次、重启后仍会补响', (t) => {
  const home = tmpDir(t);
  let store = openStore(t, home);
  const alarm = createAlarm(store, { time: '22:00', label: '晚间' });
  assert.equal(SNOOZE_MINUTES, 5);
  const now = THU(); // 07:30，与 22:00 不冲突
  const s = snoozeAlarm(store, alarm.id, undefined, now);
  assert.equal(s.minutes, 5);
  assert.equal(s.id, alarm.id);
  assert.equal(s.snoozedUntil, new Date(now.getTime() + 5 * 60 * 1000).toISOString());
  assert.equal(snoozesOf(store)[alarm.id], s.snoozedUntil);
  for (const bad of [0, -5, 25 * 60 + 1, NaN, '5']) {
    assert.throws(() => snoozeAlarm(store, alarm.id, bad, now), (e) => e.code === 'VALIDATION', `非法贪睡分钟：${bad}`);
  }
  assert.throws(() => snoozeAlarm(store, 'alarm-missing', 5, now), (e) => e.code === 'NOT_FOUND');

  assert.deepEqual(checkDueAlarms(store, new Date(now.getTime() + 4 * 60 * 1000)), [], '贪睡 4 分钟时未到点');
  assert.equal(snoozesOf(store)[alarm.id], s.snoozedUntil, '未到点保留贪睡记录');

  // 模拟进程重启后再到点
  store.close();
  store = Store.open({ home });
  const dueAt = new Date(now.getTime() + 5 * 60 * 1000);
  const fired = checkDueAlarms(store, dueAt);
  assert.equal(fired.length, 1);
  assert.equal(fired[0].alarm.id, alarm.id);
  assert.equal(fired[0].reason, 'snooze');
  assert.equal(fired[0].key, `snooze:${alarm.id}:${s.snoozedUntil}`);
  assert.equal(getAlarm(store, alarm.id).lastFiredKey, `snooze:${alarm.id}:${s.snoozedUntil}`);
  assert.equal(snoozesOf(store)[alarm.id], undefined, '触发后贪睡记录被清除');
  assert.deepEqual(checkDueAlarms(store, new Date(now.getTime() + 6 * 60 * 1000)), [], '重启/再次检查不重复触发贪睡');

  // 再次贪睡可再次触发
  const s2 = snoozeAlarm(store, alarm.id, 10, dueAt);
  const fired2 = checkDueAlarms(store, new Date(dueAt.getTime() + 10 * 60 * 1000));
  assert.equal(fired2.length, 1);
  assert.equal(fired2[0].key, `snooze:${alarm.id}:${s2.snoozedUntil}`);

  // 清除贪睡
  snoozeAlarm(store, alarm.id, 15, dueAt);
  assert.equal(clearSnooze(store, alarm.id), true);
  assert.equal(clearSnooze(store, alarm.id), false, '重复清除返回 false');
  assert.deepEqual(checkDueAlarms(store, new Date(dueAt.getTime() + 20 * 60 * 1000)), []);

  // 贪睡期间若普通到点也会触发普通闹钟（不同时间点，这里单独验证）
  const early = createAlarm(store, { time: '07:30', label: '早晨' });
  // 先让它在 07:30 响一次，然后贪睡，再跨到下一分钟验证不会重复
  const first = checkDueAlarms(store, THU());
  assert.deepEqual(first.map((f) => f.alarm.id), [early.id]);
  snoozeAlarm(store, early.id, 5, THU());
  const again = checkDueAlarms(store, at(7, 35));
  assert.deepEqual(again.map((f) => f.reason), ['snooze']);
  assert.equal(again[0].alarm.id, early.id);
});

test('停用闹钟不参与贪睡触发；pruneSnoozes 清理已不存在/已停用闹钟的残留；通知能力如实声明仅终端提醒', (t) => {
  const store = openStore(t, tmpDir(t));
  const a = createAlarm(store, { time: '22:00', label: 'A' });
  const b = createAlarm(store, { time: '22:30', label: 'B' });
  const now = THU();
  snoozeAlarm(store, a.id, 5, now);
  snoozeAlarm(store, b.id, 5, now);
  updateAlarm(store, b.id, { enabled: false });
  assert.equal(snoozesOf(store)[b.id], undefined, '停用会立即清除该闹钟贪睡');
  // 人为植入残留（例如旧数据/其他路径写入）
  store.transaction((tx) => {
    const meta = tx.get('meta', 'meta') || {};
    return tx.put('meta', { ...meta, alarmSnoozes: { [a.id]: snoozesOf(store)[a.id], 'alarm-ghost': new Date(now.getTime() + 60000).toISOString(), [b.id]: new Date(now.getTime() + 60000).toISOString() } });
  });
  assert.equal(pruneSnoozes(store), true);
  const cleaned = snoozesOf(store);
  assert.ok(cleaned[a.id], '有效闹钟的贪睡保留');
  assert.equal(cleaned['alarm-ghost'], undefined, '不存在闹钟的残留被清理');
  assert.equal(cleaned[b.id], undefined, '停用闹钟的残留被清理');
  assert.equal(pruneSnoozes(store), false, '无变化时返回 false');

  // 已停用闹钟即使残留贪睡也不会在 checkDueAlarms 中触发
  store.transaction((tx) => {
    const meta = tx.get('meta', 'meta') || {};
    return tx.put('meta', { ...meta, alarmSnoozes: { [b.id]: new Date(now.getTime() - 1000).toISOString() } });
  });
  assert.deepEqual(checkDueAlarms(store, now), []);

  const sup = alarmNotificationSupport();
  assert.equal(sup.system, false);
  assert.equal(sup.terminal, true);
  assert.match(sup.label, /终端/);
});
