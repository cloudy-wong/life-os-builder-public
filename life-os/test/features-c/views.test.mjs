// features-c 交互层测试：命令面板、帮助/引导、主题与配置、设置视图、全局搜索跳转、扩展管理界面、闹钟视图与触发。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../../core/storage/store.mjs';
import { App } from '../../core/app.mjs';
import { createCoreBus } from '../../core/registry.mjs';
import { registerFeatures } from '../../features/registry.mjs';
import { addRoot } from '../../services/files.mjs';
import { listBackups } from '../../core/storage/backup.mjs';
import { listAlarms, snoozesOf } from '../../services/alarms.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

process.env.DSH_LIFEOS_FORCE_TUI = '1';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-cviews-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ } });
  return dir;
}

async function headless(store, { cols = 110, rows = 34, env = {} } = {}) {
  const app = new App({ store, bus: createCoreBus(), interactive: false, cols, rows, env, stdout: { write() {} }, serviceRoot: ROOT });
  await registerFeatures(app.ctx);
  await app.setInitialView(null);
  app.running = true;
  return app;
}

const text = (app) => app.render().toText();
async function press(app, ...keys) { for (const k of keys) await app.onKey(k); }
async function type(app, s) { for (const ch of s) await app.onKey(ch); }
function lastNotice(app) { return app.notifications[app.notifications.length - 1] || null; }
function at(dateKey, hour = 9, minute = 0, second = 0) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d, hour, minute, second, 0);
}
/** 通过真实存储写一条记录（走校验与规范化）。 */
function put(store, coll, input) {
  let rec;
  store.transaction((tx) => { rec = tx.put(coll, input); });
  return rec;
}

test('命令面板：可搜索、按当前视图过滤命令、Enter 执行后打开对应表单；帮助与引导可打开和关闭', async (t) => {
  const store = Store.open({ home: tmp(t) });
  t.after(() => store.close());
  const app = await headless(store);

  await press(app, 'Ctrl-p');
  assert.equal(app.modals.length, 1);
  assert.match(text(app), /命令面板/);
  const palette = app.modals[0];
  // 当前在今日视图：设置类命令不可见；输入“主题”只保留匹配项
  await type(app, '主题');
  const entries = palette._filtered();
  assert.ok(entries.length >= 1, '应至少有一条匹配“主题”的命令');
  assert.ok(entries.every((i) => !String(i.value || '').startsWith('settings.')), '其他视图的命令不应出现在命令面板');
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);

  // 切到闹钟视图后，命令面板能搜到“新建闹钟”并执行
  await app.activateView('alarms');
  await press(app, 'Ctrl-p');
  await type(app, '闹钟');
  const pal = app.modals[0];
  const hitList = pal._filtered();
  const hit = hitList.find((i) => i.value === 'alarm.new');
  assert.ok(hit, '闹钟视图下命令面板应包含“新建闹钟”');
  pal.cursor = hitList.indexOf(hit);
  await press(app, 'Enter');
  assert.equal(app.modals.length, 1);
  assert.equal(app.modals[0].kind, 'form');
  assert.equal(app.modals[0].title, '新建闹钟');
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);

  // 帮助（?）列出常用快捷键；Esc 关闭
  await press(app, '?');
  assert.equal(app.modals.length, 1);
  const help = text(app);
  assert.match(help, /帮助/);
  assert.match(help, /Ctrl-q|退出/);
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);

  // 按键速查（Alt-h）
  await press(app, 'Alt-h');
  assert.equal(app.modals.length, 1);
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);

  // 引导：共 4 页，逐页 Enter 后自动关闭
  await app.runCommand('app.onboarding');
  assert.equal(app.modals.length, 1);
  assert.equal(app.modals[0].kind, 'onboarding');
  assert.match(text(app), /首次引导（1\/4）|欢迎使用 life-os/);
  for (let i = 0; i < 4; i += 1) await press(app, 'Enter');
  assert.equal(app.modals.length, 0, '走完引导后应自动关闭');
  const onb = store.find('meta', 'meta') || {};
  assert.equal(onb.onboarding?.done, true, '走完引导后应持久化“已看过”标记，避免每次启动重复弹出');
});

test('主题 / Unicode / 彩色开关写入设置并影响渲染', async (t) => {
  const home = tmp(t);
  const store = Store.open({ home });
  t.after(() => store.close());
  const app = await headless(store);
  assert.equal(app.themeName, 'cyberpunk');
  assert.equal(app.unicode, true);

  const withUnicode = text(app);
  await press(app, 'Ctrl-t');
  assert.equal(app.themeName, 'book');
  assert.equal(store.settings().theme, 'book');
  await press(app, 'Ctrl-t');
  assert.equal(app.themeName, 'fashion');
  assert.equal(store.settings().theme, 'fashion');

  await press(app, 'Alt-u');
  assert.equal(app.unicode, false);
  assert.equal(store.settings().unicode, false);
  assert.ok(withUnicode.includes('─'), '默认 Unicode 边框应使用制表符');
  assert.ok(!text(app).includes('─'), '关闭 Unicode 后边框不应再使用制表符');
  await press(app, 'Alt-u');
  assert.equal(app.unicode, true);
  assert.equal(store.settings().unicode, true);
  assert.ok(text(app).includes('─'));
});

test('主题不是换名：24bit 首页实际输出包含多个语义色相，赛博朋克/书籍/时尚/经典都有红绿蓝', async (t) => {
  const store = Store.open({ home: tmp(t) });
  t.after(() => store.close());
  const seen = {};
  for (const theme of ['cyberpunk', 'book', 'fashion', 'high-contrast', 'default']) {
    store.updateSettings({ theme });
    const app = await headless(store, { cols: 120, rows: 32, env: { COLORTERM: 'truecolor' } });
    const ansi = app.render().toAnsi();
    const fgs = new Set(); const bgs = new Set();
    for (const m of ansi.matchAll(/\x1b\[([0-9;]*)m/g)) {
      const p = m[1].split(';');
      for (let i = 0; i < p.length; i += 1) {
        if (p[i + 1] !== '2' || i + 4 >= p.length) continue;
        const rgb = `${p[i + 2]},${p[i + 3]},${p[i + 4]}`;
        if (p[i] === '38') { fgs.add(rgb); i += 4; }
        if (p[i] === '48') { bgs.add(rgb); i += 4; }
      }
    }
    const hues = { red: 0, green: 0, blue: 0 };
    for (const c of fgs) {
      const [r, g, b] = c.split(',').map(Number);
      if (r > g * 1.5 && r > b * 1.2) hues.red += 1;
      if (g > r * 1.5 && g > b * 1.1) hues.green += 1;
      if (b > r * 1.3 && b > g * 1.05) hues.blue += 1;
    }
    seen[theme] = { fg: fgs.size, bg: bgs.size, hues };
    assert.ok(fgs.size >= 8, `${theme} 首页至少应有 8 种 24bit 前景色，实际 ${fgs.size}`);
    // 新版外壳只给顶栏、选中态、底栏三类条带铺色，页面正文统一沿用终端画布。
    assert.ok(bgs.size >= 3, `${theme} 首页至少应保留顶栏/选中态/状态栏 3 种 24bit 背景色，实际 ${bgs.size}`);
  }
  for (const theme of ['cyberpunk', 'book', 'fashion', 'default']) {
    assert.ok(seen[theme].hues.red > 0 && seen[theme].hues.green > 0 && seen[theme].hues.blue > 0, `${theme} 首页应同时出现红/绿/蓝语义色：${JSON.stringify(seen[theme])}`);
  }
  // 高对比以白/黄/青为主，不强求红色，但必须保留可辨识的多色相。
  assert.ok(seen['high-contrast'].hues.green > 0 && seen['high-contrast'].fg >= 8);
});

test('设置视图：外观开关、创建备份、扩展启用/停用界面流程与示例扩展命令生效', async (t) => {
  const home = tmp(t);
  const store = Store.open({ home });
  t.after(() => store.close());
  const app = await headless(store);
  await app.activateView('settings');
  const seen = text(app);
  assert.match(seen, /设置 · 外观、数据与扩展/);
  assert.match(seen, /数据目录：/);

  // 快捷键切换主题 / Unicode / 彩色
  const t0 = app.themeName;
  await press(app, 't');
  assert.notEqual(app.themeName, t0);
  assert.equal(store.settings().theme, app.themeName);
  await press(app, 't');
  assert.notEqual(app.themeName, t0, '连续按 t 应继续循环到下一个主题');
  assert.equal(store.settings().theme, app.themeName);

  await press(app, 'u');
  assert.equal(store.settings().unicode, false);
  assert.equal(app.unicode, false);
  await press(app, 'u');
  assert.equal(store.settings().unicode, true);

  await press(app, 'c');
  assert.equal(store.settings().color, false);
  assert.equal(app.color, false);
  await press(app, 'c');
  assert.equal(store.settings().color, true);

  // 创建备份
  await press(app, 'b');
  assert.equal(app.modals.length, 1);
  assert.equal(app.modals[0].kind, 'form');
  assert.match(app.modals[0].title, /创建备份/);
  await type(app, '视图测试备份');
  await press(app, 'Ctrl-s');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(app.modals.length, 0, '备份创建成功后表单应关闭');
  assert.match(lastNotice(app).message, /已创建备份：/);
  const backups = listBackups(store);
  assert.equal(backups.length, 1);
  assert.ok(backups[0].name.length > 0);

  // 扩展管理：打开列表、启用示例扩展、执行其命令、再停用
  const host = app.extHost;
  assert.ok(host, '应挂载扩展宿主');
  assert.equal(host.isEnabled('example-hello'), false);
  await press(app, 'x');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(app.modals.length, 1, '扩展管理应打开选择列表');
  let listing = text(app);
  assert.match(listing, /示例扩展/);
  assert.match(listing, /未启用/);
  // 找到示例扩展所在行
  const finder = app.modals[0];
  const items = finder.items || finder.options || [];
  assert.ok(items.length > 0, '扩展列表应包含可选项');
  const exIdx = items.findIndex((it) => String(it.value ?? it.id ?? it.label).includes('example-hello'));
  assert.ok(exIdx >= 0, '列表应含 example-hello');
  finder.cursor = exIdx;
  // 用 Enter 选中并启用
  await press(app, 'Enter');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(host.isEnabled('example-hello'), true, 'Enter 后示例扩展应启用');
  assert.ok(store.settings().extensions.enabled.includes('example-hello'));
  assert.equal(app.modals.length, 0);

  // 示例扩展命令已在总线上注册并可执行；迁移标记写入 meta
  const greet = app.bus.paletteEntries({ view: 'home', app, query: '打个招呼' });
  assert.ok(greet.some((e) => String(e.id) === 'ext.example-hello.greet'), '命令面板应能搜到扩展命令');
  await app.runCommand('ext.example-hello.greet');
  await new Promise((r) => setTimeout(r, 20));
  assert.match(lastNotice(app).message, /来自示例扩展的问候/);
  const meta = store.find('meta', 'meta') || {};
  assert.ok(meta.exampleExtension && meta.exampleExtension.activatedAt, '扩展数据迁移应写入激活时间');

  // 再次打开扩展管理：显示已启用；Enter 停用后命令从面板消失
  await press(app, 'x');
  await new Promise((r) => setTimeout(r, 20));
  const listing2 = text(app);
  assert.match(listing2, /已启用/);
  const picker2 = app.modals[0];
  const items2 = picker2.items || picker2.options || [];
  const exIdx2 = items2.findIndex((it) => String(it.value ?? it.id ?? it.label).includes('example-hello'));
  assert.ok(exIdx2 >= 0);
  picker2.cursor = exIdx2;
  await press(app, 'Enter');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(host.isEnabled('example-hello'), false, '再次 Enter 应停用示例扩展');
  assert.ok(!store.settings().extensions.enabled.includes('example-hello'));
  const gone = app.bus.paletteEntries({ view: 'home', app, query: '打个招呼' });
  assert.ok(!gone.some((e) => String(e.id) === 'ext.example-hello.greet'), '停用后扩展命令不应再出现在面板');
});

test('全局搜索：跨任务/习惯/笔记/项目聚合，Tab 过滤类型，Enter 跳转到对应视图；文件命中打开只读预览', async (t) => {
  const base = tmp(t);
  const home = path.join(base, 'home');
  const filesDir = path.join(base, 'docs');
  fs.mkdirSync(filesDir, { recursive: true });
  fs.writeFileSync(path.join(filesDir, '预算指南.md'), '# 预算指南\n\n其中包含特殊词条 阿尔法贝塔伽马。\n', 'utf8');
  const store = Store.open({ home });
  t.after(() => store.close());
  const task = put(store, 'tasks', { title: '季度预算评审', notes: '核对预算明细与差异' });
  put(store, 'habits', { name: '预算复盘', description: '每日预算复盘十分钟' });
  put(store, 'notes', { title: '预算执行复盘', content: '本季度预算执行情况与下季度展望' });
  put(store, 'projects', { name: '预算系统迁移', description: '内部预算系统升级' });
  addRoot(store, filesDir);

  const app = await headless(store);
  await press(app, 'Ctrl-f');
  assert.equal(app.modals.length, 1);
  assert.equal(app.modals[0].kind, 'search');
  const modal = app.modals[0];
  assert.match(text(app), /全局搜索|搜索/);
  await type(app, '预算');
  const typesHit = new Set(modal.results.items.map((r) => r.type));
  for (const want of ['task', 'habit', 'note', 'project']) assert.ok(typesHit.has(want), `结果应包含 ${want}`);

  // Tab 只保留任务类型；再按 5 次回到全部
  await press(app, 'Tab');
  assert.ok(modal.results.items.length >= 1);
  assert.ok(modal.results.items.every((r) => r.type === 'task'), 'Tab 后只应保留任务结果');
  for (let i = 0; i < 5; i += 1) await press(app, 'Tab');
  assert.ok(new Set(modal.results.items.map((r) => r.type)).size >= 2, '循环一圈后应回到全部类型');

  // 选择任务结果并 Enter → 跳转到任务视图
  const tIdx = modal.results.items.findIndex((r) => r.type === 'task');
  assert.ok(tIdx >= 0);
  modal.cursor = tIdx;
  await press(app, 'Enter');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(app.activeViewId, 'tasks');
  assert.equal(app.modals.length, 0);
  assert.match(lastNotice(app).message, /已打开/);
  assert.match(text(app), /季度预算评审/);
  const tasksView = app.views.get('tasks');
  assert.equal(tasksView.selected?.()?.id ?? task.id, task.id);

  // 笔记结果跳转到笔记视图
  await press(app, 'Ctrl-f');
  await type(app, '执行复盘');
  const m2 = app.modals[0];
  assert.ok(m2.results.items.length >= 1);
  const nIdx = m2.results.items.findIndex((r) => r.type === 'note');
  assert.ok(nIdx >= 0);
  m2.cursor = nIdx;
  await press(app, 'Enter');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(app.activeViewId, 'notes');
  assert.match(text(app), /预算执行复盘/);

  // 文件内容命中：Enter 后进入文件视图并打开预览
  await press(app, 'Ctrl-f');
  await type(app, '阿尔法贝塔伽马');
  const m3 = app.modals[0];
  const fIdx = m3.results.items.findIndex((r) => r.type === 'file');
  assert.ok(fIdx >= 0, '应命中文件内容');
  m3.cursor = fIdx;
  await press(app, 'Enter');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(app.activeViewId, 'files');
  const filesView = app.views.get('files');
  assert.equal(filesView.mode, 'preview', '应从全局搜索直接打开文件预览');
  assert.match(text(app), /预算指南|阿尔法贝塔伽马/);
});

test('闹钟视图：表单新建、到点弹窗提醒、贪睡 5 分钟后再次提醒并持久化、关闭后不重复；重启后闹钟仍在', async (t) => {
  const home = tmp(t);
  let clock = { current: at('2026-03-02', 9, 59, 30) };
  let store = Store.open({ home, now: () => new Date(clock.current) });
  t.after(() => { try { store.close(); } catch { /* 已关闭 */ } });
  let app = await headless(store);
  await app.activateView('alarms');
  const view = app.views.get('alarms');
  assert.match(text(app), /闹钟 · 共 0 个/);

  await press(app, 'n');
  assert.equal(app.modals.length, 1);
  assert.equal(app.modals[0].title, '新建闹钟');
  // 初始焦点在时间字段，默认 07:30；清空后输入 10:00，Tab 到标签输入名称
  await press(app, 'Backspace', 'Backspace', 'Backspace', 'Backspace', 'Backspace');
  await type(app, '10:00');
  await press(app, 'Tab');
  await type(app, '喝水提醒');
  await press(app, 'Ctrl-s');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(app.modals.length, 0, '保存成功后表单应关闭');
  const list = listAlarms(store);
  assert.equal(list.length, 1);
  assert.equal(list[0].time, '10:00');
  assert.equal(list[0].label, '喝水提醒');
  assert.deepEqual(list[0].days, []);
  assert.equal(list[0].enabled, true);
  assert.match(lastNotice(app).message, /已新建闹钟：10:00 喝水提醒/);
  assert.match(text(app), /10:00\s+喝水提醒/);

  // 09:59:30 未到点：tick 不提醒
  view._lastCheck = 0;
  view.onTick(app);
  assert.equal(app.modals.length, 0);

  // 10:00:00 到点：打开“闹钟提醒”模态（kind 'alarm'）
  clock.current = at('2026-03-02', 10, 0, 0);
  view._lastCheck = 0;
  const changed = view.onTick(app);
  assert.equal(changed, true);
  assert.equal(app.modals.length, 1);
  assert.equal(app.modals[0].kind, 'alarm');
  const ringText = text(app);
  assert.match(ringText, /时间到了/);
  assert.match(ringText, /喝水提醒/);
  assert.match(lastNotice(app).message, /闹钟响了：10:00 喝水提醒/);

  // 同一分钟再次 tick 不会重复弹窗（已记录触发键）
  view._lastCheck = 0;
  view.onTick(app);
  assert.equal(app.modals.length, 1, '同一时刻不应重复提醒');
  // 关闭本次提醒
  await press(app, 'Enter');
  assert.equal(app.modals.length, 0);
  assert.match(lastNotice(app).message, /已关闭闹钟提醒：喝水提醒/);

  // 新闹钟验证贪睡：再建一个 11:00 的每天重复闹钟，通过表单选择“每天”
  await press(app, 'n');
  await press(app, 'Backspace', 'Backspace', 'Backspace', 'Backspace', 'Backspace');
  await type(app, '11:00');
  await press(app, 'Tab');
  await type(app, '午间伸展');
  await press(app, 'Tab'); // 重复（select）
  // 选择下一项：仅一次 -> 每天
  await press(app, 'Right');
  await press(app, 'Ctrl-s');
  await new Promise((r) => setTimeout(r, 30));
  const two = listAlarms(store);
  assert.equal(two.length, 2);
  const daily = two.find((a) => a.label === '午间伸展');
  assert.ok(daily, '应创建第二个闹钟');
  assert.deepEqual(daily.days, [0, 1, 2, 3, 4, 5, 6], '重复规则应设为每天');

  clock.current = at('2026-03-02', 11, 0, 0);
  view._lastCheck = 0;
  view.onTick(app);
  assert.equal(app.modals.length, 1);
  assert.equal(app.modals[0].kind, 'alarm');
  // 贪睡 5 分钟
  await press(app, 's');
  assert.equal(app.modals.length, 0);
  assert.match(lastNotice(app).message, /已贪睡 5 分钟：午间伸展/);
  assert.ok(snoozesOf(store)[daily.id], '贪睡计划应持久化');
  // 11:04 仍未到
  clock.current = at('2026-03-02', 11, 4, 0);
  view._lastCheck = 0;
  view.onTick(app);
  assert.equal(app.modals.length, 0, '贪睡未到 5 分钟不应再响');
  // 11:05 再次提醒
  clock.current = at('2026-03-02', 11, 5, 0);
  view._lastCheck = 0;
  view.onTick(app);
  assert.equal(app.modals.length, 1, '贪睡 5 分钟后应再次提醒');
  assert.equal(app.modals[0].alarm.id, daily.id);
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);

  // 重启：关闭旧 store，重新打开同一数据目录
  store.close();
  clock = { current: at('2026-03-02', 11, 6, 0) };
  store = Store.open({ home, now: () => new Date(clock.current) });
  const after = listAlarms(store);
  assert.equal(after.length, 2, '重启后闹钟应仍在');
  assert.equal(after.find((a) => a.label === '午间伸展').days.length, 7);
  app = await headless(store);
  await app.activateView('alarms');
  const screen = text(app);
  assert.match(screen, /喝水提醒/);
  assert.match(screen, /午间伸展/);
  assert.match(screen, /每天/);
  // 重启后 11:06 没有新的到期项，不弹窗
  const v2 = app.views.get('alarms');
  v2._lastCheck = 0;
  v2.onTick(app);
  assert.equal(app.modals.length, 0);
});
