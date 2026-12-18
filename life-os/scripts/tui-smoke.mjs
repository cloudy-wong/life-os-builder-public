#!/usr/bin/env node
// TUI 冒烟测试（冻结验收命令 `tui_smoke`: node scripts/tui-smoke.mjs）：
// 启动真实 bin/life-os.mjs 子进程，在 80x24 虚拟终端里通过管道发送真实按键字节，
// 断言首屏、默认赛博朋克主题、数字键 1-9/0 直达、普通浏览态左右切换与边界、
// 模态/表单内的数字与左右语义、任务创建/完成、主题循环、退出码，以及重启后数据仍在。
// 另外以确定性方式覆盖多尺寸（40x12、60x18、120x36、200x50 等）与高频 resize 事件序列。
import { spawn, spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const BIN = path.join(root, 'bin', 'life-os.mjs');
const COLS = 80;
const ROWS = 24;

/** 最小 ANSI 虚拟终端：支持光标定位、清屏/清行、SGR 忽略、备用屏与宽字符占位。 */
export class VirtualTerminal {
  constructor(cols, rows) {
    this.cols = cols; this.rows = rows;
    this.grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ ch: ' ', width: 1 })));
    this.r = 0; this.c = 0; this.state = 'normal'; this.csi = ''; this.altScreen = false; this.cursorHidden = false; this.bytesFed = 0;
  }
  clear() { for (let y = 0; y < this.rows; y += 1) for (let x = 0; x < this.cols; x += 1) this.grid[y][x] = { ch: ' ', width: 1 }; }
  _put(ch, width) {
    if (this.r < 0) this.r = 0;
    if (this.r >= this.rows) this.r = this.rows - 1;
    if (this.c + width > this.cols) { this.c = 0; this.r = Math.min(this.rows - 1, this.r + 1); }
    this.grid[this.r][this.c] = { ch, width };
    for (let i = 1; i < width && this.c + i < this.cols; i += 1) this.grid[this.r][this.c + i] = { ch: '', width: 0 };
    this.c += width;
  }
  _csi(params, final) {
    const priv = params.startsWith('?');
    const nums = params.replace(/^[?>=!]/, '').split(';').map((p) => (p === '' ? null : Number(p)));
    const n = (i, d) => (Number.isFinite(nums[i]) && nums[i] !== null ? nums[i] : d);
    switch (final) {
      case 'H': case 'f': this.r = Math.max(0, Math.min(this.rows - 1, n(0, 1) - 1)); this.c = Math.max(0, Math.min(this.cols - 1, n(1, 1) - 1)); break;
      case 'A': this.r = Math.max(0, this.r - n(0, 1)); break;
      case 'B': this.r = Math.min(this.rows - 1, this.r + n(0, 1)); break;
      case 'C': this.c = Math.min(this.cols - 1, this.c + n(0, 1)); break;
      case 'D': this.c = Math.max(0, this.c - n(0, 1)); break;
      case 'G': this.c = Math.max(0, Math.min(this.cols - 1, n(0, 1) - 1)); break;
      case 'J': {
        const mode = n(0, 0);
        if (mode === 2 || mode === 3) this.clear();
        else if (mode === 0) {
          for (let x = this.c; x < this.cols; x += 1) this.grid[this.r][x] = { ch: ' ', width: 1 };
          for (let y = this.r + 1; y < this.rows; y += 1) for (let x = 0; x < this.cols; x += 1) this.grid[y][x] = { ch: ' ', width: 1 };
        }
        break;
      }
      case 'K': {
        const mode = n(0, 0);
        if (mode === 2) { for (let x = 0; x < this.cols; x += 1) this.grid[this.r][x] = { ch: ' ', width: 1 }; }
        else if (mode === 0) { for (let x = this.c; x < this.cols; x += 1) this.grid[this.r][x] = { ch: ' ', width: 1 }; }
        break;
      }
      case 'h': if (priv && params === '?1049') this.altScreen = true; if (priv && params === '?25') this.cursorHidden = false; break;
      case 'l': if (priv && params === '?1049') this.altScreen = false; if (priv && params === '?25') this.cursorHidden = true; break;
      default: break; // SGR(m) 等忽略：文本内容不依赖颜色。
    }
  }
  feed(text) {
    this.bytesFed += Buffer.byteLength(text, 'utf8');
    for (const ch of text) {
      if (this.state === 'normal') {
        if (ch === '\x1b') { this.state = 'esc'; continue; }
        if (ch === '\r') { this.c = 0; continue; }
        if (ch === '\n') { this.r = Math.min(this.rows - 1, this.r + 1); continue; }
        if (ch === '\b') { this.c = Math.max(0, this.c - 1); continue; }
        if (ch === '\t') { this.c = Math.min(this.cols - 1, (Math.floor(this.c / 8) + 1) * 8); continue; }
        const cp = ch.codePointAt(0);
        if (cp < 0x20 || cp === 0x7f) continue;
        const wide = (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x20000 && cp <= 0x3fffd);
        this._put(ch, wide ? 2 : 1);
      } else if (this.state === 'esc') {
        if (ch === '[') { this.state = 'csi'; this.csi = ''; }
        else if (ch === ']') { this.state = 'osc'; }
        else if (ch === 'O') { this.state = 'ss3'; }
        else this.state = 'normal';
      } else if (this.state === 'ss3') {
        this.state = 'normal';
        if (ch === 'P') this._csi('', 'F1');
      } else if (this.state === 'osc') {
        if (ch === '\x07') this.state = 'normal';
      } else if (this.state === 'csi') {
        if (ch >= '@' && ch <= '~') { this.state = 'normal'; this._csi(this.csi, ch); }
        else this.csi += ch;
      }
    }
  }
  text() {
    return this.grid.map((row) => row.map((cell) => cell.ch).join('').replace(/\s+$/g, '')).join('\n');
  }
  snapshot() { return { text: this.text(), altScreen: this.altScreen, cursorHidden: this.cursorHidden, bytesFed: this.bytesFed }; }
}

function fail(msg, vt, stderr) {
  const err = new Error(msg);
  err.frame = vt ? vt.text() : '';
  err.stderr = stderr || '';
  throw err;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function displayWidth(line) {
  let w = 0;
  for (const ch of line) {
    const cp = ch.codePointAt(0);
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) continue;
    w += ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x20000 && cp <= 0x3fffd)) ? 2 : 1;
  }
  return w;
}

/** 确定性多尺寸与高频 resize 检查：真实 App + 全部已注册视图，不伪造终端输出。 */
async function checkResizeDeterminism(t, home) {
  const { Store } = await import('../core/storage/store.mjs');
  const { App } = await import('../core/app.mjs');
  const { createCoreBus } = await import('../core/registry.mjs');
  const { registerFeatures } = await import('../features/registry.mjs');
  const { computeLayout, clampSize } = await import('../core/tui/layout.mjs');
  const store = Store.open({ home });
  t.after(() => { try { store.close(); } catch { /* 已关闭 */ } });
  const app = new App({ store, bus: createCoreBus(), interactive: false, cols: COLS, rows: ROWS, env: {}, stdout: { write() {} } });
  await registerFeatures(app.ctx);
  await app.setInitialView(null);
  const sizes = [[40, 12], [60, 18], [80, 24], [120, 36], [200, 50], [20, 6], [32, 10], [100, 30], [160, 48]];
  for (const [cols, rows] of sizes) {
    const clamped = clampSize(cols, rows);
    const layout = computeLayout(cols, rows);
    if (layout.status.y !== rows - 1) throw new Error(`布局 ${cols}x${rows}: 状态栏应贴底，实际 y=${layout.status.y}`);
    if (!layout.minimal && layout.hint.y !== rows - 2) throw new Error(`布局 ${cols}x${rows}: 提示栏应在状态栏上方，实际 y=${layout.hint.y}`);
    const bodyBottomLimit = layout.hint ? layout.hint.y : layout.status.y;
    if (layout.body.y < 0 || layout.body.y + layout.body.h > bodyBottomLimit) throw new Error(`布局 ${cols}x${rows}: 主体区域越过可用范围`);
    app.onResize(cols, rows);
    if (app.cols !== clamped.cols || app.rows !== clamped.rows) throw new Error(`App.onResize(${cols},${rows}) 后尺寸应为 ${clamped.cols}x${clamped.rows}，实际 ${app.cols}x${app.rows}`);
    for (const id of app.viewOrder) {
      await app.activateView(id);
      const screen = app.render();
      if (screen.cols !== clamped.cols || screen.rows !== clamped.rows) throw new Error(`视图 ${id} 在 ${cols}x${rows} 渲染尺寸错误：${screen.cols}x${screen.rows}`);
      const text = screen.toText();
      const lines = text.split('\n');
      if (lines.length !== clamped.rows) throw new Error(`视图 ${id} 在 ${cols}x${rows} 帧行数错误：${lines.length}`);
      const badLine = lines.findIndex((l) => displayWidth(l) > clamped.cols);
      if (badLine >= 0) throw new Error(`视图 ${id} 在 ${cols}x${rows} 出现越界行（第 ${badLine + 1} 行，宽 ${displayWidth(lines[badLine])} > ${clamped.cols}）：${JSON.stringify(lines[badLine])}`);
      if (text.includes('渲染出错')) throw new Error(`视图 ${id} 在 ${cols}x${rows} 渲染报错：\n${text}`);
      if (app.errorLog.length) throw new Error(`视图 ${id} 在 ${cols}x${rows} 记录了错误：${app.errorLog[0].message}`);
    }
  }
  // 高频 resize：确定性 LCG 生成 2400 次尺寸变化，覆盖放大、缩小、极窄与来回抖动。
  let seed = 0x1234567;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  await app.activateView('tasks');
  for (let i = 0; i < 2400; i += 1) {
    const cols = 20 + Math.floor(rand() * 200);
    const rows = 6 + Math.floor(rand() * 60);
    app.onResize(cols, rows);
    if (i % 97 === 0) {
      const screen = app.render();
      const clamped = clampSize(cols, rows);
      if (screen.cols !== clamped.cols || screen.rows !== clamped.rows) throw new Error(`高频 resize 第 ${i} 次尺寸不一致`);
      if (screen.toText().split('\n').some((l) => displayWidth(l) > clamped.cols)) throw new Error(`高频 resize 第 ${i} 次出现越界行`);
    }
  }
  const final = app.render();
  if (app.errorLog.length) throw new Error(`高频 resize 记录了错误：${app.errorLog[0].message}`);
  if (final.toText().split('\n').some((l) => displayWidth(l) > app.cols)) throw new Error('高频 resize 后最终帧出现越界行');
  return 2400;
}

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-smoke-'));
  const vt = new VirtualTerminal(COLS, ROWS);
  const decoder = new StringDecoder('utf8');
  let stderr = '';
  const child = spawn(process.execPath, [BIN], {
    cwd: root,
    env: { ...process.env, DSH_LIFEOS_HOME: home, DSH_LIFEOS_FORCE_TUI: '1', DSH_LIFEOS_NO_COLOR: '1', NO_COLOR: '1', DSH_LIFEOS_VIEW: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => { vt.feed(decoder.write(chunk)); });
  child.stderr.on('data', (chunk) => { stderr += decoder.write(chunk); });
  child.stdin.on('error', () => { /* 子进程退出后忽略 EPIPE */ });
  let exited = false; let exitInfo = null;
  const exitPromise = new Promise((resolve) => { child.once('close', (code, signal) => { exited = true; exitInfo = { code, signal }; resolve(exitInfo); }); });
  const timeout = (ms) => new Promise((resolve) => { const tm = setTimeout(() => resolve('timeout'), ms); if (tm.unref) tm.unref(); });

  async function waitFor(label, predicate, timeoutMs = 12000) {
    const started = Date.now();
    for (;;) {
      let ok = false;
      try { ok = predicate(vt.text(), vt); } catch { ok = false; }
      if (ok) return;
      if (exited) fail(`[${label}] 子进程提前退出（${JSON.stringify(exitInfo)}），未满足等待条件`, vt, stderr);
      if (Date.now() - started > timeoutMs) fail(`[${label}] 等待超时（${timeoutMs}ms）`, vt, stderr);
      await sleep(40);
    }
  }
  const key = (bytes) => child.stdin.write(bytes);
  const firstLine = () => vt.text().split('\n')[0] || '';
  const lines = () => vt.text().split('\n');
  const results = [];
  const step = async (name, fn) => { await fn(); results.push(name); };

  try {
    await step('启动：首屏出现「今日概览」与中文标签，默认主题为赛博朋克', async () => {
      await waitFor('首屏', (t) => t.includes('今日概览') && t.includes('life-os') && t.includes('1 今日') && t.includes('赛博朋克'));
      if (lines().length !== ROWS) fail(`首屏行数应为 ${ROWS}，实际 ${lines().length}`, vt, stderr);
      if (!vt.altScreen) fail('应进入备用屏幕（alternate screen）', vt, stderr);
      if (!vt.cursorHidden) fail('应隐藏光标', vt, stderr);
      if (!firstLine().includes('今日 · 赛博朋克')) fail('标题栏应显示当前视图与默认主题「今日 · 赛博朋克」', vt, stderr);
      const status = lines()[ROWS - 1];
      if (!status.includes('赛博朋克')) fail('状态栏应显示当前主题名称「赛博朋克」', vt, stderr);
      const hint = lines()[ROWS - 2];
      if (!hint || hint.trim().length < 6) fail('提示栏应显示当前视图键盘提示', vt, stderr);
    });

    await step('数字键 1-9/0/-：从今日依次直达任务/习惯/计划/笔记/项目/文件/代码/闹钟/设置/回收站，再回今日', async () => {
      const destinations = [
        ['2', '任务', '全部任务 · 排序'], ['3', '习惯', '共 0 个习惯'], ['4', '计划', '本周期 0 个计划'], ['5', '笔记', '共 0 篇'],
        ['6', '项目', '共 0 个项目'], ['7', '文件', '尚未添加任何根目录'], ['8', '代码', '尚未添加根目录'],
        ['9', '闹钟', '共 0 个'], ['0', '设置', '外观、数据与扩展'], ['-', '回收站', '共 0 项'], ['1', '今日', '今日概览'],
      ];
      for (const [digit, title, marker] of destinations) {
        key(digit);
        await waitFor(`数字 ${digit} → ${title}`, (t) => firstLine().includes(`${title} · 赛博朋克`) && t.includes(marker));
        if (!vt.text().includes('life-os')) fail(`数字 ${digit} 后页面异常`, vt, stderr);
      }
    });

    await step('普通浏览态左右方向键：今日 → 任务 → 习惯，再返回；左边界不循环', async () => {
      key('\x1b[C');
      await waitFor('右方向键 → 任务', (t) => firstLine().includes('任务 · 赛博朋克') && t.includes('全部任务 · 排序'));
      key('\x1b[C');
      await waitFor('右方向键 → 习惯', (t) => firstLine().includes('习惯 · 赛博朋克') && t.includes('共 0 个习惯'));
      key('\x1b[D');
      await waitFor('左方向键 ← 任务', (t) => firstLine().includes('任务 · 赛博朋克') && t.includes('全部任务 · 排序'));
      key('\x1b[D');
      await waitFor('左方向键 ← 今日', (t) => firstLine().includes('今日 · 赛博朋克') && t.includes('今日概览'));
      key('\x1b[D');
      await sleep(180);
      if (!firstLine().includes('今日 · 赛博朋克')) fail('在今日视图按左方向键应在边界停止，不应循环到其它视图', vt, stderr);
    });

    await step('左右方向键遍历全部 11 个视图：跨过第 8 个菜单继续到回收站，末端与首端停住', async () => {
      const forward = ['任务', '习惯', '计划', '笔记', '项目', '文件', '代码', '闹钟', '设置', '回收站'];
      for (const title of forward) {
        key('\x1b[C');
        await waitFor(`右方向键 → ${title}`, (t) => firstLine().includes(`${title} · 赛博朋克`));
      }
      key('\x1b[C');
      await sleep(180);
      if (!firstLine().includes('回收站 · 赛博朋克')) fail('在回收站按右方向键应在末端停住', vt, stderr);
      const backward = ['设置', '闹钟', '代码', '文件', '项目', '笔记', '计划', '习惯', '任务', '今日'];
      for (const title of backward) {
        key('\x1b[D');
        await waitFor(`左方向键 → ${title}`, (t) => firstLine().includes(`${title} · 赛博朋克`));
      }
      key('\x1b[D');
      await sleep(180);
      if (!firstLine().includes('今日 · 赛博朋克')) fail('在今日按左方向键应在首端停住', vt, stderr);
    });

    await step('输入/表单上下文：n 打开新建任务，数字与方向键用于编辑而非切换视图，Ctrl-S 保存', async () => {
      key('2');
      await waitFor('任务视图', (t) => firstLine().includes('任务 · 赛博朋克') && t.includes('全部任务 · 排序'));
      key('n');
      await waitFor('新建任务表单', (t) => firstLine().includes('任务 · 赛博朋克') && t.includes('新建任务') && t.includes('标题'));
      key('烟雾任务2');
      await waitFor('表单回显中文与数字', (t) => t.includes('烟雾任务2'));
      key('\x1b[D'); // 左方向键移动输入光标（跳过「务2」，落到「雾」后）
      key('\x1b[D');
      key('\x1b[D');
      key('A');
      await waitFor('表单内左方向键与字符输入生效', (t) => t.replace(/▏/g, '').includes('烟雾A任务2'));
      if (!firstLine().includes('任务 · 赛博朋克')) fail('表单内输入数字/方向键不应切换视图', vt, stderr);
      key('\x13'); // Ctrl-S
      await waitFor('保存成功通知', (t) => t.includes('已新建任务：烟雾A任务2'));
      await waitFor('任务列表出现新任务', (t) => t.includes('烟雾A任务2') && t.includes('进行中 1'));
    });

    await step('完成流程：Space 将选中任务标记完成，通知与进行中计数更新', async () => {
      key(' ');
      await waitFor('任务完成通知', (t) => t.includes('已完成：烟雾A任务2'));
      await waitFor('任务完成计数', (t) => t.includes('[进行中 0]'));
    });

    await step('帮助弹层：F1 打开，Esc 关闭，底层视图不被误切', async () => {
      key('\x1bOP');
      await waitFor('帮助弹层', (t) => t.includes('帮助') && t.includes('Esc / Enter 关闭'));
      key('\x1b');
      await waitFor('帮助关闭', (t) => !t.includes('Esc / Enter 关闭'));
      if (!firstLine().includes('任务 · 赛博朋克')) fail('关闭帮助后应仍在任务视图', vt, stderr);
    });

    await step('主题循环：Ctrl-T 在赛博朋克/书籍/时尚/高对比/经典 间循环并回到赛博朋克', async () => {
      for (const label of ['书籍', '时尚', '高对比', '经典', '赛博朋克']) {
        key('\x14');
        await waitFor(`切换到${label}`, (t) => firstLine().includes(`任务 · ${label}`));
      }
    });

    await step('退出：Ctrl-Q 正常退出（退出码 0），无未捕获异常，恢复光标与主屏', async () => {
      key('\x11');
      const info = await Promise.race([exitPromise, sleep(8000).then(() => null)]);
      if (!info) { child.kill(); fail('Ctrl-Q 后 8 秒内未退出', vt, stderr); }
      if (info.code !== 0) fail(`退出码应为 0，实际 ${JSON.stringify(info)}`, vt, stderr);
      if (vt.altScreen) fail('退出后应离开备用屏', vt, stderr);
      if (vt.cursorHidden) fail('退出后应恢复光标显示', vt, stderr);
      if (/未捕获|UnhandledPromiseRejection|Unhandled 'error' event|ERR_[A-Z]+/.test(stderr)) fail(`stderr 出现异常：\n${stderr}`, vt, stderr);
    });

    await step('持久化：重启数据目录后任务与完成状态仍在，偏好主题保留', async () => {
      const { Store } = await import('../core/storage/store.mjs');
      const store = Store.open({ home });
      try {
        const tasks = store.list('tasks');
        const task = tasks.find((x) => x.title === '烟雾A任务2');
        if (tasks.length !== 1 || !task) fail(`重启后任务不符：${JSON.stringify(tasks.map((x) => x.title))}`, vt, stderr);
        if (task.status !== 'done') fail(`任务状态应为 done，实际 ${task.status}`, vt, stderr);
        if (store.settings().theme !== 'cyberpunk') fail(`主题循环结束后应持久化为 cyberpunk，实际 ${store.settings().theme}`, vt, stderr);
      } finally { store.close(); }
    });

    await step('CLI：doctor --json 报告健康', async () => {
      const r = spawnSync(process.execPath, [BIN, 'doctor', '--home', home, '--json'], { cwd: root, encoding: 'utf8', windowsHide: true });
      if (r.status !== 0) fail(`doctor 退出码 ${r.status}：${r.stdout}${r.stderr}`, vt, stderr);
      let info;
      try { info = JSON.parse(r.stdout); } catch { fail(`doctor 输出不是 JSON：${r.stdout}`, vt, stderr); }
      if (!info.ok) fail(`doctor 结果异常：${r.stdout}`, vt, stderr);
    });

    let resizeCount = 0;
    await step('确定性 resize：40x12/60x18/120x36/200x50 等 9 种尺寸全视图不越界不报错，2400 次高频 resize 不崩溃', async () => {
      const cleanups = [];
      resizeCount = await checkResizeDeterminism({ after: (fn) => cleanups.push(fn) }, home);
      for (const fn of cleanups.reverse()) { try { fn(); } catch { /* 忽略清理错误 */ } }
    });

    for (const r of results) process.stdout.write(`  ✓ ${r}\n`);
    process.stdout.write(`TUI 冒烟测试通过：${results.length} 项断言全部满足（80x24 虚拟终端，真实子进程，收到 ${vt.bytesFed} 字节输出；确定性 resize ${resizeCount} 次）\n`);
  } catch (err) {
    process.stdout.write(`\nTUI 冒烟测试失败：${err.message}\n`);
    if (err.frame) process.stdout.write(`\n--- 最后一帧（${COLS}x${ROWS}）---\n${err.frame}\n--- 帧结束 ---\n`);
    if (err.stderr) process.stdout.write(`\n--- stderr ---\n${err.stderr}\n`);
    try { child.kill(); } catch { /* 已退出 */ }
    await Promise.race([exitPromise, sleep(1500)]);
    process.exitCode = 1;
  } finally {
    try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* Windows 上短时占用时忽略 */ }
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) await main();
