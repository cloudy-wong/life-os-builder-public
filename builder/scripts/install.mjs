#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseArgs, assertKnownFlags, optionalStringFlag, exists, ensureDir, isInside, readJson, CliError } from '../checks/lib/util.mjs';
import { collectPackageFiles, verifyManifest, readPackageVersion } from '../checks/lib/manifest.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_ROOT = path.resolve(HERE, '..');
const PACKAGE_NAME = 'life-os-builder';

const HELP = `life-os-builder 安装脚本

用法：
  node scripts/install.mjs install [--scope project|user] [--project-root <dir>] [--force]
  node scripts/install.mjs uninstall [--scope project|user] [--project-root <dir>] [--delete-runs]
  node scripts/install.mjs help

安装位置：
  project: <project-root>/.dsh/skills/life-os-builder（默认 project-root 为当前目录）
  user:    \${DSH_HOME:-~/.dsh}/skills/life-os-builder

规则：
  - 安装时校验源 manifest、SKILL.md frontmatter 与交付物检查。
  - 拒绝安装到源树内部。
  - 已存在目标时必须有 --force；升级只移除旧 manifest 登记且新版本不再包含的文件，
    不删除 runs/、life-os-run/ 或其他未登记数据。
  - uninstall 默认只移除 manifest 登记文件与 manifest 本身，不删除运行数据；
    --delete-runs 才会删除安装目录内顶层的 runs/ 与 life-os-run/（危险）。
`;

function targetRoot(flags) {
  const scope = optionalStringFlag(flags, 'scope') || 'project';
  if (!['project', 'user'].includes(scope)) throw new CliError('BAD_ARGS', `--scope 必须是 project 或 user，收到 ${scope}`);
  if (scope === 'user') {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    return { scope, base: path.join(home, 'skills'), dest: path.join(home, 'skills', PACKAGE_NAME) };
  }
  const projectRoot = path.resolve(process.cwd(), optionalStringFlag(flags, 'project-root') || '.');
  return { scope, projectRoot, base: path.join(projectRoot, '.dsh', 'skills'), dest: path.join(projectRoot, '.dsh', 'skills', PACKAGE_NAME) };
}

function checkSkillFrontmatter(text) {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!/^---\n[\s\S]*?name:\s*life-os-builder\s*\n[\s\S]*?\n---/.test(normalized)) {
    throw new CliError('BAD_SKILL', 'SKILL.md 缺少合法 frontmatter（name: life-os-builder）');
  }
}

async function verifyDelivery(root) {
  const script = path.join(root, 'checks', 'verify_delivery.mjs');
  const res = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  if (res.error) throw new CliError('VERIFY_FAILED', `无法运行 verify_delivery：${res.error.message}`);
  if (res.status !== 0) {
    const detail = `${res.stdout || ''}\n${res.stderr || ''}`.trim().split(/\r?\n/).slice(-12).join('\n');
    throw new CliError('VERIFY_FAILED', `交付物检查失败（退出码 ${res.status}）：\n${detail}`, '先修复源包并重新构建 manifest。');
  }
}

async function copyFileSafe(src, destRoot, rel) {
  const dest = path.resolve(destRoot, rel);
  if (!isInside(destRoot, dest)) throw new CliError('BAD_PATH', `文件路径逃出安装目录：${rel}`);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  // Unlink/replace first so upgrading an installation whose files were made read-only still works.
  await fsp.rm(dest, { force: true });
  await fsp.copyFile(src, dest);
  // Keep installed files writable for future in-place upgrades; do not preserve read-only source modes.
  try { await fsp.chmod(dest, 0o644); } catch { /* Windows may ignore chmod */ }
}

async function cmdInstall(flags) {
  assertKnownFlags(flags, ['scope', 'project-root', 'force', 'help', 'json']);
  const target = targetRoot(flags);
  const dest = target.dest;
  if (isInside(SOURCE_ROOT, dest)) {
    throw new CliError('BAD_DEST', `拒绝安装到源树内部：${dest}`, '选择源树之外的 project-root 或 user scope。');
  }
  if (dest === SOURCE_ROOT) throw new CliError('BAD_DEST', '安装目标不能是源包本身');
  let pkg;
  let versionInfo;
  try {
    versionInfo = await readPackageVersion(SOURCE_ROOT);
    pkg = versionInfo.pkg;
  } catch (err) {
    throw new CliError('BAD_SOURCE', `无法读取源包版本：${err.message}`);
  }
  const manifestCheck = await verifyManifest(SOURCE_ROOT);
  if (!manifestCheck.ok) throw new CliError('BAD_SOURCE', `源包 manifest 校验失败：${manifestCheck.errors.slice(0, 6).join('；')}`, '先运行 node checks/verify_delivery.mjs 并重建 manifest。');
  const skillText = await fsp.readFile(path.join(SOURCE_ROOT, 'SKILL.md'), 'utf8');
  checkSkillFrontmatter(skillText);

  if (exists(dest)) {
    if (!flags.force) throw new CliError('DEST_EXISTS', `安装目标已存在：${dest}`, '确认要替换请加 --force；已有 runs 数据将被保留。');
    const oldManifestPath = path.join(dest, 'manifest.json');
    if (!exists(oldManifestPath)) {
      throw new CliError('UNKNOWN_INSTALL', `目标已存在但没有 manifest.json，拒绝覆盖未知目录：${dest}`, '手动移走该目录，或改用新的 project-root/user scope。');
    }
  }
  let oldPaths = new Set();
  if (exists(dest)) {
    try {
      const old = await readJson(path.join(dest, 'manifest.json'), 'installed manifest');
      if (Array.isArray(old.files)) oldPaths = new Set(old.files.map((f) => f.path).filter((p) => typeof p === 'string'));
    } catch {
      oldPaths = new Set();
    }
  }
  await fsp.mkdir(dest, { recursive: true });
  const sourceFiles = collectPackageFiles(SOURCE_ROOT);
  const newSet = new Set(sourceFiles.map((f) => f.rel));
  newSet.add('manifest.json');
  for (const f of sourceFiles) await copyFileSafe(f.abs, dest, f.rel);
  await copyFileSafe(path.join(SOURCE_ROOT, 'manifest.json'), dest, 'manifest.json');
  // Remove only files that were managed by the old manifest and are no longer in the new package.
  for (const oldRel of oldPaths) {
    if (newSet.has(oldRel)) continue;
    let abs;
    try { abs = path.resolve(dest, oldRel); } catch { continue; }
    if (!isInside(dest, abs)) continue;
    try {
      const st = await fsp.lstat(abs);
      if (st.isFile() || st.isSymbolicLink()) await fsp.rm(abs, { force: true });
    } catch {
      // already gone
    }
  }
  const installedCheck = await verifyManifest(dest);
  if (!installedCheck.ok) throw new CliError('INSTALL_VERIFY_FAILED', `安装副本校验失败：${installedCheck.errors.slice(0, 5).join('；')}`);
  checkSkillFrontmatter(await fsp.readFile(path.join(dest, 'SKILL.md'), 'utf8'));
  await verifyDelivery(dest);
  const result = {
    ok: true,
    scope: target.scope,
    dest,
    version: versionInfo.version,
    files: sourceFiles.length + 1,
    preservedUnmanaged: exists(path.join(dest, 'runs')) || exists(path.join(dest, 'life-os-run')),
  };
  if (flags.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else {
    process.stdout.write(`已安装 DSH skill：${dest}\n`);
    process.stdout.write(`  scope=${target.scope}${target.projectRoot ? ` project-root=${target.projectRoot}` : ''}\n`);
    process.stdout.write('下一次 DSH 技能目录刷新后可发现（无需修改 profile）；新会话可直接加载 life-os-builder。\n');
    process.stdout.write(`  version=${versionInfo.version}; files=${result.files}\n`);
    process.stdout.write(`  controller: node ${path.join(dest, 'checks', 'lifeos.mjs')} help\n`);
  }
  return 0;
}

async function removeEmptyDirs(root, skipNames) {
  const walk = async (dir) => {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return false; }
    let remaining = 0;
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (skipNames.has(entry.name)) { remaining += 1; continue; }
        await walk(path.join(dir, entry.name));
      }
    }
    try { entries = await fsp.readdir(dir); } catch { return false; }
    if (entries.length === 0 && dir !== root) {
      try { await fsp.rmdir(dir); } catch { /* ignore */ }
    }
    return entries.length === 0;
  };
  await walk(root);
}

async function cmdUninstall(flags) {
  assertKnownFlags(flags, ['scope', 'project-root', 'delete-runs', 'help', 'json']);
  const target = targetRoot(flags);
  const dest = target.dest;
  if (!exists(dest)) throw new CliError('NOT_INSTALLED', `未找到安装目录：${dest}`);
  const manifestPath = path.join(dest, 'manifest.json');
  if (!exists(manifestPath)) throw new CliError('UNKNOWN_INSTALL', `安装目录缺少 manifest.json，拒绝自动删除：${dest}`, '手动检查并移除该目录。');
  const manifest = await readJson(manifestPath, 'installed manifest');
  const files = Array.isArray(manifest.files) ? manifest.files : [];
  let removed = 0;
  for (const item of files) {
    const rel = item?.path;
    if (typeof rel !== 'string') continue;
    const abs = path.resolve(dest, rel);
    if (!isInside(dest, abs)) continue;
    try {
      const st = await fsp.lstat(abs);
      if (st.isFile() || st.isSymbolicLink()) { await fsp.rm(abs, { force: true }); removed += 1; }
    } catch { /* already gone */ }
  }
  await fsp.rm(manifestPath, { force: true });
  let deletedRuns = false;
  if (flags['delete-runs']) {
    for (const name of ['runs', 'life-os-run']) {
      const dir = path.join(dest, name);
      if (exists(dir)) { await fsp.rm(dir, { recursive: true, force: true }); deletedRuns = true; }
    }
  }
  await removeEmptyDirs(dest, new Set(['runs', 'life-os-run', 'dist', 'node_modules', '.git', '.cache']));
  let destStillExists = exists(dest);
  if (destStillExists) {
    const left = await fsp.readdir(dest);
    if (left.length === 0) {
      await fsp.rmdir(dest).catch(() => {});
      destStillExists = false;
    }
  }
  const result = { ok: true, scope: target.scope, dest, removedFiles: removed, deletedRuns, destStillExists };
  if (flags.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else {
    process.stdout.write(`已卸载：${dest}\n`);
    process.stdout.write(`  移除 ${removed} 个 manifest 登记文件；运行数据默认保留${deletedRuns ? '（已按 --delete-runs 删除顶层 runs）' : ''}。\n`);
    if (destStillExists) process.stdout.write('  安装目录仍有未管理文件（可能是 runs/ 或用户数据），已保留。\n');
  }
  return 0;
}

async function main(argv) {
  const { positional, flags } = parseArgs(argv);
  if (flags.help || positional.length === 0) { process.stdout.write(HELP + '\n'); return 0; }
  if (flags.help) { process.stdout.write(HELP + '\n'); return 0; }
  if (positional.length > 1) throw new CliError('BAD_ARGS', `多余参数：${positional.slice(1).join(' ')}`);
  const cmd = positional[0];
  switch (cmd) {
    case 'help': process.stdout.write(HELP + '\n'); return 0;
    case 'install': return cmdInstall(flags);
    case 'uninstall': return cmdUninstall(flags);
    default: throw new CliError('UNKNOWN_COMMAND', `未知命令：${cmd}`, '使用 install、uninstall 或 help。');
  }
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((err) => {
  if (err instanceof CliError) {
    process.stderr.write(`错误 [${err.code}]: ${err.message}\n`);
    if (err.hint) process.stderr.write(`建议: ${err.hint}\n`);
    process.exitCode = err.exitCode || 1;
  } else {
    process.stderr.write(`内部错误: ${err?.message || err}\n`);
    process.exitCode = 1;
  }
});
