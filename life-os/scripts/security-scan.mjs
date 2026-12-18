#!/usr/bin/env node
// security-scan：秘密扫描、遥测/外联检查、动态执行检查、已移除 Web 版本的残留检查与日志脱敏存在性检查。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const stats = { files: 0, secrets: 0, outbound: 0, dynamic: 0, web: 0, redaction: 0, isolation: 0 };
const fail = (m) => failures.push(m);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
const SKIP = new Set(['node_modules', 'dist', 'coverage', '.git', 'artifacts']);
const TEXT_EXT = /\.(mjs|js|json|md|html|css|sh|ps1|cmd|toml|yml|yaml|properties|example|PKGBUILD|txt)$|(^|[\\/])(PKGBUILD|LICENSE)$/;

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) { if (!SKIP.has(ent.name)) walk(path.join(dir, ent.name), out); }
    else if (ent.isFile()) out.push(path.relative(ROOT, path.join(dir, ent.name)).split(path.sep).join('/'));
  }
  return out;
}
const files = walk(ROOT);

// 1) 高置信度秘密
const SECRET_RULES = [
  [/AKIA[0-9A-Z]{16}/, 'AWS access key'],
  [/-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/, 'private key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}/, 'GitHub token'],
  [/\bsk-[A-Za-z0-9]{20,}/, 'sk-style secret'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/AIza[0-9A-Za-z_-]{35}/, 'Google API key'],
  [/LIFE_OS_WEB_TOKEN\s*=\s*['"][A-Za-z0-9_-]{16,}['"]/, '硬编码 Web 令牌'],
];
for (const rel of files) {
  if (!TEXT_EXT.test(rel)) continue;
  stats.files += 1;
  const text = read(rel);
  for (const [re, name] of SECRET_RULES) {
    const m = text.match(re);
    if (m) { stats.secrets += 1; fail(`${rel} 发现疑似秘密（${name}）：${String(m[0]).slice(0, 16)}…`); }
  }
}

// 2) 应用代码的外联/遥测
const APP = ['bin/', 'core/', 'services/', 'features/', 'extensions/'];
const appJs = files.filter((f) => /\.(mjs|js)$/.test(f) && APP.some((p) => f.startsWith(p)));
const OUTBOUND = [
  [/\bfetch\s*\(/, 'fetch('],
  [/XMLHttpRequest/, 'XMLHttpRequest'],
  [/sendBeacon/, 'sendBeacon'],
  [/new\s+WebSocket\s*\(/, 'WebSocket'],
  [/from\s+['"](node:)?(https?|net|tls|dgram|dns)['"]/, '网络模块导入'],
  [/https?\.request\s*\(/, 'http(s).request'],
  [/\bnet\.connect\s*\(/, 'net.connect'],
  [/gtag\s*\(|google-analytics|mixpanel|segment\.io|posthog|sentry\.io|amplitude/i, '遥测/分析'],
];
for (const rel of appJs) {
  const lines = read(rel).split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const [re, name] of OUTBOUND) {
      if (!re.test(line)) continue;
      // 扩展宿主提示文本/白名单字符串与错误说明允许出现关键词；这里只对可执行形态报错
      if (/^\s*(\/\/|\*)/.test(line)) continue;
      stats.outbound += 1;
      fail(`${rel}:${i + 1} 应用代码命中外联/遥测模式 ${name}：${line.trim().slice(0, 100)}`);
    }
  });
}

// 3) 动态代码执行与 child_process（允许清单：启动器、平台脚本、测试、共享驱动、本扫描自身）
const EXEC_ALLOW = [/^scripts\//, /^test\//, /^platforms\//, /^bin\/life-os\.mjs$/];
const SCANNER_SELF = new Set(['scripts/security-scan.mjs', 'scripts/lint.mjs']);
const EXEC_RULES = [
  [/(^|[^.\w$])eval\s*\(/, 'eval('],
  [/\bnew\s+Function\s*\(/, 'new Function('],
  [/from\s+['"](node:)?vm['"]|import\s*\(\s*['"](node:)?vm['"]/, 'vm 模块'],
  [/from\s+['"]node:child_process['"]|import\s*\(\s*['"]node:child_process['"]/, 'child_process 导入'],
];
for (const rel of files.filter((f) => /\.(mjs|js)$/.test(f) && !EXEC_ALLOW.some((re) => re.test(f)))) {
  const lines = read(rel).split(/\r?\n/);
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;
    for (const [re, name] of EXEC_RULES) if (re.test(line)) { stats.dynamic += 1; fail(`${rel}:${i + 1} 非允许区域出现 ${name}`); }
  });
}
// 测试/平台脚本亦不得使用 eval / new Function
for (const rel of files.filter((f) => /\.(mjs|js)$/.test(f) && EXEC_ALLOW.some((re) => re.test(f)) && !SCANNER_SELF.has(f))) {
  const text = read(rel);
  if (/(^|[^.\w$])eval\s*\(/.test(text) || /\bnew\s+Function\s*\(/.test(text)) { stats.dynamic += 1; fail(`${rel} 出现 eval/new Function`); }
}

// 4) Web 版本已移除：目录、入口、子命令、依赖与产物中均不得残留
stats.web += 1;
if (fs.existsSync(path.join(ROOT, 'platforms', 'web'))) { stats.web += 1; fail('platforms/web 仍存在（Web 版本应已移除）'); }
const binMain = exists('bin/life-os.mjs') ? read('bin/life-os.mjs') : '';
if (/runWeb\b|\bweb\s*[:)]|['"]web['"]/.test(binMain)) { stats.web += 1; fail('bin/life-os.mjs 仍包含 Web 子命令入口'); }
const appMain = exists('core/app.mjs') ? read('core/app.mjs') : '';
if (/runWeb|platforms\/web|web server/i.test(appMain)) { stats.web += 1; fail('core/app.mjs 仍包含 Web 相关代码'); }
let pkgWeb = false;
if (exists('package.json')) {
  try {
    const pkg = JSON.parse(read('package.json'));
    const scripts = Object.values(pkg.scripts || {}).join(' ');
    const deps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }).join(' ');
    pkgWeb = /\bweb\b/i.test(scripts) || /\b(web|http|express)\b/i.test(deps);
  } catch { pkgWeb = false; }
}
if (pkgWeb) { stats.web += 1; fail('package.json 仍包含 Web 依赖或脚本'); }
for (const rel of files) {
  if (!/\.(mjs|js|json|md|html|css|ps1|cmd|sh|toml|yml|yaml)$/.test(rel)) continue;
  if (rel.startsWith('docs/') || rel === 'README.md' || rel === 'CHANGELOG.md' || rel === 'scripts/security-scan.mjs') continue;
  const text = read(rel);
  if (/platforms\/web\/|life-os-web|DSH_LIFEOS_WEB/.test(text)) { stats.web += 1; fail(`${rel} 仍残留 Web 版本引用`); }
}
if (exists('dist/life-os-web-1.0.0.zip')) { stats.web += 1; fail('已移除 Web 版本的产物仍存在：dist/life-os-web-1.0.0.zip'); }

// 5) 日志脱敏
const logger = exists('core/storage/logger.mjs') ? read('core/storage/logger.mjs') : '';
if (!/export function redactValue/.test(logger)) { stats.redaction += 1; fail('logger.mjs 未导出 redactValue'); }
if (!/token|password|secret|authorization/i.test(logger)) { stats.redaction += 1; fail('logger.mjs 脱敏规则未覆盖敏感字段名'); }
stats.redaction += 2;

// 6) 扩展加载边界与故障隔离关键实现
const ext = exists('features/ux-cross-cutting/extensions.mjs') ? read('features/ux-cross-cutting/extensions.mjs') : '';
for (const needle of ['function discoverExtensions', 'isContained(dir, mainPath)', 'class ExtensionHost', 'registerCommand(def)', 'registerView(view)', 'registerDataMigration(def)', 'await import(url)', 'this._rollback(record)', 'catch (err)']) {
  if (!ext.includes(needle)) { stats.isolation += 1; fail(`扩展宿主缺少关键实现：${needle}`); }
}
if (/node:vm/.test(ext)) { stats.isolation += 1; fail('扩展宿主使用了 vm（与"无沙箱、受信代码"的声明不符，请同步文档或实现）'); }
// 引入的文件服务的安全工具
const fsutil = exists('core/storage/fsutil.mjs') ? read('core/storage/fsutil.mjs') : '';
const filesSvc = exists('services/files.mjs') ? read('services/files.mjs') : '';
if (!/export function resolveContained/.test(fsutil) || !/export function isContained/.test(fsutil)) { stats.isolation += 1; fail('fsutil 缺少受控路径解析 resolveContained/isContained'); }
if (!/lstatSync/.test(filesSvc) || !/isSymbolicLink/.test(filesSvc) || !/realpathSync/.test(filesSvc)) { stats.isolation += 1; fail('services/files.mjs 缺少符号链接不跟随（lstatSync/isSymbolicLink）或 realpath 校验'); }

// 7) 测试覆盖存在性（静态）
const reqTests = ['test/security/files.test.mjs', 'test/security/output.test.mjs', 'test/e2e', 'test/perf', 'test/a11y'];
for (const t of reqTests) {
  if (!exists(t)) { fail(`缺少安全/质量测试：${t}`); continue; }
  if (t.endsWith('test.mjs')) {
    const text = read(t);
    if (!/from 'node:test'/.test(text)) fail(`${t} 不是 node:test 测试文件`);
  } else {
    const dir = path.join(ROOT, t);
    if (!fs.readdirSync(dir).some((f) => f.endsWith('.test.mjs'))) fail(`${t} 目录下没有 *.test.mjs`);
  }
}

console.log(`security-scan：扫描 ${stats.files} 个文本文件 / ${files.length} 个交付文件`);
console.log(`  秘密规则 ${SECRET_RULES.length} 条 · 外联命中 ${stats.outbound} · 动态执行命中 ${stats.dynamic} · Web 移除检查 ${stats.web} 项 · 脱敏关键点 ${stats.redaction} · 扩展/路径边界 ${stats.isolation}`);
if (failures.length) {
  console.error(`security-scan 失败：${failures.length} 项`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log('security-scan 通过：未发现高置信度秘密、遥测或非允许的动态执行；已确认 Web 版本移除，日志脱敏关键点齐全');
