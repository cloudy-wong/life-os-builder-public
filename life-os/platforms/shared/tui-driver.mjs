// 平台冒烟共用的进程驱动：真实子进程 + 80x24 虚拟终端 + 管道按键。仅用 Node 内置模块。
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { VirtualTerminal } from './vterm.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 启动一个真实 TUI 进程。
 * @param {string} command 可执行文件
 * @param {string[]} args 参数
 * @param {object} opts {cwd, env, cols=80, rows=24, windowsVerbatimArguments=false}
 */
export function spawnTui(command, args, opts = {}) {
  const { cwd, env, cols = 80, rows = 24, windowsVerbatimArguments = false } = opts;
  const vt = new VirtualTerminal(cols, rows);
  const decoder = new StringDecoder('utf8');
  let stderr = '';
  const child = spawn(command, args, {
    cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments,
  });
  child.stdout.on('data', (chunk) => { vt.feed(decoder.write(chunk)); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  child.stdin.on('error', () => { /* 子进程退出后忽略 EPIPE */ });
  let exited = false; let exitInfo = null;
  const exitPromise = new Promise((resolve) => {
    child.once('close', (code, signal) => { exited = true; exitInfo = { code, signal }; resolve(exitInfo); });
    child.once('error', (err) => { exited = true; exitInfo = { code: -1, signal: null, error: err }; stderr += `\nspawn error: ${err.message}`; resolve(exitInfo); });
  });
  return {
    child, vt, get stderr() { return stderr; }, get exited() { return exited; }, get exitInfo() { return exitInfo; }, exitPromise,
    write(keys) { try { child.stdin.write(typeof keys === 'string' ? keys : Buffer.from(keys, 'utf8')); } catch { /* ignore */ } },
    sendText(text) { this.write(Buffer.from(text, 'utf8')); },
    async waitFor(label, predicate, timeoutMs = 15000) {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        const text = vt.text();
        if (predicate(text)) return text;
        if (exited) throw new Error(`进程提前退出（code=${exitInfo && exitInfo.code}）：等待「${label}」\n---- 屏幕 ----\n${text}\n---- stderr ----\n${stderr}`);
        await sleep(40);
      }
      throw new Error(`等待界面超时：「${label}」\n---- 屏幕 ----\n${vt.text()}\n---- stderr ----\n${stderr}`);
    },
    async waitExit(timeoutMs = 12000) {
      const timeout = sleep(timeoutMs).then(() => ({ timeout: true }));
      const r = await Promise.race([exitPromise, timeout]);
      if (r && r.timeout) { try { child.kill(); } catch { /* ignore */ } throw new Error(`等待进程退出超时\n---- 屏幕 ----\n${vt.text()}\n---- stderr ----\n${stderr}`); }
      return r;
    },
    kill() { try { child.kill(); } catch { /* ignore */ } },
  };
}

/** 通过真实 TUI 创建一个任务：Tab 到任务视图 → n → 输入标题 → Ctrl-S 保存 → 断言列表出现。 */
export async function createTaskViaTui(tui, title, { expectCount = 1 } = {}) {
  await tui.waitFor('首屏今日概览', (t) => t.includes('life-os') && t.includes('今日概览'));
  if (!tui.vt.text().includes('今日概览')) throw new Error('首屏不是今日概览');
  tui.write('\t');
  await tui.waitFor('任务视图（Tab）', (t) => t.includes('全部任务 · 排序') && t.includes('进行中'));
  tui.write('n');
  await tui.waitFor('新建任务表单（n）', (t) => t.includes('新建任务'));
  tui.sendText(title);
  await tui.waitFor('表单显示标题', (t) => t.includes('新建任务') && t.includes(title));
  tui.write('\x13'); // Ctrl-S
  const countRe = new RegExp(`进行中\\s*${expectCount}(?!\\d)`);
  // 注意：保存成功的通知文字「已新建任务：…」本身包含「新建任务」子串，不能据此判断表单是否仍打开。
  // 「已新建任务」只在保存完成、表单关闭后出现；再配合任务页头与顶部菜单的「进行中 N」计数即可确认已回到任务列表。
  await tui.waitFor('保存后回到列表', (t) => t.includes('已新建任务：') && countRe.test(t) && t.includes('全部任务 · 排序'));
}

/** 退出 TUI（Ctrl-Q）并断言进程退出码为 0。 */
export async function quitTui(tui) {
  tui.write('\x11'); // Ctrl-Q
  const exit = await tui.waitExit(12000);
  if (exit.code !== 0) throw new Error(`TUI 退出码非 0：code=${exit.code} signal=${exit.signal}\n---- 屏幕 ----\n${tui.vt.text()}\n---- stderr ----\n${tui.stderr}`);
  return exit;
}
