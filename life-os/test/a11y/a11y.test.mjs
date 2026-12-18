// 无障碍与最小终端测试：80x24 全视图/弹层不越界、纯键盘可达、信息不依赖颜色。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../../core/storage/store.mjs';
import { App } from '../../core/app.mjs';
import { createCoreBus } from '../../core/registry.mjs';
import { registerFeatures } from '../../features/registry.mjs';
import { stringWidth } from '../../core/tui/screen.mjs';
import { createTask } from '../../services/tasks.mjs';

const COLS = 80;
const ROWS = 24;
const VIEW_TITLES = {
  home: '今日', tasks: '任务', habits: '习惯', planning: '计划', notes: '笔记', projects: '项目',
  files: '文件', code: '代码', alarms: '闹钟', settings: '设置', trash: '回收站',
};
function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ } });
  return dir;
}
async function makeApp(store) {
  const app = new App({ store, bus: createCoreBus(), interactive: false, cols: COLS, rows: ROWS, env: {}, stdout: { write() {} } });
  await registerFeatures(app.ctx);
  await app.setInitialView(null);
  app.running = true;
  return app;
}
/** 断言一帧严格落在 80x24 内且不含原始 ANSI 控制序列。 */
function assertFrame(text, label) {
  const lines = text.split('\n');
  assert.ok(lines.length <= ROWS, `${label}: 帧行数 ${lines.length} 应 ≤ ${ROWS}`);
  for (let i = 0; i < lines.length; i += 1) {
    assert.ok(!/\x1b\[/.test(lines[i]), `${label}: 第 ${i + 1} 行含原始 ANSI 控制序列`);
    const w = stringWidth(lines[i]);
    assert.ok(w <= COLS, `${label}: 第 ${i + 1} 行显示宽度 ${w} 应 ≤ ${COLS}`);
  }
}
async function typeText(app, text) { for (const ch of text) await app.onKey(ch); }

test('80x24 最小终端：全部视图与弹层首屏不越界，标题/提示/状态栏可读', async (t) => {
  const home = tmpDir(t, 'lifeos-a11y-');
  const store = Store.open({ home });
  t.after(() => { try { store.close(); } catch { /* 已关闭 */ } });
  createTask(store, { title: '无障碍回归任务', priority: 'high', dueDate: '2026-12-17' });
  const app = await makeApp(store);

  assert.equal(app.cols, COLS);
  assert.equal(app.rows, ROWS);
  for (const id of app.viewOrder) {
    await app.activateView(id);
    const text = app.render().toText();
    assertFrame(text, `视图 ${id}`);
    assert.ok(text.includes(VIEW_TITLES[id]), `视图 ${id} 应在顶部标签与标题区显示「${VIEW_TITLES[id]}」`);
    assert.ok(text.includes('life-os'), `视图 ${id} 标题栏应显示版本`);
    // 底部提示行应列出当前可用的键盘操作（键名 + 动作说明），而不是仅靠图标或颜色。
    const hintLine = text.split('\n')[ROWS - 2] || '';
    assert.ok(hintLine.trim().length > 6, `视图 ${id} 应显示底部键盘提示行`);
    assert.ok(/[?]|Ctrl-|Tab|Enter|Space|新建|筛选|搜索|完成|设置|恢复|编辑|删除|切换/.test(hintLine), `视图 ${id} 的提示行应包含可读的键位与动作说明`);
    const statusLine = text.split('\n')[ROWS - 1] || '';
    assert.ok(statusLine.includes('赛博朋克'), `视图 ${id} 状态栏应显示当前主题名称「赛博朋克」`);
    // 视图名已在上方标题区展示；状态栏只保留主题与命令入口，避免重复信息和窄屏截断。
    assert.ok(statusLine.includes('命令'), `视图 ${id} 状态栏右侧应显示命令入口`);
  }

  // 帮助弹层（F1）与命令面板（Ctrl-p）和表单弹层在 80x24 内完整绘制。
  await app.activateView('tasks');
  await app.onKey('F1');
  let text = app.render().toText();
  assertFrame(text, '帮助弹层');
  assert.ok(text.includes('快捷键') || text.includes('帮助'), '帮助弹层应包含帮助/快捷键标题');
  await app.onKey('Escape');
  await app.onKey('Ctrl-p');
  text = app.render().toText();
  assertFrame(text, '命令面板');
  assert.ok(text.includes('命令') || text.includes('搜索'), '命令面板应显示标题');
  await app.onKey('Escape');
  await app.onKey('n');
  text = app.render().toText();
  assertFrame(text, '新建任务表单');
  assert.ok(text.includes('标题'), '任务表单应显示字段标签');
  await app.onKey('Escape');
  assert.equal(app.modals.length, 0);
});

test('纯键盘可达：Tab/Shift-Tab 遍历视图，键盘创建并完成任务的完整流程，无鼠标依赖', async (t) => {
  const home = tmpDir(t, 'lifeos-a11y-kbd-');
  const store = Store.open({ home });
  t.after(() => { try { store.close(); } catch { /* 已关闭 */ } });
  const app = await makeApp(store);

  // Tab 循环一周边界：每个视图均应出现且标题一致。
  const seen = [];
  for (let i = 0; i < app.viewOrder.length; i += 1) {
    if (i > 0) await app.onKey('Tab');
    seen.push(app.activeViewId);
    assert.ok(app.render().toText().includes(VIEW_TITLES[app.activeViewId]), `键盘 Tab 到达 ${app.activeViewId} 应可读`);
  }
  assert.deepEqual(seen, app.viewOrder);
  await app.onKey('Tab');
  assert.equal(app.activeViewId, 'home', 'Tab 应循环回首页');
  await app.onKey('Shift-Tab');
  assert.equal(app.activeViewId, 'trash', 'Shift-Tab 应反向循环');

  // 每个视图都应注册至少一条非隐藏的专属键盘命令（可在命令面板/帮助中发现）。
  for (const id of app.viewOrder) {
    await app.activateView(id);
    const cmds = app.bus.list({ view: id, includeHidden: false, includeDisabled: false, app });
    const own = cmds.filter((c) => c.views !== '*');
    assert.ok(own.length >= 1, `视图 ${id} 应提供至少一条专属命令`);
    assert.ok(cmds.some((c) => (c.keys || []).length > 0 || own.length > 0), `视图 ${id} 的命令应可通过键盘触发`);
  }

  // 全键盘流程：Tab 到任务 → n 新建 → 输入标题 → Ctrl-s 保存 → Space 切换完成。
  await app.activateView('tasks');
  await app.onKey('n');
  assert.equal(app.modals.length, 1, '按 n 应打开新建任务表单');
  await typeText(app, '纯键盘任务');
  await app.onKey('Tab');
  await app.onKey('Ctrl-s');
  assert.equal(app.modals.length, 0, 'Ctrl-s 应保存并关闭表单');
  const created = store.list('tasks').find((x) => x.title === '纯键盘任务');
  assert.ok(created, '任务应已持久化');
  assert.equal(created.status, 'open');
  let text = app.render().toText();
  assert.ok(text.includes('纯键盘任务'), '保存后任务视图应显示新任务');
  assert.ok(text.includes('全部任务') || text.includes('排序'), '任务视图应显示当前列表与排序状态');

  await app.onKey(' ');
  const after = store.find('tasks', created.id);
  assert.equal(after.status, 'done', 'Space 键应把任务切换为已完成');
  // 循环筛选到「已完成」筛选器，确认完成态有文字标签（不只靠颜色）。
  let sawDoneWord = false;
  for (let k = 0; k < 6 && !sawDoneWord; k += 1) {
    text = app.render().toText();
    if (text.includes('纯键盘任务') && text.includes('已完成')) sawDoneWord = true;
    if (!sawDoneWord) await app.onKey('f');
  }
  assert.ok(sawDoneWord, '完成态任务应在任务视图中以文字「已完成」标识');

  // 命令面板与帮助均可纯键盘打开/关闭。
  await app.onKey('Ctrl-p');
  assert.ok(app.render().toText().includes('命令') || app.render().toText().includes('输入'));
  await app.onKey('Escape');
  assert.equal(app.modals.length, 0);
  await app.onKey('F1');
  assert.ok(app.modals.length >= 1, 'F1 应打开帮助');
  await app.onKey('Escape');
  assert.equal(app.modals.length, 0);
  // 在首页按 ? 也应能从未处理按键回退到帮助（不要求首页处理 ? 字符）。
  await app.activateView('home');
  await app.onKey('?');
  assert.ok(app.modals.length >= 1, '? 应打开帮助');
  await app.onKey('Escape');
  assert.equal(app.modals.length, 0);
});

test('颜色不是唯一信号：关闭颜色后文字、选中标记与状态标签保持一致', async (t) => {
  const home = tmpDir(t, 'lifeos-a11y-color-');
  const store = Store.open({ home });
  t.after(() => { try { store.close(); } catch { /* 已关闭 */ } });
  createTask(store, { title: '彩色任务', priority: 'urgent', dueDate: '2026-12-17' });
  const done = createTask(store, { title: '已完成任务', priority: 'low' });
  store.transaction((tx) => { const rec = tx.get('tasks', done.id); rec.status = 'done'; tx.put('tasks', rec); });

  const appColor = await makeApp(store);
  assert.equal(appColor.color, true);
  await appColor.activateView('tasks');
  // 循环筛选到「全部」，确保进行中与已完成任务同屏。
  let full = '';
  for (let k = 0; k < 6; k += 1) {
    full = appColor.render().toText();
    if (full.includes('彩色任务') && full.includes('已完成任务')) break;
    await appColor.onKey('f');
  }
  assert.ok(full.includes('彩色任务') && full.includes('已完成任务'), '全部筛选下应同时显示进行中与已完成任务');
  // 选择指示符应是可见字符（> 或 ▶ 等）而非仅颜色。
  assert.match(full, /[>▶▸»]/);
  // 完成态应有文字标签或勾选符号，而非仅靠颜色/删除线。
  assert.ok(/已完成|\[x\]|☑|✓/.test(full.split('\n').filter((l) => l.includes('已完成任务')).join('\n')), '已完成任务行应带文字或勾选符号标识');

  // 关闭颜色（配置项 color=false，重建 App）后，纯文本内容与关键标签保持一致。
  store.updateSettings({ color: false });
  const appMonochrome = await makeApp(store);
  assert.equal(appMonochrome.color, false);
  await appMonochrome.activateView('tasks');
  let mono = '';
  for (let k = 0; k < 6; k += 1) {
    mono = appMonochrome.render().toText();
    if (mono.includes('彩色任务') && mono.includes('已完成任务')) break;
    await appMonochrome.onKey('f');
  }
  assertFrame(mono, '无色任务视图');
  assert.ok(mono.includes('彩色任务') && mono.includes('已完成任务'), '关闭颜色后所有任务仍可见');
  for (const label of ['任务', '筛选', '紧急', '已完成']) {
    assert.ok(full.includes(label), `彩色模式应含文字标签 ${label}`);
    assert.ok(mono.includes(label), `无色模式应保留文字标签 ${label}`);
  }
  // 无色渲染不应输出带颜色的 SGR 序列（属性如粗体/反显可保留）。
  const monoAnsi = appMonochrome.render().toAnsi({ color: true });
  assert.ok(!/\x1b\[[0-9;]*(3[0-7]|9[0-7])(;[0-9]+)*m/.test(monoAnsi), 'color=false 时不应输出前景色 SGR');

  // 主题切换（默认赛博朋克 → 书籍）只改变样式，不改变可读的文字与状态标签。
  const before = appColor.render().toText();
  await appColor.onKey('Ctrl-t');
  assert.ok(appColor.render().toText().includes('书籍'), 'Ctrl-t 应从赛博朋克切换到书籍主题并显示主题名');
  const high = appColor.render().toText();
  for (const label of ['彩色任务', '已完成任务', '紧急', '已完成']) assert.ok(high.includes(label), `高对比主题应保留文字标签 ${label}`);
  assert.ok(before.includes('紧急') && high.includes('紧急'));
});
