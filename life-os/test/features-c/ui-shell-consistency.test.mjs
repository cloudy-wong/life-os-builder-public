// features-c 外壳一致性回归：所有视图的二级菜单都能聚焦、选择、执行或给出禁用原因；
// 二级菜单与顶栏共用交互色；代码阅读区与其余视图一样只消费当前主题的语义表面色。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWithClock, headlessApp, screenText, press } from '../features-a/_helpers.mjs';
import { createTask } from '../../services/tasks.mjs';
import { addRoot } from '../../services/files.mjs';
import { THEME_NAMES } from '../../core/tui/theme.mjs';

function tmp(t, prefix = 'lifeos-shell-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ } });
  return dir;
}

test('每个视图都有可聚焦、可选择、可返回内容的二级菜单栏', async (t) => {
  const { store } = openWithClock(tmp(t));
  t.after(() => store.close());
  const app = await headlessApp(store, { cols: 144, rows: 40 });
  assert.equal(app.viewOrder.length, 11);
  for (const id of app.viewOrder) {
    await app.activateView(id);
    app.focusArea = 'content';
    screenText(app);
    const view = app.views.get(id);
    const items = app._buildToolbar(view);
    assert.ok(items.length > 0, `${id}: 应有二级菜单项`);
    assert.ok(items.some((it) => !it.disabled && (typeof it.run === 'function' || it.command)), `${id}: 应至少有一个可执行项`);
    assert.ok(app._layout.toolbar, `${id}: 宽屏应实际绘制二级菜单栏`);
    const content = screenText(app);
    assert.match(content, /≡ 菜单/, `${id}: 二级菜单栏可见`);
    assert.match(content, /F2\s+二级菜单/, `${id}: 提示栏说明如何聚焦`);
    await press(app, 'F2');
    assert.equal(app.focusArea, 'toolbar', `${id}: F2 聚焦二级菜单`);
    assert.ok(app.toolbarCursor >= 0 && app.toolbarCursor < items.length);
    const before = app.toolbarCursor;
    await press(app, 'Right');
    assert.equal(app.toolbarCursor, (before + 1) % items.length, `${id}: 右方向键移动选择`);
    await press(app, 'Left');
    assert.equal(app.toolbarCursor, before, `${id}: 左方向键移动选择`);
    const focused = screenText(app);
    assert.match(focused, /←→\s+选择/, `${id}: 聚焦后提示栏切换为菜单操作`);
    assert.match(focused, /Esc\s+返回内容/);
    await press(app, 'Escape');
    assert.equal(app.focusArea, 'content', `${id}: Esc 返回内容`);
  }
});

test('任务二级菜单：方向键选中筛选按钮并执行，隐藏命令不清空，全局主题键仍可用', async (t) => {
  const { store } = openWithClock(tmp(t));
  t.after(() => store.close());
  const app = await headlessApp(store, { cols: 144, rows: 40 });
  createTask(store, { title: '设计评审' });
  createTask(store, { title: '统一主题' });
  await app.activateView('tasks');
  const view = app.views.get('tasks');
  await press(app, 'F2');
  assert.match(screenText(app), /▸\s*\[?进行中/);
  await press(app, 'Right', 'Right', 'Right', 'Right');
  assert.match(screenText(app), /▸\s*全部 2/);
  await press(app, 'Enter');
  assert.equal(view.filter, 'all');
  assert.equal(app.focusArea, 'content', '执行菜单项后回到内容区');
  await press(app, 'F2');
  assert.equal(app.toolbarCursor, 4, '再次进入保留上次停留的菜单项');
  // 主题键即使从菜单栏触发也应生效，而不是被菜单吞掉。
  await press(app, 'Ctrl-t');
  assert.equal(app.themeName, 'book');
  for (let i = 0; i < 4; i += 1) await press(app, 'Ctrl-t');
  assert.equal(app.themeName, 'cyberpunk');
  // 未直接显示在栏内的命令仍从同一菜单模型进入可选状态并可执行。
  view.filter = 'done';
  view.query = '设计';
  view.searching = false;
  app.focusArea = 'content';
  screenText(app);
  await press(app, 'F2');
  const items = app._buildToolbar(view);
  const clearIdx = items.findIndex((it) => /清除/.test(it.label));
  assert.ok(clearIdx >= 0, '溢出菜单中应保留清除筛选命令');
  app.toolbarCursor = clearIdx;
  screenText(app);
  await press(app, 'Enter');
  assert.equal(view.query, '', '隐藏命令执行后清空搜索词');
  assert.equal(view.filter, 'open', '隐藏命令执行后恢复默认筛选');
});

test('计划二级菜单：模式与周期是直接按钮，禁用周期给出原因而不吞掉状态', async (t) => {
  const { store } = openWithClock(tmp(t));
  t.after(() => store.close());
  const app = await headlessApp(store, { cols: 144, rows: 40 });
  await app.activateView('planning');
  const view = app.views.get('planning');
  screenText(app);
  await press(app, 'F2', 'Right', 'Enter');
  assert.equal(view.mode, 'goals');
  let items = app._buildToolbar(view);
  for (const label of ['日计划', '周计划', '月计划']) {
    const period = items.find((it) => it.label.includes(label));
    assert.ok(period, `应有周期按钮 ${label}`);
    assert.equal(period.disabled, true, `目标模式下 ${label} 应明确禁用`);
  }
  // 聚焦到禁用的日计划按钮：Enter 不切换模式，留在菜单栏并说明原因。
  await press(app, 'F2', 'Home', 'Right', 'Right', 'Enter');
  assert.equal(view.mode, 'goals');
  assert.equal(app.focusArea, 'toolbar');
  assert.match(app.notifications.at(-1).message, /不可用/);
  await press(app, 'Home', 'Enter');
  assert.equal(view.mode, 'plans', '回车在模式按钮上直接切到计划');
  assert.equal(view.period, 'day');
  // 周期按钮是直接选择，不是在日/周/月之间盲循环。
  items = app._buildToolbar(view);
  app.toolbarCursor = items.findIndex((it) => it.label.includes('月计划'));
  await press(app, 'F2');
  await press(app, 'Enter');
  assert.equal(view.period, 'month');
  assert.equal(app.focusArea, 'content');
});

test('窄终端没有二级菜单栏时 F2 打开全部命令面板，而不是静默失效', async (t) => {
  const { store } = openWithClock(tmp(t));
  t.after(() => store.close());
  const app = await headlessApp(store, { cols: 79, rows: 24 });
  app.render();
  assert.equal(app._layout.toolbar, null);
  await press(app, 'F2');
  assert.equal(app.modals.length, 1);
  assert.match(screenText(app), /命令面板/);
  await press(app, 'Escape');
});

test('代码阅读区在五套主题下沿用无底色画布，并用当前行标记与前景色区分目标行', async (t) => {
  const project = tmp(t, 'lifeos-code-');
  const sample = [
    '// comment line',
    'export function hello(name) {',
    '  const greeting = "hi " + name;',
    '  return greeting;',
    '}',
  ].join('\n');
  fs.writeFileSync(path.join(project, 'sample.js'), sample);
  const { store } = openWithClock(tmp(t));
  t.after(() => store.close());
  addRoot(store, project, { name: 'sample' });
  const app = await headlessApp(store, { cols: 120, rows: 34 });
  // 用 24bit 渲染核对表面层级；16 色降级时深色层可能被映射为同一个命名色。
  app.env = { COLORTERM: 'truecolor' };
  app._applyTheme();
  await app.activateView('code');
  await press(app, 'Enter');
  const view = app.views.get('code');
  assert.equal(view.mode, 'viewer');
  assert.equal(view.file.lines.length, 5);
  view.targetLine = 2;
  for (const name of THEME_NAMES) {
    app.themeName = name;
    app._applyTheme();
    assert.ok(app._buildToolbar(view).some((it) => /关闭当前文件/.test(it.label)), `${name}: 关闭文件命令可从二级菜单执行`);
    const screen = app.render();
    const theme = app.theme;
    const lines = screen.toText().split('\n');
    const activeY = lines.findIndex((l) => l.includes('export function hello'));
    const normalY = lines.findIndex((l) => l.includes('const greeting'));
    assert.ok(activeY > 0 && normalY > activeY, `${name}: 目标行和普通行都应显示`);
    const body = app._layout.body;
    const padX = body.w >= 56 ? 2 : 1;
    const panelX = body.x + padX;
    const panelW = body.w - padX * 2;
    const bgAt = (x, y) => screen.cells[y][x].style.bg;
    assert.equal(bgAt(panelX, activeY), theme.style('codeActiveLine').bg, `${name}: 当前行背景与主题当前行角色一致（无填充）`);
    assert.equal(bgAt(panelX, normalY), theme.style('codeSurface').bg, `${name}: 普通行背景与主题代码画布角色一致（无填充）`);
    for (let x = panelX; x < panelX + panelW; x += 1) {
      assert.equal(bgAt(x, activeY), theme.style('codeActiveLine').bg, `${name}: 当前行第 ${x} 列不得露出旧选中底色`);
    }
    // 正文不铺代码底色或整行选中色块；普通行与目标行都直接使用终端画布。
    const gutter = screen.cells[activeY][panelX + 1];
    assert.equal(gutter.ch, '▸');
    assert.equal(gutter.style.fg, theme.style('codeGutterActive').fg);
    const belowY = normalY + 3;
    assert.equal(bgAt(panelX + panelW - 1, belowY), theme.style('codeSurface').bg, `${name}: 空行仍延续代码阅读表面`);
    for (let y = activeY; y <= belowY; y += 1) {
      for (let x = panelX; x < panelX + panelW; x += 1) {
        assert.equal(bgAt(x, y), undefined, `${name}: 代码行不得铺整块背景色`);
      }
    }
    assert.equal(theme.style('codeActiveLine').bg, undefined, `${name}: 当前行不再使用整行底色`);
    assert.notEqual(theme.style('codeActiveLine').fg, theme.style('codeSurface').fg, `${name}: 当前行必须通过前景明度可区分`);
  }
});

test('主题切换后所有视图只使用当前主题的表面与强调色，不残留上一套主题背景', async (t) => {
  const { store } = openWithClock(tmp(t));
  t.after(() => store.close());
  const app = await headlessApp(store, { cols: 120, rows: 32 });
  app.env = { COLORTERM: 'truecolor' };
  for (const name of THEME_NAMES) {
    store.updateSettings({ theme: name });
    app.themeName = name;
    app._applyTheme();
    const theme = app.theme;
    const paletteBgs = new Set(Object.values(theme._styles).map((style) => style && style.bg).filter(Boolean));
    for (const id of app.viewOrder) {
      await app.activateView(id);
      app.focusArea = 'content';
      const screen = app.render();
      const lines = screen.toText().split('\n');
      assert.doesNotMatch(lines.join('\n'), /渲染出错/, `${name}/${id}: 可正常渲染`);
      for (let y = 0; y < screen.height; y += 1) {
        for (let x = 0; x < screen.width; x += 1) {
          const bg = screen.cells[y][x].style.bg;
          if (bg !== undefined) assert.ok(paletteBgs.has(bg), `${name}/${id}: (${x},${y}) 背景 ${bg} 不属于当前主题`);
        }
      }
      const statusY = screen.rows - 1;
      for (let x = 0; x < screen.width; x += 1) {
        assert.equal(screen.cells[statusY][x].style.bg, theme.style('statusBar').bg, `${name}/${id}: 状态栏使用当前主题`);
      }
      if (app._layout.toolbar) {
        const bar = app._layout.toolbar;
        assert.equal(screen.cells[bar.y][bar.x].style.bg, undefined, `${name}/${id}: 二级菜单栏不铺整条背景色带`);
      }
    }
  }
});

test('96 列宽屏：所有视图的标题带与二级菜单共用左边线与右边线，窄屏状态栏不重复视图名', async (t) => {
  const { store } = openWithClock(tmp(t));
  t.after(() => store.close());
  const app = await headlessApp(store, { cols: 96, rows: 36 });
  for (const id of app.viewOrder) {
    await app.activateView(id);
    app.focusArea = 'content';
    const screen = app.render();
    const lines = screen.toText().split('\n');
    // 页面抬头与二级菜单：左侧从同一列开始，不再贴边；右侧元信息、菜单尾部、状态栏右对齐。
    const titleLine = lines[6] || '';
    assert.match(titleLine, /^ {2}[▌▎] /, `${id}: 宽屏应绘制带统一左边线的页面标题带`);
    const toolbarLine = lines.find((line) => /^ {2}≡ 菜单/.test(line));
    assert.ok(toolbarLine, `${id}: 宽屏应绘制二级菜单`);
    assert.doesNotMatch(toolbarLine, /\S[›] Ctrl-P/, `${id}: 溢出箭头不得贴住菜单项`);
    assert.match(toolbarLine, /(?: {2,}› | {2,})Ctrl-P 全部菜单\s*$/, `${id}: 命令入口前应保留间距`);
    assert.ok(toolbarLine.length <= 93, `${id}: 二级菜单右侧保留统一留白`);
    const titleEnd = Math.max(...[...titleLine].map((ch, i) => (ch !== ' ' ? i + 1 : 0)));
    assert.ok(titleEnd <= 94, `${id}: 标题带右侧保留统一留白`);
    const statusLine = lines[screen.rows - 1];
    assert.match(statusLine, /Ctrl-P 命令\s*$/, `${id}: 状态栏右对齐命令入口且不溢出`);
    assert.doesNotMatch(statusLine, /命(?!令)/, `${id}: 状态栏不截断“命令”`);
  }
  const narrow = await headlessApp(store, { cols: 80, rows: 24 });
  await narrow.activateView('tasks');
  narrow.render();
  const status = narrow.render().toText().split('\n')[23];
  assert.match(status, /Ctrl-P 命令\s*$/, '80 列仍保留完整命令入口');
});
