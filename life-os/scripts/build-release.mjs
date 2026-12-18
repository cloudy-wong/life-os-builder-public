#!/usr/bin/env node
// 发布构建：生成两端版本化产物（Windows zip、Arch Linux tar.gz）、SHA-256 校验和与发布清单。
// 两端共享同一份 TUI 源码；各归档只携带自身平台入口与 shared 驱动。
// 运行时验证状态独立读取平台证据：Windows 在本机真实验证；Arch Linux 仅构建并做归档/权限/篡改校验，
// 没有真实宿主证据时清单如实标记 unverified。
// 零外部依赖：ZIP 由 scripts/zip.mjs 写 STORED 条目，tar.gz 由 scripts/tar.mjs 写确定性 ustar + gzip。
// 用法：node scripts/build-release.mjs            构建并写出 dist/ 与 artifacts/release-manifest.json
//       node scripts/build-release.mjs --verify   从源码重新计算并与已写出的产物/清单/校验和逐字节比对
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { collectTree, createZip, readZip } from './zip.mjs';
import { createTarGz, readTarGz } from './tar.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const ARTIFACTS = path.join(ROOT, 'artifacts');
const MANIFEST_FILE = path.join(ARTIFACTS, 'release-manifest.json');
const VERIFY = process.argv.includes('--verify');
const failures = [];
const fail = (msg) => { failures.push(msg); console.error(`✗ ${msg}`); };

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// ---------- 1. 版本与元数据一致性 ----------
let pkg = null;
try { pkg = readJson('package.json'); } catch (err) { fail(`package.json 无法解析：${err.message}`); }
const version = pkg?.version;
if (!version || !/^\d+\.\d+\.\d+([-.][0-9A-Za-z.-]+)?$/.test(version)) fail(`package.json 版本非法：${version}`);
if (pkg && pkg.name !== 'life-os') fail(`package.json name 应为 life-os，实际为 ${pkg.name}`);
if (version) {
  const appSrc = fs.readFileSync(path.join(ROOT, 'core', 'app.mjs'), 'utf8');
  const m = appSrc.match(/export const APP_VERSION\s*=\s*['"]([^'"]+)['"]/);
  if (!m) fail('core/app.mjs 中找不到 APP_VERSION'); else if (m[1] !== version) fail(`core/app.mjs APP_VERSION=${m[1]} 与 package.json 版本 ${version} 不一致`);
  const changelog = fs.existsSync(path.join(ROOT, 'CHANGELOG.md')) ? fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8') : '';
  if (!changelog.includes(`## [${version}]`)) fail(`CHANGELOG.md 缺少当前版本条目 ## [${version}]`);
}

// ---------- 2. 许可证、文档清单 ----------
const REQUIRED_DOCS = ['README.md', 'docs/user-guide.md', 'docs/platforms.md', 'docs/architecture.md', 'docs/developer-guide.md'];
const RECOMMENDED_DOCS = ['CHANGELOG.md', 'LICENSE', 'docs/shortcuts.md', 'docs/backup-restore.md', 'docs/troubleshooting.md', 'docs/quality.md', 'docs/security.md', 'docs/extensions.md'];
for (const rel of [...REQUIRED_DOCS, ...RECOMMENDED_DOCS]) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) { fail(`缺少发布文档：${rel}`); continue; }
  if (fs.statSync(abs).size < 200) fail(`发布文档过短或为空：${rel}`);
}
const license = fs.existsSync(path.join(ROOT, 'LICENSE')) ? fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8') : '';
if (license && !/MIT License/.test(license)) fail('LICENSE 不是预期的 MIT 许可证文本');

// ---------- 3. 平台验证证据（只读取真实记录，未验证的平台不写成 passed） ----------
// 证据来自当前运行目录（gate 以 LIFE_OS_RUN 传入）；独立运行时可显式设置 LIFE_OS_PLATFORM_EVIDENCE。
const evidencePath = process.env.LIFE_OS_PLATFORM_EVIDENCE
  ? path.resolve(process.env.LIFE_OS_PLATFORM_EVIDENCE)
  : process.env.LIFE_OS_RUN
    ? path.resolve(process.env.LIFE_OS_RUN, 'artifacts', 'platform-evidence.json')
    : path.resolve(ROOT, '..', 'artifacts', 'platform-evidence.json');
let platformEvidence = {};
try { platformEvidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8')).platforms || {}; } catch { platformEvidence = {}; }
function statusFor(key, verification) {
  const ev = platformEvidence[key];
  return ev && ev.status === 'passed' && ev.verified !== false && ev.command === verification ? 'passed' : 'unverified';
}

/** 两端产物定义：artifact 路径遵循 docs/developer-guide.md 的发布构建表。 */
function specs() {
  return [
    {
      key: 'windows', verification: 'platform_windows', format: 'zip',
      artifact: `dist/life-os-windows-${version}.zip`,
      platformDirs: ['windows', 'shared'],
      label: 'Windows 10/11 用户级安装包（应用 + platforms/windows 启动器与安装脚本）',
    },
    {
      key: 'arch', verification: 'platform_arch', format: 'tar.gz',
      artifact: `dist/life-os-arch-${version}.tar.gz`,
      platformDirs: ['arch', 'shared'],
      label: 'Arch Linux 源码发行包（应用 + platforms/arch 安装脚本与 PKGBUILD）',
    },
  ];
}

// ---------- 4. 收集应用文件（固定排序；跳过符号链接/构建输出/测试产物） ----------
const APP_DIRS = ['bin', 'core', 'features', 'services', 'extensions', 'platforms', 'scripts', 'docs', 'test'];
const APP_FILES = ['package.json', 'README.md', 'LICENSE', 'CHANGELOG.md'];
function collectAppEntries(prefix) {
  const entries = [];
  for (const file of APP_FILES) {
    const abs = path.join(ROOT, file);
    if (!fs.existsSync(abs)) { fail(`应用文件缺失：${file}`); continue; }
    entries.push({ path: `${prefix}/${file}`, data: fs.readFileSync(abs), mode: 0o644 });
  }
  for (const dir of APP_DIRS) {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) { fail(`应用目录缺失：${dir}`); continue; }
    entries.push({ path: `${prefix}/${dir}/`, dir: true, mode: 0o755 });
    entries.push(...collectTree(abs, `${prefix}/${dir}`, {
      skip: (rel) => rel.split('/').some((part) => part === '.git' || part === 'node_modules' || part === 'evidence' || part.startsWith('tmp-') || part.startsWith('dev-')),
    }));
  }
  return entries;
}

const PREFIX = `life-os-${version}`;
/** 生成平台产物的内存字节（每次调用都从当前源码重新计算，确保 --verify 真正复算）。 */
function buildAll() {
  const allEntries = collectAppEntries(PREFIX);
  // 每个平台的产物只携带自身平台目录 + 共享终端驱动；应用本体为 TUI（bin/core/features/...）。
  const platformEntries = (spec) => {
    const keep = new Set(spec.platformDirs);
    return allEntries.filter((e) => {
      const rel = e.path.slice(PREFIX.length + 1);
      if (rel !== 'platforms' && !rel.startsWith('platforms/')) return true;
      const parts = rel.split('/');
      return parts.length < 2 || keep.has(parts[1]);
    });
  };
  const platformFiles = {
    windows: [`${PREFIX}/platforms/windows/install.ps1`, `${PREFIX}/platforms/windows/life-os.cmd`, `${PREFIX}/platforms/windows/smoke.mjs`],
    arch: [`${PREFIX}/platforms/arch/install.sh`, `${PREFIX}/platforms/arch/PKGBUILD`, `${PREFIX}/platforms/arch/smoke.mjs`],
  };
  return specs().map((spec) => {
    const entries = platformEntries(spec);
    const expected = [
      `${PREFIX}/bin/life-os.mjs`, `${PREFIX}/package.json`, `${PREFIX}/core/app.mjs`,
      `${PREFIX}/platforms/shared/vterm.mjs`, `${PREFIX}/platforms/shared/tui-driver.mjs`,
      ...platformFiles[spec.key],
      `${PREFIX}/README.md`, `${PREFIX}/LICENSE`, `${PREFIX}/CHANGELOG.md`,
    ];
    const present = new Set(entries.filter((e) => !e.dir).map((e) => e.path));
    for (const p of expected) if (!present.has(p)) fail(`${spec.artifact} 归档缺少关键文件：${p}`);
    // 已移除的 Web 与其他平台目录不得混入该平台产物。
    const foreign = ['windows', 'web', 'arch', 'android'].filter((d) => !spec.platformDirs.includes(d));
    for (const d of foreign) if ([...present].some((p) => p.startsWith(`${PREFIX}/platforms/${d}/`))) fail(`${spec.artifact} 混入了其他平台的目录 platforms/${d}/`);
    let buf;
    let listed;
    if (spec.format === 'tar.gz') {
      buf = createTarGz(entries);
      // readTarGz 返回的目录路径不带结尾斜杠，这里归一成 zip 读取器的形状再统一比对。
      listed = readTarGz(buf).map((e) => (e.dir && !e.path.endsWith('/') ? { ...e, path: `${e.path}/` } : e));
    } else {
      buf = createZip(entries);
      listed = readZip(buf);
    }
    // 回读归档并校验：条目数与文件集合一致，关键文件内容可读。
    const filesInArchive = listed.filter((e) => !e.dir).map((e) => e.path).sort();
    const filesExpected = entries.filter((e) => !e.dir).map((e) => e.path).sort();
    if (filesInArchive.length !== filesExpected.length || filesInArchive.some((p, i) => p !== filesExpected[i])) fail(`${spec.artifact} 回读后的文件清单与源文件清单不一致`);
    for (const p of expected) {
      const item = listed.find((e) => e.path === p);
      if (!item) fail(`${spec.artifact} 中缺少 ${p}`);
    }
    const pkgItem = listed.find((e) => e.path === `${PREFIX}/package.json`);
    if (pkgItem && JSON.parse(pkgItem.data.toString('utf8')).version !== version) fail(`${spec.artifact} 中的 package.json 版本不符`);
    const platformDir = spec.platformDirs[0];
    if (!listed.some((e) => e.path.startsWith(`${PREFIX}/platforms/${platformDir}/`))) fail(`${spec.artifact} 缺少 platforms/${platformDir}/ 目录`);
    // 安装脚本与 CLI 入口在归档中必须保留可执行位（ZIP 外部属性 / tar 头 mode）。
    for (const item of listed.filter((e) => !e.dir && (e.path.endsWith('.sh') || e.path.endsWith('/bin/life-os.mjs')))) {
      if ((item.mode & 0o111) === 0) fail(`${spec.artifact} 中 ${item.path} 缺少可执行位（mode=${item.mode.toString(8)}）`);
    }
    return { spec, buf, fileCount: filesInArchive.length, sha256: sha256(buf) };
  });
}

let built = [];
try { built = buildAll(); } catch (err) { fail(`构建异常：${err.stack || err.message}`); }

// ---------- 5. 校验和文件与发布清单（每次都从 built 计算） ----------
const sumsText = built.map((b) => `${b.sha256}  ${path.basename(b.spec.artifact)}`).join('\n') + '\n';
const manifest = {
  schema_version: 1,
  name: 'life-os',
  version,
  platforms: {},
  docs: REQUIRED_DOCS,
  license: 'LICENSE',
  changelog: 'CHANGELOG.md',
};
for (const b of built) {
  const status = statusFor(b.spec.key, b.spec.verification);
  manifest.platforms[b.spec.key] = {
    status,
    format: b.spec.format,
    artifact: b.spec.artifact,
    sha256: b.sha256,
    verification: b.spec.verification,
    ...(status === 'passed' ? {} : { note: '产物已按确定性规则构建并校验；该平台尚未在本机获得真实运行验证，详见平台证据。' }),
  };
}

if (failures.length > 0) { console.error(`\n✗ 发布构建失败：${failures.length} 个问题`); process.exit(1); }

if (!VERIFY) {
  // 在空目录中重新生成：先清空脚本独占的 dist/，再写出全部产物。
  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  for (const b of built) fs.writeFileSync(path.join(ROOT, b.spec.artifact), b.buf);
  fs.writeFileSync(path.join(DIST, 'SHA256SUMS.txt'), sumsText, 'utf8');
  fs.writeFileSync(MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`✓ 已生成 ${built.length} 个平台产物与发布清单（life-os ${version}）`);
} else {
  // 复算：与磁盘上的产物、SHA256SUMS.txt、manifest 逐字节/逐字段比对。
  let existingManifest = null;
  try { existingManifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')); } catch { fail('artifacts/release-manifest.json 不存在或无法解析，请先运行构建'); }
  const existingSums = fs.existsSync(path.join(DIST, 'SHA256SUMS.txt')) ? fs.readFileSync(path.join(DIST, 'SHA256SUMS.txt'), 'utf8') : '';
  if (existingSums !== sumsText) fail('dist/SHA256SUMS.txt 与复算结果不一致');
  for (const b of built) {
    const diskPath = path.join(ROOT, b.spec.artifact);
    if (!fs.existsSync(diskPath)) { fail(`复算失败：产物不存在 ${b.spec.artifact}`); continue; }
    const disk = fs.readFileSync(diskPath);
    if (!disk.equals(b.buf)) fail(`复算失败：${b.spec.artifact} 与从当前源码重新构建的字节不一致（不可复现或源码已变更）`);
    if (sha256(disk) !== b.sha256) fail(`复算失败：${b.spec.artifact} SHA-256 不符`);
    const entry = existingManifest?.platforms?.[b.spec.key];
    if (!entry) { fail(`发布清单缺少平台 ${b.spec.key}`); continue; }
    if (entry.sha256 !== b.sha256) fail(`发布清单中 ${b.spec.key} 的 sha256 与产物不符`);
    if (entry.artifact !== b.spec.artifact) fail(`发布清单中 ${b.spec.key} 的 artifact 路径不符`);
    if (entry.format !== b.spec.format) fail(`发布清单中 ${b.spec.key} 的 format 与预期不符`);
    if (entry.verification !== b.spec.verification) fail(`发布清单中 ${b.spec.key} 的 verification 与预期不符`);
    if (entry.status !== manifest.platforms[b.spec.key].status) fail(`发布清单中 ${b.spec.key} 的 status 与平台证据不符`);
    if (!/^[0-9a-f]{64}$/.test(entry.sha256 || '')) fail(`发布清单中 ${b.spec.key} 的 sha256 格式非法`);
  }
  for (const b of built) {
    // 每个平台的校验和都必须独立出现在 SHA256SUMS.txt 中。
    if (!existingSums.split('\n').some((line) => line.startsWith(`${b.sha256}  `))) fail(`SHA256SUMS.txt 缺少 ${path.basename(b.spec.artifact)} 的校验和`);
  }
  if (existingManifest) {
    if (existingManifest.version !== version || existingManifest.name !== 'life-os') fail('发布清单的 name/version 与 package.json 不一致');
    for (const rel of REQUIRED_DOCS) {
      if (!Array.isArray(existingManifest.docs) || !existingManifest.docs.includes(rel)) fail(`发布清单 docs 缺少 ${rel}`);
      if (!fs.existsSync(path.join(ROOT, rel))) fail(`发布清单中的文档不存在：${rel}`);
    }
    if (existingManifest.license !== 'LICENSE' || !fs.existsSync(path.join(ROOT, 'LICENSE'))) fail('发布清单缺少许可证');
    if (!fs.existsSync(path.join(ROOT, 'CHANGELOG.md'))) fail('缺少 CHANGELOG.md');
    const keys = Object.keys(existingManifest.platforms || {}).sort();
    const requiredKeys = specs().map((s) => s.key).sort();
    for (const k of requiredKeys) if (!keys.includes(k)) fail(`发布清单缺少平台条目 ${k}`);
    for (const k of keys) if (!requiredKeys.includes(k)) fail(`发布清单包含范围外平台条目 ${k}（仅允许 ${requiredKeys.join('、')}）`);
  }
  if (failures.length > 0) { console.error(`\n✗ 发布复算失败：${failures.length} 个问题`); process.exit(1); }
  console.log(`✓ 复算通过：两端产物与发布清单逐字节可复现（life-os ${version}）`);
}

// ---------- 6. 汇总输出 ----------
const manifestForPrint = VERIFY ? JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) : manifest;
console.log('\n平台产物：');
for (const b of built) {
  const st = manifestForPrint.platforms[b.spec.key].status;
  console.log(`  ${st === 'passed' ? '✓' : '•'} ${b.spec.artifact}  ${b.buf.length} 字节  ${b.fileCount} 个文件  sha256=${b.sha256}  [${b.spec.key}: ${st}]`);
}
console.log(`  • artifacts/release-manifest.json（版本 ${version}，文档 ${REQUIRED_DOCS.length} 项，许可证 LICENSE，变更记录 CHANGELOG.md）`);
console.log(`  • dist/SHA256SUMS.txt（${built.length} 条校验和）`);
const unverified = built.filter((b) => manifestForPrint.platforms[b.spec.key].status !== 'passed').map((b) => b.spec.key);
if (unverified.length > 0) {
  console.warn(`\n⚠ 以下平台的产物已构建并通过归档完整性/哈希/可复现校验，但尚未获得真实平台运行验证，清单中如实标记为 unverified：${unverified.join('、')}`);
}
