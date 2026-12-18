#!/usr/bin/env node
// Arch Linux 平台冒烟：仅在真实 Arch 系 Linux 上校验 PKGBUILD/install.sh，用隔离的 XDG 目录真实启动 80x24 TUI 并验证持久化。
// 非 Linux（或非 Arch 系发行版）必须非零退出并输出未验证原因；绝不伪造通过。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { spawnTui, createTaskViaTui, quitTui, sleep } from '../shared/tui-driver.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(here, '..', '..');
const evidenceDir = path.join(here, 'evidence');
fs.mkdirSync(evidenceDir, { recursive: true });
const logPath = path.join(evidenceDir, 'platform_arch.log');
const logs = [];
function log(msg) { const line = `[${new Date().toISOString()}] ${msg}`; logs.push(line); console.log(msg); }
function saveLog() { try { fs.writeFileSync(logPath, `${logs.join('\n')}\n`, 'utf8'); } catch { /* ignore */ } }
const results = [];
function check(name, cond, detail = '') {
  const ok = Boolean(cond); results.push({ name, ok });
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

function readOsRelease() {
  try {
    const text = fs.readFileSync('/etc/os-release', 'utf8');
    const out = {};
    for (const line of text.split('\n')) { const m = /^([A-Z_]+)="?([^"\n]*)"?$/.exec(line.trim()); if (m) out[m[1]] = m[2]; }
    return out;
  } catch { return {}; }
}

async function main() {
  log(`platform_arch smoke 开始（Node ${process.version}，${process.platform} ${process.arch}）`);
  if (process.platform !== 'linux') {
    log(`UNVERIFIED 非 Linux 宿主（当前 ${process.platform} ${process.arch}）：无法真实运行 Arch 安装脚本、XDG 数据目录与 80x24 TUI 流程。`);
    log('请在 Arch Linux 环境（物理机/虚拟机/容器）中运行：node platforms/arch/smoke.mjs');
    saveLog();
    process.exitCode = 1;
    return;
  }

  const osr = readOsRelease();
  const id = String(osr.ID || '').toLowerCase();
  const like = String(osr.ID_LIKE || '').toLowerCase();
  const isArch = id === 'arch' || id === 'archarm' || id === 'manjaro' || /\barch\b/.test(like);
  log(`os-release: ID=${id || '(unknown)'} ID_LIKE=${like || '(none)'} PRETTY_NAME=${osr.PRETTY_NAME || '(unknown)'}`);

  const pkgbuild = path.join(here, 'PKGBUILD');
  const installScript = path.join(here, 'install.sh');
  const pkgText = fs.readFileSync(pkgbuild, 'utf8');
  const pkgCheck = spawnSync('bash', ['-n', pkgbuild], { encoding: 'utf8' });
  check('PKGBUILD 通过 bash 语法检查', pkgCheck.status === 0, (pkgCheck.stderr || pkgCheck.error?.message || '').trim());
  check('PKGBUILD 声明包名/版本/依赖（life-os、nodejs>=20、MIT）', /^pkgname=life-os$/m.test(pkgText) && /^pkgver=1\.0\.0$/m.test(pkgText) && /depends=\('nodejs>=20'\)/.test(pkgText) && /license=\('MIT'\)/.test(pkgText));
  check('PKGBUILD 提供 package() 且运行不要求 root', /^package\(\) \{/m.test(pkgText) && pkgText.includes('exec node /opt/life-os/bin/life-os.mjs'));
  const instCheck = spawnSync('sh', ['-n', installScript], { encoding: 'utf8' });
  check('install.sh 通过 sh 语法检查', instCheck.status === 0, (instCheck.stderr || '').trim());

  if (!isArch) {
    check('宿主为 Arch 系 Linux 发行版（用于验证 pacman/makepkg 路径）', false, `当前 ID=${id || 'unknown'}；未验证 Arch 打包与安装流程，不作通过结论`);
    log('UNVERIFIED 非 Arch 系 Linux：仅完成脚本语法检查；请在 Arch Linux 环境运行本命令以获得有效结论。');
    saveLog();
    process.exitCode = 1;
    return;
  }
  const makepkg = spawnSync('bash', ['-lc', 'command -v makepkg >/dev/null 2>&1 && echo yes || echo no'], { encoding: 'utf8' });
  check('Arch 环境具备 makepkg（pacman 包提供）', (makepkg.stdout || '').includes('yes'), '缺少 makepkg 时请安装 base-devel 后重试');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lifeos-arch-smoke-'));
  const home = path.join(tmpRoot, 'home');
  const xdgData = path.join(tmpRoot, 'xdg-data');
  const xdgConfig = path.join(tmpRoot, 'xdg-config');
  const xdgState = path.join(tmpRoot, 'xdg-state');
  const binDir = path.join(tmpRoot, 'bin');
  const appDir = path.join(xdgData, 'life-os', 'app');
  for (const d of [home, xdgData, xdgConfig, xdgState, binDir]) fs.mkdirSync(d, { recursive: true });
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: xdgData, XDG_CONFIG_HOME: xdgConfig, XDG_STATE_HOME: xdgState, XDG_BIN_HOME: binDir };
  for (const k of ['LIFE_OS_HOME', 'DSH_LIFEOS_HOME', 'DSH_LIFEOS_VIEW']) delete env[k];
  env.NO_COLOR = '1'; env.DSH_LIFEOS_NO_COLOR = '1';
  let tui = null;
  try {
    const inst = spawnSync('sh', [installScript, '--app-dir', appDir, '--bin-dir', binDir], { cwd: workspaceRoot, env, encoding: 'utf8', timeout: 120000 });
    if (inst.stdout) log(`install stdout:\n${inst.stdout.trim()}`);
    if (inst.stderr) log(`install stderr:\n${inst.stderr.trim()}`);
    check('install.sh 用户级安装成功（不需要 root）', inst.status === 0, `status=${inst.status}`);
    const launcher = path.join(binDir, 'life-os');
    check('生成可执行启动器并安装应用运行时', fs.existsSync(launcher) && fs.existsSync(path.join(appDir, 'bin', 'life-os.mjs')) && fs.existsSync(path.join(appDir, 'core', 'app.mjs')) && fs.existsSync(path.join(appDir, 'services', 'context.mjs')));
    const ver = spawnSync(launcher, ['--version'], { env, encoding: 'utf8', timeout: 30000 });
    check('启动器可运行并从任意目录输出正确版本', ver.status === 0 && (ver.stdout || '').trim() === '1.0.0', `status=${ver.status} out=${(ver.stdout || '').trim()}`);
    const dataDir = path.join(xdgData, 'life-os');

    tui = spawnTui(launcher, [], { cwd: tmpRoot, env });
    await createTaskViaTui(tui, '买牛奶', { expectCount: 1 });
    check('经启动器运行的 80x24 TUI（XDG 数据目录）：新建任务「买牛奶」并保存', true);
    await quitTui(tui);
    tui = null;
    const files = fs.existsSync(dataDir) ? fs.readdirSync(dataDir) : [];
    log(`data dir after first run: ${files.join(', ') || '(empty)'}`);
    check('数据写入 XDG_DATA_HOME/life-os（重启前落盘）', fs.existsSync(path.join(dataDir, 'data.json')));

    tui = spawnTui(launcher, [], { cwd: tmpRoot, env });
    await tui.waitFor('重启后首屏今日概览', (t) => t.includes('今日概览') && /进行中\s*1\s*项/.test(t));
    check('重启后今日概览显示「进行中 1 项」', true);
    tui.write('\t');
    await tui.waitFor('重启后任务列表', (t) => t.includes('全部任务 · 排序') && t.includes('买牛奶') && /进行中\s*1(?!\d)/.test(t));
    check('重启后任务列表中「买牛奶」仍在（进行中 1）', true);
    tui.write('\x1b[Z');
    await tui.waitFor('Shift-Tab 回到今日概览', (t) => t.includes('今日概览') && /进行中\s*1\s*项/.test(t));
    await quitTui(tui);
    tui = null;
    check('重启后的 Ctrl-Q 退出码 0', true);

    const failed = results.filter((r) => !r.ok);
    log(`platform_arch smoke 完成：${results.length - failed.length}/${results.length} 项通过；日志：${logPath}`);
    if (failed.length > 0) { log(`失败项：${failed.map((f) => f.name).join('；')}`); process.exitCode = 1; } else process.exitCode = 0;
  } finally {
    try { tui?.kill(); } catch { /* ignore */ }
    await sleep(120);
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 }); } catch { /* ignore */ }
    saveLog();
  }
}

main().catch((err) => {
  log(`FAIL platform_arch smoke 异常：${err && err.stack ? err.stack : err}`);
  log(`platform_arch smoke 失败：${results.filter((r) => r.ok).length}/${results.length} 项通过`);
  saveLog();
  process.exitCode = 1;
});
