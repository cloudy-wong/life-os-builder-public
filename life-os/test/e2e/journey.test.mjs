// 端到端测试（冻结验收命令 e2e: node --test test/e2e/*.test.mjs）
// 通过管道驱动真实 bin/life-os.mjs 子进程（80x24 虚拟终端，真实按键字节）完成完整键盘旅程，
// 覆盖：创建任务/完成、习惯打卡、写日记、只读代码阅读、创建闹钟与贪睡、全局搜索、命令面板与主题切换、
// 退出后重启的数据持久化。验收范围为 Windows 本地 TUI，不再包含 Web 会话流程。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VirtualTerminal } from '../../scripts/tui-smoke.mjs';
import { Store } from '../../core/storage/store.mjs';
import { addRoot } from '../../services/files.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const BIN = path.join(root, 'bin', 'life-os.mjs');
const COLS = 80;
const ROWS = 24;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ } });
  return dir;
}

function assertNoException(stderr) {
  assert.doesNotMatch(stderr, /UnhandledPromiseRejection|Unhandled 'error'|TypeError:|ReferenceError:|SyntaxError:/, `进程 stderr 出现未处理异常：\n${stderr}`);
}

/** 启动一个真实 TUI 子进程，并用 VirtualTerminal 解析其帧输出。 */
async function launchTui(t, home, { view = '' } = {}) {
  const child = spawn(process.execPath, [BIN], {
    cwd: root,
    env: { ...process.env, DSH_LIFEOS_HOME: home, DSH_LIFEOS_FORCE_TUI: '1', DSH_LIFEOS_NO_COLOR: '1', NO_COLOR: '1', DSH_LIFEOS_VIEW: view },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const vt = new VirtualTerminal(COLS, ROWS);
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => vt.feed(chunk));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  let exited = false;
  let exitCode = null;
  const exitPromise = new Promise((resolve) => {
    child.once('close', (code) => { exited = true; exitCode = code; resolve(code); });
  });
  t.after(() => { try { if (!exited) child.kill(); } catch { /* 已退出 */ } });

  const text = () => vt.text();
  const send = (bytes) => { child.stdin.write(bytes); };
  const waitFor = async (needle, what = '帧内容', timeout = 15000) => {
    const predicate = typeof needle === 'function' ? needle : needle instanceof RegExp ? (t) => needle.test(t) : (t) => t.includes(needle);
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (predicate(text())) return;
      if (exited) throw new Error(`进程提前退出（code ${exitCode}），期望${what}。stderr: ${stderr}\n--- 最后一帧 ---\n${text()}`);
      await sleep(30);
    }
    throw new Error(`等待${what}超时（${timeout}ms）。stderr: ${stderr}\n--- 最后一帧 ---\n${text()}`);
  };
  const waitExit = async (timeout = 15000) => {
    const code = await Promise.race([exitPromise, sleep(timeout).then(() => 'timeout')]);
    if (code === 'timeout') throw new Error(`等待进程退出超时。stderr: ${stderr}\n--- 最后一帧 ---\n${text()}`);
    return code;
  };
  return { child, vt, text, send, waitFor, waitExit, get stderr() { return stderr; } };
}

test('TUI 端到端：真实子进程完成 任务/习惯/日记/代码阅读/闹钟/搜索/命令面板/主题 全流程，并在重启后保持数据', { timeout: 180000 }, async (t) => {
  const home = tmpDir(t, 'lifeos-e2e-home-');
  const src = tmpDir(t, 'lifeos-e2e-src-');
  // 唯一的源文件放在首位，Enter 即可打开它（文件树按名称排序）。
  fs.writeFileSync(path.join(src, 'sample.mjs'), 'export const answer = 42;\n// 端到端代码示例：只读打开这个文件\n');
  {
    const seed = Store.open({ home });
    try { addRoot(seed, src, { name: 'demo' }); } finally { seed.close(); }
  }

  const app = await launchTui(t, home);
  await app.waitFor('今日概览', '首屏今日概览');

  // —— 任务：Tab 进入任务视图，n 新建，Space 完成 ——
  app.send('\t');
  await app.waitFor('全部任务', '任务视图');
  app.send('n');
  await app.waitFor('新建任务', '新建任务表单');
  app.send('写端到端测试');
  await app.waitFor('写端到端测试', '表单输入回显');
  app.send('\x13'); // Ctrl-s 保存
  await app.waitFor('已新建任务：写端到端测试', '任务创建通知');
  // 列表计数由任务二级菜单中的「进行中 1」承载，页面正文不再重复静态快捷键和计数栏。
  await app.waitFor('进行中 1', '任务计数更新');
  app.send(' ');
  await app.waitFor('已完成：写端到端测试', '任务完成通知');
  // 二级菜单成为真正可操作的键盘 UI：F2 聚焦，→ 移到“已完成”筛选并执行。
  app.send('\x1bOQ'); // F2
  await app.waitFor('≡ 菜单', '二级菜单栏');
  app.send('\x1b[C\x1b[C\x1b[C'); // Right ×3：进行中 → 今天到期 → 已逾期 → 已完成
  app.send('\r');
  await app.waitFor('写端到端测试', '已完成任务仍可在已完成筛选中查看');

  // —— 习惯：Tab 进入习惯视图，n 新建，Space 今日打卡 ——
  app.send('\t');
  await app.waitFor('习惯：已打卡 0', '习惯视图');
  app.send('n');
  await app.waitFor('新建习惯', '新建习惯表单');
  app.send('每日阅读');
  await app.waitFor('每日阅读', '习惯名输入回显');
  app.send('\x13');
  await app.waitFor('已新建习惯：每日阅读', '习惯创建通知');
  app.send(' ');
  await app.waitFor('已打卡 1', '习惯打卡计数');
  await app.waitFor('已打卡：每日阅读', '习惯打卡通知');

  // —— 笔记：Tab 两次（计划 → 笔记），j 写今天的日记，输入后 Ctrl-s 保存，Esc 关闭 ——
  app.send('\t\t');
  await app.waitFor('共 0 篇', '笔记视图');
  app.send('j');
  await app.waitFor((x) => x.includes('日记') && (x.includes('保存') || x.includes('Ctrl-S')), '日记编辑器');
  app.send('端到端日记内容');
  await app.waitFor('端到端日记内容', '日记输入回显');
  app.send('\x13'); // Ctrl-s 立即保存（若已自动保存则不会产生重复通知）
  // 真实进程里编辑器在停止输入约 0.3 秒后会自动保存；等待状态栏出现任一保存确认。
  await app.waitFor((x) => x.includes('已自动保存') || x.includes('已保存'), '日记保存确认');
  await sleep(150);
  app.send('\x1b'); // Esc 保存并关闭编辑器
  await app.waitFor('共 1 篇', '笔记列表计数更新');

  // —— 文件与代码阅读：Tab 两次（项目 → 文件），再 Tab 到代码视图，Enter 打开文件 ——
  app.send('\t\t');
  await app.waitFor('demo', '文件视图中的工作区根目录');
  app.send('\t');
  await app.waitFor('sample.mjs', '代码视图文件树');
  await app.waitFor('只读', '只读提示');
  app.send('\r');
  await app.waitFor('export const answer = 42;', '只读代码内容');
  await app.waitFor('端到端代码示例', '代码第二行内容');
  await app.waitFor('只读', '代码页只读标识');

  // —— 闹钟：Tab 进入闹钟视图，n 新建（默认时间 07:30），Tab 到标签输入，Ctrl-s 保存，S 贪睡 ——
  app.send('\t');
  await app.waitFor('共 0 个', '闹钟视图');
  app.send('n');
  await app.waitFor('新建闹钟', '新建闹钟表单');
  app.send('\t');
  app.send('喝水提醒');
  await app.waitFor('喝水提醒', '闹钟标签回显');
  app.send('\x13');
  await app.waitFor('已新建闹钟：07:30 喝水提醒', '闹钟创建通知');
  await app.waitFor('共 1 个', '闹钟计数');
  app.send('S');
  await app.waitFor('贪睡 5 分钟', '手动贪睡通知');

  // —— 全局搜索：Ctrl-f 打开，输入关键词，应命中任务与日记 ——
  app.send('\x06');
  await app.waitFor('搜索：', '全局搜索窗口');
  app.send('端到端');
  await app.waitFor('写端到端测试', '搜索命中任务');
  await app.waitFor('端到端日记内容', '搜索命中日记');
  await app.waitFor(/第 1\/\d+ 条/, '搜索结果选中第一项');
  app.send('\x1b[B'); // 真实方向键字节 Down：应移动搜索结果选择
  await app.waitFor((x) => /第 2\/\d+ 条/.test(x), '方向键移动搜索结果');
  app.send('\x1b');
  await app.waitFor((x) => !x.includes('搜索：'), '关闭搜索窗口');

  // —— 命令面板：Ctrl-p 打开，输入“主题”筛选并 Enter 执行命令面板切换主题 ——
  app.send('\x10');
  await app.waitFor('命令面板', '命令面板');
  app.send('主题');
  await app.waitFor('切换主题', '命令面板筛选结果');
  app.send('\r');
  await app.waitFor('书籍', '主题切换生效（赛博朋克 → 书籍）');

  // —— 退出：Ctrl-q，恢复光标并离开备用屏 ——
  app.send('\x11');
  const code = await app.waitExit();
  assert.equal(code, 0, `TUI 应正常退出，stderr: ${app.stderr}`);
  assert.equal(app.vt.altScreen, false, '退出后应离开备用屏');
  assert.equal(app.vt.cursorHidden, false, '退出后应恢复光标显示');
  assertNoException(app.stderr);

  // —— 退出后从磁盘校验数据确实持久化 ——
  {
    const store = Store.open({ home });
    try {
      const doc = store.exportDocument();
      const task = doc.collections.tasks.find((x) => x.title === '写端到端测试');
      assert.ok(task, '任务应写入磁盘');
      assert.equal(task.status, 'done');
      assert.ok(task.completedAt, '完成任务应记录完成时间');
      const habit = doc.collections.habits.find((x) => x.name === '每日阅读');
      assert.ok(habit, '习惯应写入磁盘');
      const entry = doc.collections.habitEntries.find((x) => x.habitId === habit.id && x.status === 'done');
      assert.ok(entry, '习惯打卡记录应写入磁盘');
      const note = doc.collections.notes.find((x) => x.content.includes('端到端日记内容'));
      assert.ok(note, '日记应写入磁盘');
      assert.equal(note.type, 'journal');
      const alarm = doc.collections.alarms.find((x) => x.label === '喝水提醒');
      assert.ok(alarm, '闹钟应写入磁盘');
      assert.equal(alarm.time, '07:30');
      const settings = store.settings();
      assert.ok((settings.files.roots || []).some((r) => r.name === 'demo'), '工作区根目录设置应持久化');
      assert.equal(settings.theme, 'book', '命令面板切换后的主题应持久化为书籍');
    } finally { store.close(); }
  }

  // —— 重启 TUI：主题保持、今日概览打卡保持、任务视图完成计数保持 ——
  const again = await launchTui(t, home);
  await again.waitFor('今日概览', '重启后的今日概览');
  await again.waitFor('书籍', '重启后主题保持书籍');
  await again.waitFor((x) => x.includes('习惯') && x.includes('已打卡 1'), '重启后今日打卡仍在');
  await again.waitFor('每日阅读', '重启后今日习惯仍列出');
  again.send('\t');
  await again.waitFor('全部任务', '重启后的任务视图');
  // 通过新的 F2 二级菜单键盘选择“已完成”，验证重启后完成任务仍在。
  again.send('\x1bOQ');
  again.send('\x1b[C\x1b[C\x1b[C');
  again.send('\r');
  await again.waitFor('写端到端测试', '重启后任务完成状态保持');
  again.send('\x14'); // Ctrl-t 循环到下一个主题（书籍 → 时尚），验证继续切换
  await again.waitFor((x) => x.split('\n')[0].includes('时尚'), '继续循环到时尚主题');
  again.send('\x11');
  assert.equal(await again.waitExit(), 0, `重启后 TUI 应正常退出，stderr: ${again.stderr}`);
  assert.equal(again.vt.altScreen, false);
  assertNoException(again.stderr);

  // —— doctor --json 在真实数据目录上仍然健康 ——
  const doc = spawnSync(process.execPath, [BIN, 'doctor', '--home', home, '--json'], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(doc.status, 0, `doctor 应通过：${doc.stderr}`);
  const report = JSON.parse(doc.stdout);
  assert.equal(report.ok, true);

  // —— CLI 子命令：version 与 --version 都输出当前版本，未知命令仍返回 2 ——
  const verSub = spawnSync(process.execPath, [BIN, 'version'], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(verSub.status, 0, `life-os version 应通过：${verSub.stderr}`);
  assert.equal(verSub.stdout.trim(), '1.0.0');
  const verFlag = spawnSync(process.execPath, [BIN, '--version'], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(verFlag.status, 0, `life-os --version 应通过：${verFlag.stderr}`);
  assert.equal(verFlag.stdout.trim(), '1.0.0');
  const unknown = spawnSync(process.execPath, [BIN, 'no-such-command'], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(unknown.status, 2, '未知命令应返回退出码 2');
  assert.match(unknown.stderr, /未知命令/);
});
