#!/usr/bin/env node
// docs-check：文档完整性、相对链接、命令示例、版本与脚本一致性。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const notes = [];
const fail = (m) => failures.push(m);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

const REQUIRED = [
  ['README.md', 3000],
  ['LICENSE', 900],
  ['CHANGELOG.md', 800],
  ['docs/user-guide.md', 3000],
  ['docs/shortcuts.md', 2500],
  ['docs/backup-restore.md', 3000],
  ['docs/troubleshooting.md', 3000],
  ['docs/architecture.md', 3000],
  ['docs/developer-guide.md', 3000],
  ['docs/security.md', 3000],
  ['docs/platforms.md', 2000],
  ['docs/quality.md', 1500],
  ['docs/extensions.md', 3000],
  ['platforms/windows/README.md', 1500],
];
for (const [rel, minBytes] of REQUIRED) {
  if (!exists(rel)) { fail(`缺少文档：${rel}`); continue; }
  const bytes = fs.statSync(path.join(ROOT, rel)).size;
  if (bytes < minBytes) fail(`文档过短：${rel} 仅 ${bytes} 字节（期望 ≥ ${minBytes}）`);
}

let pkg = null;
try { pkg = JSON.parse(read('package.json')); } catch { fail('package.json 无法解析'); }
const version = pkg?.version;
const changelog = exists('CHANGELOG.md') ? read('CHANGELOG.md') : '';
if (version) {
  if (!changelog.includes(`## [${version}]`)) fail(`CHANGELOG 缺少当前版本条目 [${version}]`);
  if (!(exists('README.md') && read('README.md').includes(version))) fail(`README 未提及当前版本 ${version}`);
}

// 相对 Markdown 链接（忽略 http/https/mailto/纯锚点）
const linkFiles = ['README.md', 'CHANGELOG.md', ...fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`), 'platforms/windows/README.md'];
let linkCount = 0;
for (const rel of linkFiles) {
  if (!exists(rel)) continue;
  const text = read(rel);
  const base = path.dirname(rel);
  const re = /!?\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = re.exec(text))) {
    const target = m[2];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const filePart = decodeURIComponent(target.split('#')[0]);
    if (!filePart) continue;
    linkCount += 1;
    const resolved = path.normalize(path.join(base, filePart));
    if (!exists(resolved)) fail(`${rel} 中的链接目标不存在：${target}`);
  }
  // 代码块内的链接样式不参与检查；粗查旧式文件名引用
  if (/docs\/[a-z-]+\.md/.test(text)) notes.push(`${rel} 文字中提到 docs 路径（已随链接检查）`);
}

// 命令示例中的脚本/测试/子命令
const cmdFiles = ['README.md', ...fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`), 'platforms/windows/README.md'];
const SUBCOMMANDS = new Set(['tui', 'doctor', 'version', 'help']);
let cmdCount = 0;
for (const rel of cmdFiles) {
  if (!exists(rel)) continue;
  const text = read(rel);
  for (const m of text.matchAll(/node\s+(scripts\/[\w.-]+\.m?js|bin\/life-os\.mjs|platforms\/[\w./-]+\.m?js|test\/[\w./*-]+\.m?js)/g)) {
    const target = m[1];
    cmdCount += 1;
    if (target.includes('*')) {
      // glob：至少应有一个匹配文件
      const dir = path.dirname(path.join(ROOT, target));
      const base = path.basename(target);
      if (!fs.existsSync(dir) || fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).length === 0) fail(`${rel} 引用的测试路径没有文件：${target}`);
      if (!base.startsWith('*')) { /* 文件名固定 */ }
    } else if (!exists(target)) fail(`${rel} 引用的命令脚本不存在：${target}`);
  }
  for (const m of text.matchAll(/node\s+bin\/life-os\.mjs\s+([a-zA-Z][\w-]*)/g)) {
    const sub = m[1];
    if (!SUBCOMMANDS.has(sub)) fail(`${rel} 使用了未知子命令：${sub}`);
  }
  for (const m of text.matchAll(/node\s+scripts\/tui-smoke\.mjs/g)) cmdCount += 0;
  for (const m of text.matchAll(/npm\s+run\s+([\w:-]+)/g)) {
    if (!pkg?.scripts?.[m[1]]) fail(`${rel} 引用了不存在的 npm 脚本：${m[1]}`);
  }
  for (const m of text.matchAll(/node\s+--test\s+(test\/[\w./*-]+)/g)) {
    const target = m[1];
    const dir = path.dirname(path.join(ROOT, target));
    if (!fs.existsSync(dir)) fail(`${rel} 引用的测试目录不存在：${target}`);
  }
}

// 平台文档必须覆盖关键主题（Windows 必查；Arch Linux 文档与构建归档同步提供）
const platformTopics = {
  'platforms/windows/README.md': ['安装', '升级', '卸载', '验证', '数据'],
};
for (const [rel, topics] of Object.entries(platformTopics)) {
  if (!exists(rel)) continue;
  const text = read(rel);
  for (const t of topics) if (!text.includes(t)) fail(`${rel} 缺少主题：${t}`);
}

// 文档中提到的脚本存在性
for (const s of ['build-release.mjs', 'full-tests.mjs', 'lint.mjs', 'security-scan.mjs', 'docs-check.mjs']) {
  if (!exists(`scripts/${s}`)) fail(`缺少文档引用脚本 scripts/${s}`);
}

// README 必须给出平台与关键主题
const readme = exists('README.md') ? read('README.md') : '';
for (const kw of ['Windows', '备份', '测试', '许可证', '快捷键', '数据', '赛博朋克']) {
  if (!readme.includes(kw)) fail(`README 缺少主题词：${kw}`);
}

console.log(`docs-check：检查 ${REQUIRED.length} 份必需文档、${linkCount} 个相对链接、${cmdCount} 处命令示例`);
for (const n of notes) console.log(`  note: ${n}`);
if (failures.length) {
  console.error(`docs-check 失败：${failures.length} 项`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log('docs-check 通过');
