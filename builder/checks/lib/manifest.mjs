import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  PACKAGE_EXCLUDED_NAMES,
  PACKAGE_EXCLUDED_FILES,
  ROLE_BY_TOP,
  PACKAGE_NAME,
  TOP_LEVEL_ALLOWED,
} from './constants.mjs';
import { sha256, toPosix, exists, readJsonSync, readJson, CliError } from './util.mjs';

export function readPackageVersion(packageRoot) {
  const pkg = readJsonSync(path.join(packageRoot, 'package.json'), 'package.json');
  const versionFile = path.join(packageRoot, 'VERSION');
  const versionText = fs.readFileSync(versionFile, 'utf8').trim();
  return { pkg, version: pkg.version, versionText };
}

export function roleFor(rel) {
  const posix = toPosix(rel);
  const parts = posix.split('/');
  const name = parts[parts.length - 1];
  if (parts.length === 1) {
    if (name === 'AGENTS.md' || name === 'SKILL.md' || name === 'INDEX.md' || name === 'START-HERE.md' || name === 'README.md') return 'entry';
    if (name === 'package.json' || name === 'VERSION') return 'metadata';
    if (name === 'LICENSE') return 'license';
    return 'file';
  }
  return ROLE_BY_TOP[parts[0]] || 'file';
}

export function collectPackageFiles(packageRoot) {
  const files = [];
  const walk = (dir, relBase) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (relBase === '' && PACKAGE_EXCLUDED_NAMES.has(entry.name)) continue;
        walk(abs, rel);
      } else if (entry.isFile()) {
        if (PACKAGE_EXCLUDED_FILES.has(entry.name)) continue;
        if (rel === 'manifest.json') continue;
        files.push({ rel: toPosix(rel), abs });
      }
    }
  };
  walk(packageRoot, '');
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return files;
}

export const DEFAULT_TASK_CHECKS = [
  {
    name: '结构、manifest、链接、行数与目标规范校验',
    command: 'node checks/verify_delivery.mjs',
    script: 'checks/verify_delivery.mjs',
    evidence: 'node checks/verify_delivery.mjs',
  },
  {
    name: '控制器自测（有效与无效夹具）',
    command: 'node checks/selftest.mjs',
    script: 'checks/selftest.mjs',
    evidence: 'node checks/selftest.mjs',
  },
  {
    name: '安装、发布 ZIP 与干净环境验收',
    command: 'node checks/acceptance.mjs',
    script: 'checks/acceptance.mjs',
    evidence: 'node checks/acceptance.mjs',
  },
];

export async function buildManifest(packageRoot) {
  const { version, versionText } = readPackageVersion(packageRoot);
  if (versionText !== version) throw new CliError('VERSION_MISMATCH', `VERSION=${versionText} 与 package.json version=${version} 不一致`);
  const files = collectPackageFiles(packageRoot);
  const manifestFiles = files.map((f) => ({
    path: f.rel,
    role: roleFor(f.rel),
    sha256: sha256(fs.readFileSync(f.abs)),
    version,
  }));
  const manifest = {
    schema_version: 1,
    name: PACKAGE_NAME,
    version,
    entry: 'AGENTS.md',
    skill: 'SKILL.md',
    controller: 'checks/lifeos.mjs',
    license: 'LICENSE',
    target_contract: 'seed/life-os.contract.json',
    scope: '本轮交付 life-os-builder 编排器；执行者在 <run>/workspace 生成完整生产级 life-os；不包含预写的 life-os 成品。',
    non_goals: [
      '不包含 life-os 源码或预编译 exe/归档包',
      '控制器不调用模型、不管理凭据、不自动启动 DSH 会话',
      '不实现云账号、云同步、多人协作与托管服务',
    ],
    task_checks: DEFAULT_TASK_CHECKS,
    files: manifestFiles,
  };
  return { manifest, files };
}

export async function writeManifest(packageRoot) {
  const { manifest } = await buildManifest(packageRoot);
  await fsp.writeFile(path.join(packageRoot, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

export async function verifyManifest(packageRoot) {
  const errors = [];
  const manifestPath = path.join(packageRoot, 'manifest.json');
  if (!exists(manifestPath)) return { ok: false, errors: ['缺少 manifest.json'], files: [] };
  let manifest;
  try {
    manifest = await readJson(manifestPath, 'manifest.json');
  } catch (err) {
    return { ok: false, errors: [err.message], files: [] };
  }
  let pkg;
  try {
    pkg = await readJson(path.join(packageRoot, 'package.json'), 'package.json');
  } catch (err) {
    return { ok: false, errors: [err.message], files: [] };
  }
  let versionText = '';
  try { versionText = fs.readFileSync(path.join(packageRoot, 'VERSION'), 'utf8').trim(); } catch { versionText = ''; }
  if (manifest.name !== PACKAGE_NAME) errors.push(`manifest.name 应为 ${PACKAGE_NAME}`);
  if (manifest.version !== pkg.version || manifest.version !== versionText) errors.push('package.json / VERSION / manifest.version 不一致');
  for (const key of ['entry', 'skill', 'controller']) {
    if (typeof manifest[key] !== 'string' || !exists(path.join(packageRoot, manifest[key]))) errors.push(`manifest.${key} 指向的文件不存在`);
  }
  if (manifest.schema_version !== 1) errors.push('manifest.schema_version 必须为 1');
  if (!Array.isArray(manifest.files)) return { ok: false, errors: [...errors, 'manifest.files 必须是数组'], files: [] };
  const listed = new Map();
  for (const item of manifest.files) {
    if (!item || typeof item.path !== 'string') {
      errors.push('manifest.files 存在无 path 条目');
      continue;
    }
    if (listed.has(item.path)) errors.push(`manifest.files 路径重复：${item.path}`);
    listed.set(item.path, item);
    const abs = path.join(packageRoot, item.path);
    if (!exists(abs) || !fs.statSync(abs).isFile()) errors.push(`manifest 列出的文件不存在：${item.path}`);
    else if (sha256(fs.readFileSync(abs)) !== item.sha256) errors.push(`manifest 哈希不匹配：${item.path}`);
  }
  const actual = collectPackageFiles(packageRoot);
  for (const f of actual) {
    if (!listed.has(f.rel)) errors.push(`文件未登记在 manifest：${f.rel}`);
  }
  for (const rel of listed.keys()) {
    if (!actual.some((f) => f.rel === rel)) errors.push(`manifest 列出但包内不存在：${rel}`);
  }
  for (const rel of actual.map((f) => f.rel)) {
    const top = rel.split('/')[0];
    if (!TOP_LEVEL_ALLOWED.has(top)) errors.push(`出现未允许的顶层条目：${top}`);
  }
  if (!Array.isArray(manifest.task_checks) || manifest.task_checks.length === 0) errors.push('manifest.task_checks 不能为空');
  else {
    for (const check of manifest.task_checks) {
      if (!check || typeof check.script !== 'string' || !check.script.trim()) errors.push('task_check 缺少 script');
      else if (!exists(path.join(packageRoot, check.script))) errors.push(`task_check script 不存在：${check.script}`);
      if (!check.command || !check.evidence) errors.push('task_check 缺少 command/evidence');
    }
  }
  return { ok: errors.length === 0, errors, manifest, files: actual.map((f) => f.rel) };
}
