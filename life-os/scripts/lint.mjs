#!/usr/bin/env node
// lint：语法检查、版本/脚本一致性、依赖为空、禁用模式、交付物完整性。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const warnings = [];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git', 'artifacts', '.life-os']);

function fail(message) { failures.push(message); }
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      walk(path.join(dir, ent.name), out);
    } else if (ent.isFile()) out.push(path.relative(ROOT, path.join(dir, ent.name)).split(path.sep).join('/'));
  }
  return out;
}

const files = walk(ROOT);
const jsFiles = files.filter((f) => /\.(mjs|js)$/.test(f));

// 1) Node 版本
const major = Number(process.versions.node.split('.')[0]);
if (major < 20) fail(`Node.js 版本过低：${process.versions.node}（要求 >= 20）`);

// 2) 语法检查（全部 .mjs/.js）
for (const rel of jsFiles) {
  const r = spawnSync(process.execPath, ['--check', path.join(ROOT, rel)], { encoding: 'utf8' });
  if (r.status !== 0) fail(`语法错误：${rel}\n${(r.stderr || '').split('\n').slice(0, 6).join('\n')}`);
}

// 3) package.json
let pkg;
try { pkg = JSON.parse(read('package.json')); } catch (e) { fail(`package.json 无法解析：${e.message}`); }
if (pkg) {
  if (pkg.type !== 'module') fail('package.json 的 type 必须是 module');
  if (pkg.license !== 'MIT') fail('package.json 的 license 必须为 MIT');
  if (pkg.engines?.node !== '>=20') fail(`package.json engines.node 应为 ">=20"，实际 ${JSON.stringify(pkg.engines?.node)}`);
  if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) fail(`运行时依赖必须为空，发现：${Object.keys(pkg.dependencies).join(', ')}`);
  if (pkg.devDependencies && Object.keys(pkg.devDependencies).length > 0) warnings.push('devDependencies 非空（约定为零依赖开发）');
  if (pkg.bin?.['life-os'] !== 'bin/life-os.mjs') fail('package.json bin.life-os 应指向 bin/life-os.mjs');
  for (const [name, cmd] of Object.entries(pkg.scripts || {})) {
    if (!/^node\s+(--test\s+)?[\w./*-]+\.m?js(\s|$)/.test(cmd)) { warnings.push(`scripts.${name} 不是直接 node 脚本：${cmd}`); continue; }
    const target = cmd.split(/\s+/).find((t) => /\.m?js$/.test(t) && !t.startsWith('-'));
    if (target && !target.includes('*') && !fs.existsSync(path.join(ROOT, target))) fail(`scripts.${name} 指向的文件不存在：${target}`);
  }
  for (const f of pkg.files || []) {
    if (!fs.existsSync(path.join(ROOT, f))) fail(`package.json files 列出的路径不存在：${f}`);
  }
}

// 4) 版本一致性
const appVersion = (read('core/app.mjs').match(/APP_VERSION\s*=\s*'([^']+)'/) || [])[1];
const changelogTop = (read('CHANGELOG.md').match(/^## \[([^\]]+)\]/m) || [])[1];
if (!appVersion) fail('core/app.mjs 缺少 APP_VERSION');
if (pkg && appVersion && pkg.version !== appVersion) fail(`版本不一致：package.json=${pkg.version}，core/app.mjs APP_VERSION=${appVersion}`);
if (pkg && pkg.version !== changelogTop) fail(`版本不一致：package.json=${pkg.version}，CHANGELOG 顶部=${changelogTop}`);
if (!/^## \[Unreleased\]/m.test(read('CHANGELOG.md')) && changelogTop) warnings.push('CHANGELOG 顶部不是 Unreleased（发布时允许）');

// 5) 禁用模式（仅应用代码；测试/脚本/扩展示例允许测试性字符串）
const APP_PREFIXES = ['core/', 'services/', 'features/', 'bin/', 'extensions/example-hello/'];
const FORBIDDEN = [
  { re: /(^|[^.\w$])eval\s*\(/, msg: 'eval(' },
  { re: /\bnew\s+Function\s*\(/, msg: 'new Function(' },
  { re: /(^|[^\w.])require\s*\(/, msg: 'require()（应为 ESM import）' },
  { re: /from\s+['"]node:(child_process|vm)['"]|import\s*\(\s*['"]node:(child_process|vm)['"]/, msg: '应用代码不应引入 child_process/vm（扩展宿主除外）' },
  { re: /from\s+['"]node:(http|https|net|tls|dgram|dns)['"]/, msg: '应用代码不应直接发起网络' },
  { re: /\bfetch\s*\(/, msg: '应用代码不应发起 fetch 外联' },
];
for (const rel of jsFiles.filter((f) => APP_PREFIXES.some((p) => f.startsWith(p)))) {
  const isExtHost = rel === 'features/ux-cross-cutting/extensions.mjs';
  const lines = read(rel).split(/\r?\n/);
  lines.forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, '');
    if (/^\s*\*/.test(line)) return;
    for (const rule of FORBIDDEN) {
      if (isExtHost && /node:(child_process|vm)/.test(rule.re.source)) continue;
      if (rel === 'bin/life-os.mjs' && rule.msg.includes('child_process')) continue; // 启动器负责启动 TUI 子进程
      if (rule.re.test(code)) fail(`${rel}:${i + 1} 命中禁用模式 ${rule.msg}：${line.trim().slice(0, 100)}`);
    }
  });
}

// 6) 标记与残留
for (const rel of jsFiles) {
  const text = read(rel);
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*(\/\/|\*)\s*(TODO|FIXME|XXX|HACK)\b/.test(line)) warnings.push(`${rel}:${i + 1} 仍有标记：${line.trim().slice(0, 90)}`);
  });
  if (/\.(only|skip)\(/.test(text) && /node:test|test\(|describe\(/.test(text) && !/it\.skip|t\.skip|\.skip\b.*(reason|注释)/.test(text)) {
    // 仅提醒：真实条件跳过在 Windows 上可能存在，测试里应写明原因
    warnings.push(`${rel} 含 .only/.skip（请确认不是遗留调试）`);
  }
}
for (const f of files) {
  if (/(^|\/)(_tmp|tmp-|dev-)/.test(f) || /\.(log|tmp|bak)$/.test(f)) fail(`工作区残留临时文件：${f}`);
}
for (const req of ['README.md', 'LICENSE', 'CHANGELOG.md', 'docs/user-guide.md', 'docs/shortcuts.md', 'docs/backup-restore.md', 'docs/troubleshooting.md', 'docs/architecture.md', 'docs/developer-guide.md', 'docs/security.md', 'docs/platforms.md', 'docs/quality.md', 'docs/extensions.md']) {
  if (!fs.existsSync(path.join(ROOT, req))) fail(`缺少文档：${req}`);
}
const requiredScripts = ['scripts/tui-smoke.mjs', 'scripts/full-tests.mjs', 'scripts/security-scan.mjs', 'scripts/docs-check.mjs', 'scripts/build-release.mjs'];
for (const s of requiredScripts) if (!fs.existsSync(path.join(ROOT, s))) fail(`缺少脚本：${s}`);
if (!fs.existsSync(path.join(ROOT, 'docs', 'quality.md'))) warnings.push('docs/quality.md 尚未生成');

// 7) 空文件/超大异常（提示）
for (const rel of jsFiles) {
  const size = fs.statSync(path.join(ROOT, rel)).size;
  if (size === 0) fail(`空文件：${rel}`);
  if (size > 200 * 1024) warnings.push(`文件较大（>200KB）：${rel} (${size} bytes)`);
}

console.log(`lint：检查 ${jsFiles.length} 个 JS 文件，工作区 ${files.length} 个文件`);
for (const w of warnings) console.log(`  warn: ${w}`);
if (failures.length) {
  console.error(`lint 失败：${failures.length} 项`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`lint 通过${warnings.length ? `（${warnings.length} 条警告）` : ''}`);
