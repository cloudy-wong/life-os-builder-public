#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseArgs, assertKnownFlags, exists, isInside, CliError, sha256 } from '../checks/lib/util.mjs';
import { writeManifest, collectPackageFiles, readPackageVersion } from '../checks/lib/manifest.mjs';
import { createZip, readZip } from '../checks/lib/zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const HELP = `life-os-builder 发布构建

用法：
  node scripts/build-release.mjs [--out <dir>] [--json]

行为：
  1. 把交付包复制到隔离临时目录（不修改源包，也不写源包 manifest.json）
  2. 在临时副本生成 manifest.json，运行 checks/verify_delivery.mjs 与 checks/selftest.mjs；任一失败则不产出发布包
  3. 生成 life-os-builder-<version>.zip 与 .sha256（ZIP 使用内置 store 实现，不依赖外部 zip 命令）
  4. 读回 ZIP 校验条目与哈希，清理临时副本

输出默认在 <package>/dist/。也可用 --out 指定目录（若在包内，只允许位于被 manifest 排除的目录如 dist/）。
源包可以是只读的；构建只读取它。`;

function runNode(root, script, name, timeout = 900000) {
  const res = spawnSync(process.execPath, [path.join(root, script)], { cwd: root, encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 32 * 1024 * 1024 });
  if (res.error) throw new CliError('CHECK_FAILED', `无法运行 ${name}：${res.error.message}`);
  if (res.status !== 0) {
    const out = `${res.stdout || ''}\n${res.stderr || ''}`.trim().split(/\r?\n/).slice(-25).join('\n');
    throw new CliError('CHECK_FAILED', `${name} 失败（退出码 ${res.status}）：\n${out}`, `进入隔离副本查看 node ${script} 的完整输出。`);
  }
  return res.status;
}

async function copyToStage(stageRoot) {
  for (const f of collectPackageFiles(ROOT)) {
    const dest = path.join(stageRoot, f.rel);
    if (!isInside(stageRoot, dest)) throw new CliError('BAD_PATH', `包内路径逃出临时构建目录：${f.rel}`);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.copyFile(f.abs, dest);
    // Source packages may be read-only; the isolated build copy must stay writable.
    try { await fsp.chmod(dest, 0o644); } catch { /* Windows may ignore chmod */ }
  }
}

async function main(argv) {
  const { positional, flags } = parseArgs(argv);
  if (flags.help) { process.stdout.write(HELP + '\n'); return 0; }
  if (positional.length > 0) throw new CliError('BAD_ARGS', `build-release 不接受位置参数：${positional.join(' ')}`);
  assertKnownFlags(flags, ['out', 'json', 'help']);
  const outFlag = flags.out;
  if (outFlag === true) throw new CliError('BAD_ARGS', '--out 需要一个目录');
  const outDir = typeof outFlag === 'string' ? path.resolve(process.cwd(), outFlag) : path.join(ROOT, 'dist');
  if (isInside(ROOT, outDir)) {
    const rel = path.relative(ROOT, outDir).split(path.sep).join('/');
    const first = rel.split('/')[0];
    if (!['dist', 'runs', 'life-os-run', '.cache'].includes(first)) {
      throw new CliError('BAD_OUT', `输出目录位于包内未被忽略的位置：${outDir}`, '使用默认 dist/，或把 --out 指向包外目录。');
    }
  }
  await fsp.mkdir(outDir, { recursive: true });
  const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'life-os-release-src-'));
  try {
    await copyToStage(stageRoot);
    const versionInfo = await readPackageVersion(stageRoot);
    const version = versionInfo.version;
    const skillText = await fsp.readFile(path.join(stageRoot, 'SKILL.md'), 'utf8');
    if (!/^---\n[\s\S]*?name:\s*life-os-builder\s*\n[\s\S]*?\n---/.test(skillText.replace(/\r\n/g, '\n'))) {
      throw new CliError('BAD_SKILL', 'SKILL.md frontmatter 无效');
    }
    // 1) materialize manifest in the isolated copy, then run real checks
    await writeManifest(stageRoot);
    runNode(stageRoot, 'checks/verify_delivery.mjs', 'verify_delivery');
    runNode(stageRoot, 'checks/selftest.mjs', 'selftest');
    // 2) package from the isolated copy
    const manifest = await writeManifest(stageRoot);
    const files = collectPackageFiles(stageRoot);
    const entries = files.map((f) => ({
      name: f.rel,
      data: fs.readFileSync(f.abs),
      mtime: fs.statSync(f.abs).mtime,
    }));
    entries.push({ name: 'manifest.json', data: fs.readFileSync(path.join(stageRoot, 'manifest.json')), mtime: fs.statSync(path.join(stageRoot, 'manifest.json')).mtime });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const zip = createZip(entries);
    const zipName = `${manifest.name}-${version}.zip`;
    const zipPath = path.join(outDir, zipName);
    const shaPath = `${zipPath}.sha256`;
    await fsp.writeFile(zipPath, zip);
    const zipHash = sha256(zip);
    await fsp.writeFile(shaPath, `${zipHash}  ${zipName}\n`, 'utf8');
    // 3) read back and verify
    const back = readZip(await fsp.readFile(zipPath));
    if (back.length !== entries.length) throw new CliError('ZIP_VERIFY_FAILED', `ZIP 条目数不符：${back.length} != ${entries.length}`);
    for (const entry of back) {
      const expected = entries.find((e) => e.name === entry.name);
      if (!expected) throw new CliError('ZIP_VERIFY_FAILED', `ZIP 含未知条目：${entry.name}`);
      if (sha256(expected.data) !== sha256(entry.data)) throw new CliError('ZIP_VERIFY_FAILED', `ZIP 条目内容不符：${entry.name}`);
    }
    const result = { ok: true, name: manifest.name, version, zipPath, sha256: zipHash, sha256File: shaPath, entries: entries.length, outDir };
    if (flags.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    else {
      process.stdout.write(`发布包已生成：${zipPath}\n`);
      process.stdout.write(`SHA256：${zipHash}\n`);
      process.stdout.write(`校验文件：${shaPath}\n`);
      process.stdout.write(`条目：${entries.length}；version=${version}\n`);
      process.stdout.write('源包未被修改；构建校验在隔离副本中进行。\n');
    }
    return 0;
  } finally {
    try { fs.rmSync(stageRoot, { recursive: true, force: true }); } catch { /* ignore */ }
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
