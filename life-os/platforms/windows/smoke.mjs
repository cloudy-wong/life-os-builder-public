#!/usr/bin/env node
// Windows 平台冒烟：校验安装/启动脚本 → 以临时 APPDATA 运行 install.ps1 → 通过生成的 life-os.cmd 启动真实 TUI（80x24 虚拟终端）
// → 创建任务、Ctrl-Q 退出、重启后数据保持 → 写日志。非 Windows 宿主直接失败并说明原因。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { spawnTui, createTaskViaTui, quitTui, sleep } from '../shared/tui-driver.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(here, '..', '..');
// 证据日志不写进仓库/交付目录：由控制器运行时（LIFE_OS_RUN）落在运行目录，独立运行则落在系统临时目录。
const evidenceDir = process.env.LIFE_OS_RUN ? path.join(process.env.LIFE_OS_RUN, 'evidence', 'platforms', 'smoke') : path.join(os.tmpdir(), 'life-os-smoke');
fs.mkdirSync(evidenceDir, { recursive: true });
const logPath = path.join(evidenceDir, 'platform_windows.log');
console.log(`日志文件：${logPath}`);
const logs = [];
function log(msg) { const line = `[${new Date().toISOString()}] ${msg}`; logs.push(line); console.log(msg); }
function saveLog() { try { fs.writeFileSync(logPath, `${logs.join('\n')}\n`, 'utf8'); } catch { /* ignore */ } }
const results = [];
function check(name, cond, detail = '') {
  const ok = Boolean(cond);
  results.push({ name, ok });
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

async function main() {
  log(`platform_windows smoke 开始（Node ${process.version}，${process.platform} ${process.arch}）`);
  if (process.platform !== 'win32') {
    log(`UNVERIFIED 非 Windows 宿主（当前 ${process.platform} ${process.arch}）：无法真实运行 PowerShell 安装器与 life-os.cmd 启动器。`);
    log('请在 Windows 10/11 x64（Windows Terminal 或 PowerShell 7）上运行：node platforms/windows/smoke.mjs');
    saveLog();
    process.exitCode = 1;
    return;
  }

  const installScript = path.join(here, 'install.ps1');
  const devLauncher = path.join(here, 'life-os.cmd');
  check('存在 Windows 安装脚本 install.ps1', fs.existsSync(installScript) && fs.readFileSync(installScript, 'utf8').includes('bin\\life-os.mjs'));
  check('存在源码树启动器 life-os.cmd', fs.existsSync(devLauncher) && fs.readFileSync(devLauncher, 'utf8').includes('bin\\life-os.mjs'));

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-win-smoke-'));
  const appData = path.join(tmpRoot, 'appdata');
  const localAppData = path.join(tmpRoot, 'local');
  const userProfile = path.join(tmpRoot, 'user');
  const installDir = path.join(localAppData, 'Programs', 'life-os');
  const dataDir = path.join(appData, 'life-os');
  for (const d of [appData, localAppData, userProfile, dataDir]) fs.mkdirSync(d, { recursive: true });
  const env = { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData, USERPROFILE: userProfile, HOME: userProfile };
  for (const k of ['LIFE_OS_HOME', 'DSH_LIFEOS_HOME', 'LIFE_OS_WEB_TOKEN', 'LIFE_OS_WEB_HOST', 'DSH_LIFEOS_VIEW']) delete env[k];
  env.DSH_LIFEOS_FORCE_TUI = '1'; env.DSH_LIFEOS_NO_COLOR = '1'; env.NO_COLOR = '1';

  let tui = null;
  try {
    // ---------- 1) 运行安装脚本（无需管理员；仅写入临时 InstallDir/DataDir；-NoAddToPath 保证不改真实用户 PATH） ----------
    const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', installScript, '-InstallDir', installDir, '-DataDir', dataDir, '-NoAddToPath'], {
      cwd: workspaceRoot, env, encoding: 'utf8', timeout: 120000, windowsHide: true,
    });
    if (ps.error) log(`powershell spawn: ${ps.error.message}`);
    log(`install stdout:\n${(ps.stdout || '').trim()}`);
    if (ps.stderr && ps.stderr.trim()) log(`install stderr:\n${ps.stderr.trim()}`);
    check('install.ps1 成功退出（code=0，无需管理员）', ps.status === 0, `status=${ps.status}`);
    const launcher = path.join(installDir, 'life-os.cmd');
    const appDir = path.join(installDir, 'app');
    check('安装器报告已安装并生成 life-os.cmd', (ps.stdout || '').includes('Installed life-os') && fs.existsSync(launcher), launcher);
  check('安装目录包含应用运行时（bin/core/features/services/extensions/platforms/windows）', ['bin/life-os.mjs', 'core/app.mjs', 'core/tui/theme.mjs', 'core/tui/layout.mjs', 'core/tui/design-tokens.mjs', 'core/tui/components.mjs', 'features/registry.mjs', 'services/context.mjs', 'extensions', 'platforms/windows/install.ps1', 'platforms/windows/life-os.cmd', 'package.json'].every((p) => fs.existsSync(path.join(appDir, p))));
  check('安装目录不包含已移除的 Web 版本（platforms/web 与 web 子命令）', !fs.existsSync(path.join(appDir, 'platforms', 'web')) && !fs.readFileSync(path.join(appDir, 'bin', 'life-os.mjs'), 'utf8').includes('runWeb'));
    const launcherText = fs.existsSync(launcher) ? fs.readFileSync(launcher, 'utf8') : '';
    // PowerShell 的 GetFullPath 会把 8.3 短路径（如 ADMINI~1）规范化为长路径，两种写法指向同一目录。
    const dataDirLong = fs.realpathSync.native(dataDir);
    const launcherHasDataDir = launcherText.toLowerCase().includes(dataDir.toLowerCase()) || launcherText.toLowerCase().includes(dataDirLong.toLowerCase());
    check('生成的启动器调用 app\\bin\\life-os.mjs 并默认使用自定义数据目录', launcherText.includes('app\\bin\\life-os.mjs') && launcherText.includes('LIFE_OS_HOME') && launcherHasDataDir);
    const dataDirCreated = fs.existsSync(dataDir);
    check('安装器创建数据目录（%APPDATA%\\life-os 约定）', dataDirCreated, dataDir);

    const comspec = process.env.ComSpec || 'cmd.exe';
    const runLauncher = (args) => spawnSync(comspec, ['/d', '/s', '/c', `"${launcher}" ${args}`], { cwd: tmpRoot, env, encoding: 'utf8', timeout: 30000, windowsHide: true, windowsVerbatimArguments: true });
    const ver = runLauncher('--version');
    log(`launcher --version stdout: ${(ver.stdout || '').trim()}${ver.stderr ? ` stderr: ${ver.stderr.trim()}` : ''}`);
    check('生成的 life-os.cmd 可从任意工作目录运行（--version）', ver.status === 0 && (ver.stdout || '').includes('1.0.2'), `status=${ver.status}`);

    // ---------- 2) 首次启动：经 launcher → cmd → node bin/life-os.mjs，真实 TUI 80x24 ----------
    tui = spawnTui(comspec, ['/d', '/s', '/c', `"${launcher}"`], { cwd: tmpRoot, env, windowsVerbatimArguments: true });
    await createTaskViaTui(tui, '买牛奶', { expectCount: 1 });
    check('经 life-os.cmd 启动的 80x24 TUI：新建任务「买牛奶」并保存成功', true);
    await quitTui(tui);
    check('Ctrl-Q 退出，TUI 进程退出码 0', true);
    tui = null;
    const files = fs.existsSync(dataDir) ? fs.readdirSync(dataDir) : [];
    log(`data dir after first run: ${files.join(', ') || '(empty)'}`);
    check('任务已写入 %APPDATA%\\life-os 数据目录（重启前落盘）', files.length > 0);

    // ---------- 3) 重启后数据保持 ----------
    tui = spawnTui(comspec, ['/d', '/s', '/c', `"${launcher}"`], { cwd: tmpRoot, env, windowsVerbatimArguments: true });
    await tui.waitFor('重启后首屏今日概览', (t) => t.includes('今日概览') && /进行中\s*1\s*项/.test(t));
    check('重启后今日概览显示「进行中 1 项」', true);
    tui.write('\t');
    await tui.waitFor('重启后任务列表', (t) => t.includes('全部任务 · 排序') && t.includes('买牛奶') && /进行中\s*1(?!\d)/.test(t));
    check('重启后任务列表中「买牛奶」仍在（进行中 1）', true);
    tui.write('\x1b[Z'); // Shift-Tab 回到今日概览
    await tui.waitFor('Shift-Tab 回到今日概览', (t) => t.includes('今日概览') && /进行中\s*1\s*项/.test(t));
    await quitTui(tui);
    check('重启后的 Ctrl-Q 退出码 0', true);
    tui = null;

    // ---------- 4) 共享 TUI 冒烟：数字直达、左右上下文导航、主题循环/持久化、多尺寸与高频 resize ----------
    // 与 platform_windows 使用同一份工作区运行时与真实子进程；结果与日志一并保留在本平台日志中。
    const smokeRun = spawnSync(process.execPath, [path.join(workspaceRoot, 'scripts', 'tui-smoke.mjs')], {
      cwd: workspaceRoot, env, encoding: 'utf8', timeout: 180000, windowsHide: true,
    });
    const smokeTail = (smokeRun.stdout || '').trim().split(/\r?\n/).slice(-4).join('\n');
    log(`tui-smoke 退出码=${smokeRun.status}${smokeRun.stderr ? ` stderr=${smokeRun.stderr.trim().slice(0, 800)}` : ''}`);
    if (smokeTail) log(`tui-smoke 输出摘要：\n${smokeTail}`);
    check('TUI 冒烟（默认赛博朋克、数字 1-9/0、浏览态左右键、表单内左右键、主题循环、9 种尺寸、2400 次 resize）全部通过', smokeRun.status === 0 && /TUI 冒烟测试通过/.test(smokeRun.stdout || ''));

    // ---------- 5) 真实 Windows 控制台窗口 resize/缩放压力 ----------
    // 弹出真实的 ConsoleWindowClass / Windows Terminal 窗口，用 Win32 MoveWindow/ShowWindow 改真实窗口尺寸，
    // 由 conhost 向 Node 派发真实 resize；记录控制台类型、尺寸序列、退出码。无桌面会话/CI 窗口不可用时如实记 SKIP。
    const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const realHelper = path.join(here, 'real-console-resize.ps1');
    const realEnv = { ...env };
    delete realEnv.DSH_LIFEOS_NO_COLOR; delete realEnv.NO_COLOR; // 真实控制台走默认赛博朋克彩色路径
    delete realEnv.DSH_LIFEOS_HOME; delete realEnv.LIFE_OS_HOME; delete realEnv.DSH_LIFEOS_VIEW;
    const realRun = spawnSync(psExe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', realHelper,
      '-NodePath', process.execPath, '-AppEntry', path.join(workspaceRoot, 'bin', 'life-os.mjs'), '-WorkDir', workspaceRoot], {
      cwd: workspaceRoot, env: realEnv, encoding: 'utf8', timeout: 180000, windowsHide: true,
    });
    let real = null;
    const realLines = String(realRun.stdout || '').trim().split(/\r?\n/).filter(Boolean);
    try { real = JSON.parse(realLines[realLines.length - 1] || ''); } catch { /* 下面按失败处理 */ }
    if (real) {
      const sizes = Array.isArray(real.sizes) ? real.sizes : [];
      const maxW = sizes.reduce((m, e) => Math.max(m, (e.actual && e.actual.w) || 0), 0);
      const maxH = sizes.reduce((m, e) => Math.max(m, (e.actual && e.actual.h) || 0), 0);
      log(`真实控制台窗口证据：status=${real.status} consoleType=${real.consoleType} pid=${real.pid} hwnd=${real.windowHandle} initial=${JSON.stringify(real.initialRect)} deterministicResizes=${real.deterministicResizes} rapidMoves=${sizes.filter((e) => e.op === 'move').length} maximize/restore=${sizes.filter((e) => e.op === 'maximize').length}/${sizes.filter((e) => e.op === 'restore').length} maxWindowPx=${maxW}x${maxH} aliveAfterStress=${real.aliveAfterStress} exitCode=${real.exitCode} dataDirUsed=${real.dataDirUsed} gracefulCtrlC attached=${real.gracefulInterruptAttached} sent=${real.gracefulInterruptSent}`);
    }
    if (realRun.error) log(`真实控制台 helper 启动错误：${realRun.error.message}`);
    {
      const okReal = Boolean(real) && real.status === 'passed' && real.aliveAfterStress === true && real.exitCode === 0
        && real.deterministicResizes === 6 && Array.isArray(real.sizes)
        && real.sizes.filter((e) => e.op === 'move').length === 86
        && real.sizes.filter((e) => e.op === 'maximize').length === 8
        && real.sizes.filter((e) => e.op === 'restore').length === 8;
      const unavailable = Boolean(real) && real.status === 'unavailable';
      const detail = real
        ? (unavailable
          ? `UNVERIFIED：真实 Windows 控制台窗口不可用（${real.reason || '无交互式桌面会话'}），未取得真实 resize 证据；本命令按契约非零失败，不伪造通过`
          : `${real.consoleType || 'unknown'} 6 次确定尺寸 + 80 次快速连续 resize（含 8 次最大化/还原），进程存活=${real.aliveAfterStress}，真实 Ctrl-C 退出码=${real.exitCode}${real.error ? `，错误=${real.error}` : ''}`)
        : `helper 输出无法解析：stdout=${String(realRun.stdout || '').slice(0, 300)} stderr=${String(realRun.stderr || '').slice(0, 300)}`;
      check('真实 Windows 控制台窗口高频缩放/最大化还原不崩溃，整帧重绘后 Ctrl-C 退出码 0', okReal, detail);
    }

    const failed = results.filter((r) => !r.ok);
    const passed = results.length - failed.length;
    log(`platform_windows smoke 完成：${passed} 通过，${failed.length} 失败，共 ${results.length} 项；日志：${logPath}`);
    if (failed.length > 0) { log(`失败项：${failed.map((f) => f.name).join('；')}`); process.exitCode = 1; } else process.exitCode = 0;
  } finally {
    try { tui?.kill(); } catch { /* ignore */ }
    await sleep(120);
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); } catch { /* ignore */ }
    saveLog();
  }
}

main().catch((err) => {
  log(`FAIL platform_windows smoke 异常：${err && err.stack ? err.stack : err}`);
  log(`platform_windows smoke 失败：${results.filter((r) => r.ok).length}/${results.length} 项通过`);
  saveLog();
  process.exitCode = 1;
});
