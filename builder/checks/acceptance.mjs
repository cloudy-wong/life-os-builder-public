#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseArgs, sha256, sha256FileSync, exists, isInside, CliError } from './lib/util.mjs';
import { collectPackageFiles } from './lib/manifest.mjs';
import { readZip } from './lib/zip.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'life-os-acceptance-'));

function runProc(cwd, args, label, timeout = 600000) {
  const res = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (res.error) throw new CliError('ACCEPTANCE_FAILED', `${label} 无法运行：${res.error.message}`);
  if (res.status !== 0) {
    const out = `${res.stdout || ''}\n${res.stderr || ''}`.trim().split(/\r?\n/).slice(-25).join('\n');
    throw new CliError('ACCEPTANCE_FAILED', `${label} 失败（退出码 ${res.status}）：\n${out}`);
  }
  return res;
}

async function main(argv) {
  const { flags } = parseArgs(argv);
  const steps = [];
  const step = (name, detail = '') => { steps.push({ name, ok: true, detail }); process.stdout.write(`PASS ${name}${detail ? ' — ' + detail : ''}\n`); };

  // 1) current package checks
  runProc(ROOT, ['checks/verify_delivery.mjs'], 'verify_delivery');
  step('source verify_delivery');

  // 2) clean copy (without runs/dist/excluded dirs)
  const clean = path.join(TMP, 'package');
  await fsp.mkdir(clean, { recursive: true });
  for (const f of collectPackageFiles(ROOT)) {
    const dest = path.join(clean, f.rel);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.copyFile(f.abs, dest);
  }
  await fsp.copyFile(path.join(ROOT, 'manifest.json'), path.join(clean, 'manifest.json'));
  runProc(clean, ['checks/verify_delivery.mjs'], 'clean verify_delivery');
  step('clean copy verify_delivery');

  // 3) release build in clean copy; this runs verify_delivery + selftest too
  const manifestBeforeBuild = sha256FileSync(path.join(clean, 'manifest.json'));
  const outDir = path.join(TMP, 'release');
  const build = runProc(clean, ['scripts/build-release.mjs', '--out', outDir, '--json'], 'build_release');
  const buildInfo = JSON.parse(build.stdout.trim());
  if (sha256FileSync(path.join(clean, 'manifest.json')) !== manifestBeforeBuild) {
    throw new CliError('ACCEPTANCE_FAILED', 'build-release 不应修改源包 manifest.json');
  }
  step('build-release 不修改源包');
  const zipPath = buildInfo.zipPath;
  if (!exists(zipPath)) throw new CliError('ACCEPTANCE_FAILED', 'build-release 未生成 ZIP');
  const zipHash = sha256(fs.readFileSync(zipPath));
  if (zipHash !== buildInfo.sha256) throw new CliError('ACCEPTANCE_FAILED', 'ZIP 哈希与 build-release 输出不一致');
  const shaFile = `${zipPath}.sha256`;
  if (!exists(shaFile)) throw new CliError('ACCEPTANCE_FAILED', '缺少 .sha256 文件');
  const shaLine = fs.readFileSync(shaFile, 'utf8').trim();
  if (!shaLine.startsWith(zipHash + '  ')) throw new CliError('ACCEPTANCE_FAILED', '.sha256 内容格式/哈希不符');
  step('build-release ZIP + sha256', path.basename(zipPath));

  // 4) read back ZIP, extract, verify extracted package
  const entries = readZip(fs.readFileSync(zipPath));
  const names = entries.map((e) => e.name);
  if (new Set(names).size !== names.length) throw new CliError('ACCEPTANCE_FAILED', 'ZIP 含重名条目');
  for (const name of names) {
    if (name.includes('..') || path.isAbsolute(name)) throw new CliError('ACCEPTANCE_FAILED', `ZIP 条目路径非法：${name}`);
  }
  const extracted = path.join(TMP, 'extracted');
  for (const entry of entries) {
    const dest = path.join(extracted, entry.name);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.writeFile(dest, entry.data);
  }
  if (!exists(path.join(extracted, 'manifest.json'))) throw new CliError('ACCEPTANCE_FAILED', 'ZIP 缺少 manifest.json');
  runProc(extracted, ['checks/verify_delivery.mjs'], 'extracted verify_delivery');
  step('ZIP 解压后 verify_delivery', `${entries.length} 个条目`);

  // 5) install from extracted package, run doctor from installed copy, uninstall
  const projectRoot = path.join(TMP, 'project');
  runProc(extracted, ['scripts/install.mjs', 'install', '--scope', 'project', '--project-root', projectRoot], 'install from extracted');
  const installed = path.join(projectRoot, '.dsh', 'skills', 'life-os-builder');
  if (!exists(path.join(installed, 'checks', 'lifeos.mjs'))) throw new CliError('ACCEPTANCE_FAILED', '安装副本缺少控制器');
  runProc(installed, ['checks/lifeos.mjs', 'doctor', '--json'], 'installed doctor');
  step('安装副本 doctor');
  runProc(extracted, ['scripts/install.mjs', 'uninstall', '--scope', 'project', '--project-root', projectRoot], 'uninstall');
  step('uninstall');

  // 6) zip should not contain transient directories or target app artifacts
  for (const bad of ['dist/', 'runs/', 'life-os-run/', 'node_modules/', '.git/']) {
    if (names.some((n) => n === bad.slice(0, -1) || n.startsWith(bad))) {
      throw new CliError('ACCEPTANCE_FAILED', `ZIP 含不应发布的目录：${bad}`);
    }
  }
  step('ZIP 不含 runs/dist/暂存目录');

  const result = { ok: true, steps, zip: zipPath, sha256: zipHash, entries: entries.length };
  if (flags.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else {
    process.stdout.write(`acceptance: PASS（${steps.length} 步）\n`);
    process.stdout.write(`ZIP: ${zipPath}\nSHA256: ${zipHash}\n`);
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  return 0;
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((err) => {
  process.stderr.write(`acceptance FAIL: ${err?.message || err}\n`);
  process.stderr.write(`临时目录保留：${TMP}\n`);
  process.exitCode = 1;
});
