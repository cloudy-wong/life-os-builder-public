// features-a 交互层测试：通过无头 App 的 onKey/render 驱动真实命令总线和视图，验证键盘流程与持久化。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWithClock, headlessApp, screenText, typeText, press, lastNotice, at } from './_helpers.mjs';
import { createTask } from '../../services/tasks.mjs';
import { createHabit } from '../../services/habits.mjs';
import { createPlan, addTimeBlock } from '../../services/planning.mjs';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-app-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ } });
  return dir;
}

test('启动进入今日主屏，Tab / Shift-Tab 在全部视图间循环，? 帮助、Ctrl-p 命令面板、Ctrl-t 主题切换', async (t) => {
  const home = tmp(t);
  const { store } = openWithClock(home);
  t.after(() => store.close());
  const app = await headlessApp(store);
  assert.equal(app.activeViewId, 'home');
  const expectedViews = [
    ['home', '今日'], ['tasks', '任务'], ['habits', '习惯'], ['planning', '计划'], ['notes', '笔记'], ['projects', '项目'],
    ['files', '文件'], ['code', '代码'], ['alarms', '闹钟'], ['settings', '设置'], ['trash', '回收站'],
  ];
  assert.deepEqual(app.viewOrder, expectedViews.map(([id]) => id));
  let text = screenText(app);
  assert.match(text, /今日概览/);
  for (const [, label] of expectedViews) assert.ok(text.includes(label), `顶部应显示视图标签 ${label}`);

  // Tab 依次经过全部已注册视图并回到今日
  for (let i = 1; i < expectedViews.length; i += 1) {
    await press(app, 'Tab');
    assert.equal(app.activeViewId, expectedViews[i][0]);
    assert.ok(screenText(app).includes(expectedViews[i][1]), `视图 ${expectedViews[i][0]} 应渲染出标题`);
  }
  await press(app, 'Tab');
  assert.equal(app.activeViewId, 'home');
  await press(app, 'Shift-Tab');
  assert.equal(app.activeViewId, 'trash');
  for (let i = expectedViews.length - 2; i >= 2; i -= 1) {
    await press(app, 'Shift-Tab');
    assert.equal(app.activeViewId, expectedViews[i][0]);
  }

  // 帮助
  await press(app, '?');
  assert.equal(app.modals.length, 1);
  assert.match(screenText(app), /帮助/);
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);

  // 命令面板
  await press(app, 'Ctrl-p');
  assert.equal(app.modals.length, 1);
  assert.match(screenText(app), /命令/);
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);

  // 主题切换：默认赛博朋克，循环到下一个主题并持久化到 settings
  assert.equal(app.themeName, 'cyberpunk');
  await press(app, 'Ctrl-t');
  assert.equal(app.themeName, 'book');
  assert.equal(store.settings().theme, app.themeName);
  await press(app, 'Ctrl-t');
  assert.equal(app.themeName, 'fashion');
  assert.equal(store.settings().theme, 'fashion');

  // 退出请求：interactive=false 时 Ctrl-q 仅置退出标志，不杀进程
  await press(app, 'Ctrl-q');
  assert.ok(app.exitRequested === true || app.shouldExit === true || app.exitCode !== undefined || app.stopped === true || app.running === false);
  assert.deepEqual(app.errorLog || [], []);
});

test('任务视图键盘流程：n 新建 → 列表可见 → Space 切换完成 → f 切筛选 → 再切回', async (t) => {
  const home = tmp(t);
  const { store } = openWithClock(home);
  t.after(() => store.close());
  const app = await headlessApp(store);
  await press(app, 'Tab');
  assert.equal(app.activeViewId, 'tasks');

  await press(app, 'n');
  assert.equal(app.modals.length, 1);
  assert.match(screenText(app), /新建任务/);
  await typeText(app, '买牛奶');
  await press(app, 'Ctrl-s');
  assert.equal(app.modals.length, 0);
  assert.match(lastNotice(app).message, /已新建任务/);
  assert.match(lastNotice(app).message, /买牛奶/);
  let tasks = store.list('tasks').filter((x) => !x.deletedAt);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, '买牛奶');
  assert.equal(tasks[0].status, 'open');
  let text = screenText(app);
  assert.ok(text.includes('买牛奶'), '新建后任务应出现在列表中');

  // 空格：切换完成
  await press(app, 'Space');
  tasks = store.list('tasks').filter((x) => !x.deletedAt);
  assert.equal(tasks[0].status, 'done');
  assert.equal(typeof tasks[0].completedAt, 'string');
  const view = app.views.get('tasks');
  assert.ok(view, '应能取得任务视图实例');

  // 按 f 循环筛选；默认 open，按 3 次到达 done
  await press(app, 'f', 'f', 'f');
  assert.equal(view.filter, 'done');
  text = screenText(app);
  assert.ok(text.includes('买牛奶'), 'done 筛选下应显示已完成的任务');
  assert.match(text, /已完成/);

  // 在 done 筛选下再按 Space：恢复为 open
  await press(app, 'Space');
  tasks = store.list('tasks').filter((x) => !x.deletedAt);
  assert.equal(tasks[0].status, 'open');
  assert.equal(tasks[0].completedAt, null);

  // 继续 f：all → open
  await press(app, 'f');
  assert.equal(view.filter, 'all');
  await press(app, 'f');
  assert.equal(view.filter, 'open');
  assert.ok(screenText(app).includes('买牛奶'));

  // 打开详情：Enter → 详情弹窗 → Esc 关闭
  await press(app, 'Enter');
  assert.equal(app.modals.length, 1);
  assert.match(screenText(app), /买牛奶/);
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);

  assert.deepEqual(app.errorLog || [], []);
});

test('习惯视图键盘流程：n 新建 → Space 今日打卡 → x 跳过需填原因 → u 撤销最近打卡', async (t) => {
  const home = tmp(t);
  const { store } = openWithClock(home);
  t.after(() => store.close());
  const app = await headlessApp(store);
  await press(app, 'Tab', 'Tab');
  assert.equal(app.activeViewId, 'habits');

  await press(app, 'n');
  assert.match(screenText(app), /新建习惯/);
  await typeText(app, '每天喝水');
  await press(app, 'Ctrl-s');
  assert.equal(app.modals.length, 0);
  assert.match(lastNotice(app).message, /已新建习惯/);
  let habits = store.list('habits').filter((h) => !h.deletedAt);
  assert.equal(habits.length, 1);
  assert.equal(habits[0].name, '每天喝水');
  assert.ok(screenText(app).includes('每天喝水'));

  // 今日打卡
  await press(app, 'Space');
  let entries = store.list('habitEntries').filter((e) => e.habitId === habits[0].id);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, 'done');
  assert.equal(entries[0].date, '2026-03-02');
  let text = screenText(app);
  assert.ok(text.includes('每天喝水'));
  assert.match(text, /已打卡/);

  // 跳过：表单初始焦点在原因，直接输入即进入备注
  await press(app, 'x');
  assert.equal(app.modals.length, 1);
  assert.match(screenText(app), /跳过习惯/);
  await typeText(app, '感冒');
  await press(app, 'Ctrl-s');
  assert.equal(app.modals.length, 0);
  entries = store.list('habitEntries').filter((e) => e.habitId === habits[0].id);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, 'skipped');
  assert.equal(entries[0].note, '感冒');
  assert.match(lastNotice(app).message, /已跳过/);

  // 跳过不算打卡：u 没有可撤销的打卡记录
  await press(app, 'u');
  assert.match(lastNotice(app).message, /没有可撤销的打卡记录/);
  entries = store.list('habitEntries').filter((e) => e.habitId === habits[0].id);
  assert.equal(entries[0].status, 'skipped');

  // 再次打卡覆盖跳过，然后 u 撤销
  await press(app, 'Space');
  entries = store.list('habitEntries').filter((e) => e.habitId === habits[0].id);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, 'done');
  await press(app, 'u');
  assert.match(lastNotice(app).message, /已撤销/);
  entries = store.list('habitEntries').filter((e) => e.habitId === habits[0].id);
  assert.equal(entries.length, 0);

  assert.deepEqual(app.errorLog || [], []);
});

test('计划与目标视图：新建今日计划 → 详情内添加时间块 → 完成 → 切周期；切到目标模式新建、推进进度、完成', async (t) => {
  const home = tmp(t);
  const { store } = openWithClock(home);
  t.after(() => store.close());
  const app = await headlessApp(store);
  await press(app, 'Tab', 'Tab', 'Tab');
  assert.equal(app.activeViewId, 'planning');
  const view = app.views.get('planning');
  assert.equal(view.mode, 'plans');
  assert.equal(view.period, 'day');

  // 新建今日计划
  await press(app, 'n');
  assert.ok(screenText(app).includes('计划'));
  await typeText(app, '今日专注');
  await press(app, 'Ctrl-s');
  assert.equal(app.modals.length, 0);
  let plans = store.list('plans').filter((p) => !p.deletedAt);
  assert.equal(plans.length, 1);
  assert.equal(plans[0].title, '今日专注');
  assert.equal(plans[0].period, 'day');
  assert.equal(plans[0].date, '2026-03-02');
  assert.ok(screenText(app).includes('今日专注'));

  // Enter 打开计划详情，a 添加时间块（标题输入即保存）
  await press(app, 'Enter');
  assert.equal(app.modals.length, 1);
  assert.match(screenText(app), /计划详情/);
  await press(app, 'a');
  await typeText(app, '写代码');
  await press(app, 'Ctrl-s');
  plans = store.list('plans').filter((p) => !p.deletedAt);
  assert.equal(plans[0].timeBlocks.length, 1);
  assert.equal(plans[0].timeBlocks[0].title, '写代码');
  assert.equal(plans[0].timeBlocks[0].done, false);
  assert.match(screenText(app), /计划详情/);
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);

  // 主视图 Space：整份计划完成（其时间块也完成）
  await press(app, 'Space');
  plans = store.list('plans').filter((p) => !p.deletedAt);
  assert.equal(plans[0].done, true);
  assert.equal(plans[0].timeBlocks[0].done, true);
  assert.equal(plans[0].completedAt ? true : false, true);

  // 周期切换 p：day → week → month → day；[ 回到上一周期
  await press(app, 'p');
  assert.equal(view.period, 'week');
  await press(app, 'p');
  assert.equal(view.period, 'month');
  await press(app, 'p');
  assert.equal(view.period, 'day');
  const before = view.anchorDate;
  await press(app, '[');
  assert.notEqual(view.anchorDate, before);
  await press(app, ']');
  await press(app, '.');

  // 切到目标模式
  await press(app, 'm');
  assert.equal(view.mode, 'goals');
  assert.match(screenText(app), /目标/);

  await press(app, 'n');
  assert.equal(app.modals.length, 1);
  await typeText(app, '读完三本书');
  await press(app, 'Ctrl-s');
  assert.equal(app.modals.length, 0);
  let goals = store.list('goals').filter((g) => !g.deletedAt);
  assert.equal(goals.length, 1);
  assert.equal(goals[0].title, '读完三本书');
  assert.equal(goals[0].status, 'active');
  assert.equal(goals[0].progress, 0);
  assert.ok(screenText(app).includes('读完三本书'));

  // + 推进 10% 进度
  await press(app, '+');
  goals = store.list('goals').filter((g) => !g.deletedAt);
  assert.equal(goals[0].progress, 10);
  assert.ok(isNaN(goals[0].progress) === false);

  // Space 完成目标
  await press(app, 'Space');
  goals = store.list('goals').filter((g) => !g.deletedAt);
  assert.equal(goals[0].status, 'done');
  assert.equal(goals[0].progress, 100);

  // 再按 m 回到计划模式
  await press(app, 'm');
  assert.equal(view.mode, 'plans');
  assert.deepEqual(app.errorLog || [], []);
});

test('今日主屏：展示到期任务/习惯/时间块计数，Space 切换今日任务完成并计入今日完成', async (t) => {
  const home = tmp(t);
  const { store } = openWithClock(home);
  t.after(() => store.close());
  createTask(store, { title: '交房租', dueDate: '2026-03-02', priority: 'urgent' });
  createTask(store, { title: '以后再做', dueDate: '2026-03-05' });
  const h = createHabit(store, { name: '晨间喝水', frequency: 'daily' });
  const p = createPlan(store, { title: '今日专注', period: 'day', anchor: '2026-03-02' });
  addTimeBlock(store, p.id, { title: '写方案', start: '09:00', end: '10:00' });

  const app = await headlessApp(store);
  assert.equal(app.activeViewId, 'home');
  let text = screenText(app);
  assert.match(text, /今日概览/);
  assert.match(text, /2026-03-02/);
  assert.ok(text.includes('交房租'));
  assert.ok(text.includes('晨间喝水'));
  assert.ok(text.includes('写方案'));
  assert.ok(!text.includes('以后再做'), '未到期的普通任务不应出现在今日列表');
  assert.match(text, /今日到期 1/);
  assert.match(text, /已逾期 0/);
  assert.match(text, /今日完成 0/);
  assert.match(text, /今日 1 项/);

  // 首行是今日到期任务（urgent），Space 完成
  await press(app, 'Space');
  const tasks = store.list('tasks').filter((x) => !x.deletedAt);
  const rent = tasks.find((x) => x.title === '交房租');
  assert.equal(rent.status, 'done');
  assert.equal(typeof rent.completedAt, 'string');
  text = screenText(app);
  assert.match(text, /今日完成 1/);
  assert.ok(text.includes('交房租'), '已完成任务在今日主屏的完成区继续可见');
  assert.match(lastNotice(app).message, /已完成/);

  // 不再显示未完成任务头部计数 1
  assert.deepEqual(app.errorLog || [], []);
  assert.equal(store.list('habits').length, 1);
  assert.equal(h.id, store.list('habits')[0].id);
});

test('重启后数据仍在：用同一数据目录重新打开 App，任务/习惯/计划/目标仍可见', async (t) => {
  const home = tmp(t);
  {
    const { store } = openWithClock(home);
    const app = await headlessApp(store);
    await press(app, 'Tab');
    await press(app, 'n');
    await typeText(app, '持久化任务');
    await press(app, 'Ctrl-s');
    await press(app, 'Tab');
    await press(app, 'n');
    await typeText(app, '持久化习惯');
    await press(app, 'Ctrl-s');
    await press(app, 'Tab');
    await press(app, 'n');
    await typeText(app, '持久化计划');
    await press(app, 'Ctrl-s');
    await press(app, 'm');
    await press(app, 'n');
    await typeText(app, '持久化目标');
    await press(app, 'Ctrl-s');
    const stamp = store.now().toISOString();
    store.close();
    assert.ok(stamp);
  }
  const { store: reopened } = openWithClock(home, '2026-03-02');
  t.after(() => reopened.close());
  const app2 = await headlessApp(reopened);
  assert.match(screenText(app2), /今日概览/);
  await press(app2, 'Tab');
  const tasksText = screenText(app2);
  assert.ok(tasksText.includes('持久化任务'));
  await press(app2, 'Tab');
  assert.ok(screenText(app2).includes('持久化习惯'));
  await press(app2, 'Tab');
  assert.ok(screenText(app2).includes('持久化计划'));
  await press(app2, 'm');
  assert.ok(screenText(app2).includes('持久化目标'));
  assert.equal(reopened.list('tasks').filter((x) => !x.deletedAt).length, 1);
  assert.equal(reopened.list('habits').filter((x) => !x.deletedAt).length, 1);
  assert.equal(reopened.list('plans').filter((x) => !x.deletedAt).length, 1);
  assert.equal(reopened.list('goals').filter((x) => !x.deletedAt).length, 1);
  assert.deepEqual(app2.errorLog || [], []);
});

test('顶部菜单直达键 1..9/0/- 覆盖全部 11 个视图，左右方向键跨过全部菜单且边界停住', async (t) => {
  const home = tmp(t);
  const { store } = openWithClock(home);
  t.after(() => store.close());
  const app = await headlessApp(store, { cols: 120, rows: 32 });
  const expected = [
    ['home', '今日'], ['tasks', '任务'], ['habits', '习惯'], ['planning', '计划'], ['notes', '笔记'],
    ['projects', '项目'], ['files', '文件'], ['code', '代码'], ['alarms', '闹钟'], ['settings', '设置'], ['trash', '回收站'],
  ];
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-'];
  assert.equal(keys.length, expected.length);
  assert.deepEqual(app.viewOrder, expected.map(([id]) => id));
  // 重点先覆盖历史故障点：第 8、9、10、11 个菜单。
  for (const i of [7, 8, 9, 10, 0, 6, 1, 2, 3, 4, 5]) {
    await press(app, keys[i]);
    assert.equal(app.activeViewId, expected[i][0], `键 ${keys[i]} 应直达 ${expected[i][1]}`);
  }
  await press(app, '1');
  const bar = screenText(app);
  for (let i = 0; i < expected.length; i += 1) {
    assert.ok(bar.includes(`${keys[i]} ${expected[i][1]}`) || bar.includes(`${keys[i]}${expected[i][1]}`), `菜单应显示快捷键 ${keys[i]} ${expected[i][1]}`);
  }
  // 右方向键逐个前进，穿越第 8 个菜单后仍能到第 9/10/11 个；末端停住不越界。
  for (let i = 1; i < expected.length; i += 1) {
    await press(app, 'Right');
    assert.equal(app.activeViewId, expected[i][0], `Right 应到 ${expected[i][1]}`);
  }
  await press(app, 'Right');
  assert.equal(app.activeViewId, 'trash', '最右端 Right 应停在回收站');
  // 左方向键逐个后退；最左端停住不越界。
  for (let i = expected.length - 2; i >= 0; i -= 1) {
    await press(app, 'Left');
    assert.equal(app.activeViewId, expected[i][0], `Left 应到 ${expected[i][1]}`);
  }
  await press(app, 'Left');
  assert.equal(app.activeViewId, 'home', '最左端 Left 应停在今日');
});
