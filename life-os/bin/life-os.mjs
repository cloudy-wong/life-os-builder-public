#!/usr/bin/env node
// life-os 命令行入口：默认启动 TUI；子命令提供 doctor / version / help。
import process from 'node:process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { App, APP_VERSION } from '../core/app.mjs';
import { createCoreBus } from '../core/registry.mjs';
import { openServices, resolveDataDir } from '../services/context.mjs';
import { isProcessAlive } from '../core/storage/fsutil.mjs';
import { TerminalAdapter } from '../core/terminal.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const serviceRoot = path.resolve(here, '..');

function usage() {
  return [
    `life-os ${APP_VERSION} — 本地优先的 TUI 个人生活与工作管理系统`,
    '',
    '用法：',
    '  life-os [tui] [--home <数据目录>]      启动 TUI 应用（默认）',
    '  life-os doctor [--home <数据目录>] [--json] [--fix-lock]   检查数据目录、存储诊断与可写性（--fix-lock 仅在持有进程已退出时清理陈旧锁）',
    '  life-os version                        显示版本',
    '  life-os help                           显示本帮助',
    '',
    '环境变量：',
    '  DSH_LIFEOS_HOME        数据目录（等价于 --home）',
    '  DSH_LIFEOS_VIEW        启动时打开的视图 id（如 tasks/habits/plans/notes/projects/files/code/alarms/trash/settings）',
    '  DSH_LIFEOS_NO_COLOR=1  关闭颜色（ANSI 样式）',
    '  NO_COLOR=1             同上',
    '',
    '默认数据目录：Windows %APPDATA%\\life-os；Linux $XDG_DATA_HOME/life-os 或 ~/.local/share/life-os',
    '在应用内按 F1 或 ? 查看快捷键；Ctrl-P 打开命令面板；Ctrl-Q 退出。',
  ].join('\n');
}

export function parseArgs(argv) {
  const out = { _: [], home: null, json: false, help: false, version: false, fixLock: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--version' || a === '-v') out.version = true;
    else if (a === '--json') out.json = true;
    else if (a === '--fix-lock') out.fixLock = true;
    else if (a === '--home' || a === '--data-dir') { out.home = argv[i + 1] || null; i += 1; }
    else if (a.startsWith('--home=')) out.home = a.slice('--home='.length);
    else if (a.startsWith('-')) { out.unknown = a; }
    else out._.push(a);
  }
  return out;
}

function fixStaleLock(home) {
  // 仅清理“持有进程已不存在”的锁；存活进程持有的锁绝不强删。
  const lockFile = path.join(home, 'lock');
  let raw;
  try { raw = fs.readFileSync(lockFile, 'utf8'); } catch { return { action: 'none', message: '没有锁文件' }; }
  let holder = null;
  try { holder = JSON.parse(raw); } catch { holder = null; }
  const pid = holder && Number.isInteger(holder.pid) ? holder.pid : null;
  if (pid !== null && pid !== process.pid && isProcessAlive(pid)) {
    return { action: 'refused', pid, message: `锁由存活进程 ${pid} 持有，拒绝清理；请先关闭该进程。` };
  }
  fs.rmSync(lockFile, { force: true });
  return { action: 'removed', pid, message: '已清理陈旧锁' };
}

function doctor(home, json, fixLock = false) {
  let result;
  try {
    const targetHome = home || resolveDataDir();
    let lockFix = null;
    if (fixLock) {
      lockFix = fixStaleLock(targetHome);
      if (lockFix.action === 'refused') {
        result = { ok: false, version: APP_VERSION, node: process.version, platform: process.platform, home: targetHome, error: lockFix.message, lockFix };
        if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        else process.stdout.write(`life-os doctor v${result.version}\n  数据目录: ${result.home}\n  ✗ ${lockFix.message}\n`);
        return 1;
      }
    }
    const services = openServices({ home: targetHome });
    const d = services.store.diagnostics();
    services.close();
    const dir = services.home;
    let writable = false;
    try {
      const probe = path.join(dir, `.write-probe-${process.pid}`);
      fs.writeFileSync(probe, 'ok'); fs.rmSync(probe, { force: true }); writable = true;
    } catch { writable = false; }
    result = { ok: writable && d.warnings.length === 0, version: APP_VERSION, node: process.version, platform: process.platform, writable, home: dir, schemaVersion: d.schemaVersion, revision: d.revision, counts: d.counts, warnings: d.warnings, migratedFrom: d.migratedFrom || null, recovery: d.recovery || null };
    if (fixLock) result.lockFix = lockFix;
  } catch (err) {
    result = { ok: false, version: APP_VERSION, node: process.version, platform: process.platform, error: err && err.message ? err.message : String(err) };
  }
  if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else {
    process.stdout.write(`life-os doctor v${result.version} (Node ${result.node}, ${result.platform})\n`);
    if (result.error) process.stdout.write(`  ✗ ${result.error}\n`);
    else {
      process.stdout.write(`  数据目录: ${result.home}\n  可写: ${result.writable ? '是' : '否'}\n  schema: v${result.schemaVersion}  revision: ${result.revision}\n`);
      process.stdout.write(`  记录数: ${Object.entries(result.counts).filter(([k]) => k !== 'settings' && k !== 'meta').map(([k, v]) => `${k}=${v}`).join(' ')}\n`);
      if (result.warnings.length) for (const w of result.warnings) process.stdout.write(`  ! ${w.message || JSON.stringify(w)}\n`);
      process.stdout.write(result.ok ? '  ✓ 正常\n' : '  ✗ 存在问题\n');
    }
  }
  return result.ok ? 0 : 1;
}

async function main() {
  const raw = process.argv.slice(2);
  const args = parseArgs(raw);
  if (args.version) { process.stdout.write(`${APP_VERSION}\n`); return 0; }
  if (args.help) { process.stdout.write(`${usage()}\n`); return 0; }
  const cmd = args._[0] || 'tui';
  if (args.unknown) { process.stderr.write(`未知选项：${args.unknown}\n运行 life-os help 查看用法。\n`); return 2; }
  if (cmd === 'help') { process.stdout.write(`${usage()}\n`); return 0; }
  if (cmd === 'version') { process.stdout.write(`${APP_VERSION}\n`); return 0; }
  const home = args.home || process.env.DSH_LIFEOS_HOME || resolveDataDir();
  if (cmd === 'doctor') return doctor(home, args.json, args.fixLock);
  if (cmd !== 'tui') { process.stderr.write(`未知命令：${cmd}\n运行 life-os help 查看用法。\n`); return 2; }
  if (!process.stdout.isTTY && process.env.DSH_LIFEOS_FORCE_TUI !== '1') {
    process.stderr.write('life-os TUI 需要在交互式终端中运行（stdout 不是 TTY）。可改用 `life-os doctor` 检查数据目录（自动化测试可设置 DSH_LIFEOS_FORCE_TUI=1 通过管道驱动）。\n');
    return 2;
  }
  let services;
  try {
    services = openServices({ home });
  } catch (err) {
    process.stderr.write(`无法打开数据目录：${err && err.message ? err.message : err}\n`);
    return 1;
  }
  const bus = createCoreBus();
  const noColor = process.env.DSH_LIFEOS_NO_COLOR === '1' || process.env.NO_COLOR === '1';
  const initialSize = new TerminalAdapter().size;
  const app = new App({
    services, store: services.store, bus, serviceRoot,
    cols: initialSize.cols, rows: initialSize.rows,
    env: process.env, interactive: true,
  });
  if (noColor) { app.color = false; app._applyTheme(); }
  const { registerFeatures } = await import('../features/registry.mjs');
  await registerFeatures(app.ctx);
  if (app.views.size === 0) {
    process.stderr.write('没有注册任何视图，无法启动。\n');
    services.close();
    return 1;
  }
  try {
    await app.setInitialView(process.env.DSH_LIFEOS_VIEW || app.store.settings().defaultView);
  } catch {
    await app.setInitialView(null);
  }
  const onSig = () => { try { app.stop(0); } catch { /* ignore */ } };
  process.on('SIGINT', onSig);
  process.on('SIGTERM', onSig);
  process.on('uncaughtException', (err) => {
    try { app.stop(1); } catch { /* ignore */ }
    try { services.close(); } catch { /* ignore */ }
    process.stderr.write(`life-os 发生未捕获错误：${err && err.stack ? err.stack : err}\n`);
    process.exit(1);
  });
  const code = await app.start();
  try { if (app.extHost && typeof app.extHost.disposeAll === 'function') app.extHost.disposeAll(); } catch { /* 扩展清理失败不阻塞退出 */ }
  try { services.close(); } catch (err) { process.stderr.write(`关闭存储时出错：${err.message}\n`); }
  return typeof code === 'number' ? code : 0;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().then((code) => { process.exitCode = code; }).catch((err) => {
    process.stderr.write(`life-os 启动失败：${err && err.stack ? err.stack : err}\n`);
    process.exitCode = 1;
  });
}
