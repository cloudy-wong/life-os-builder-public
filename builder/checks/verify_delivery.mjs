#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { countLines, exists, parseArgs, toPosix, isInside } from './lib/util.mjs';
import { SUPPORTED_COMMANDS, REQUIRED_STAGE_IDS, TOP_LEVEL_ALLOWED, PACKAGE_NAME, PACKAGE_EXCLUDED_NAMES, PACKAGE_EXCLUDED_FILES } from './lib/constants.mjs';
import { verifyManifest, collectPackageFiles, readPackageVersion } from './lib/manifest.mjs';
import { loadConfigSet, validateStaticConfigs } from './lib/plan.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const REQUIRED_FILES = [
  'AGENTS.md', 'SKILL.md', 'INDEX.md', 'README.md', 'START-HERE.md', 'package.json', 'LICENSE', 'VERSION', 'manifest.json',
  'modules/10-architecture.md', 'modules/20-core.md', 'modules/30-features-a.md', 'modules/40-features-b.md',
  'modules/50-features-c.md', 'modules/60-platforms.md', 'modules/70-quality.md', 'modules/80-verify.md',
  'modules/90-package.md', 'modules/95-repair.md',
  'config/stages.json', 'config/budgets.json', 'config/work-packages.json',
  'checks/lifeos.mjs', 'checks/verify_delivery.mjs', 'checks/selftest.mjs', 'checks/acceptance.mjs',
  'checks/lib/constants.mjs', 'checks/lib/util.mjs', 'checks/lib/state.mjs', 'checks/lib/plan.mjs',
  'checks/lib/gates.mjs', 'checks/lib/context.mjs', 'checks/lib/verifier.mjs', 'checks/lib/zip.mjs', 'checks/lib/manifest.mjs',
  'scripts/install.mjs', 'scripts/build-release.mjs',
  'seed/life-os.contract.json', 'seed/life-os.contract.md',
  'docs/ARCHITECTURE.md', 'docs/LLM_PRINCIPLES.md', 'docs/RUNBOOK.md', 'docs/RISK_REGISTER.md',
  'templates/handoff.template.json', 'templates/verification.template.json', 'templates/architecture-decisions.template.json',
  'templates/plan.template.json', 'templates/verifier-report.template.json', 'templates/quality-report.template.json',
  'templates/platform-evidence.template.json', 'templates/release-manifest.template.json',
];

const FORBIDDEN_EXT = new Set(['.exe', '.apk', '.aab', '.msi', '.dmg', '.wasm', '.jar', '.class', '.dll', '.so', '.dylib', '.zip', '.tar', '.gz', '.7z']);
const ALLOWED_CODE_FILES = new Set([
  'checks/lifeos.mjs', 'checks/verify_delivery.mjs', 'checks/selftest.mjs', 'checks/acceptance.mjs',
  'checks/lib/constants.mjs', 'checks/lib/util.mjs', 'checks/lib/state.mjs', 'checks/lib/plan.mjs',
  'checks/lib/gates.mjs', 'checks/lib/context.mjs', 'checks/lib/verifier.mjs', 'checks/lib/zip.mjs', 'checks/lib/manifest.mjs',
  'scripts/install.mjs', 'scripts/build-release.mjs',
]);
const ALLOWED_EXT_BY_DIR = {
  modules: new Set(['.md']),
  config: new Set(['.json']),
  checks: new Set(['.mjs']),
  scripts: new Set(['.mjs']),
  seed: new Set(['.json', '.md']),
  templates: new Set(['.json']),
  docs: new Set(['.md']),
  tests: new Set(['.md', '.json']),
};
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/,
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}/,
  /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}/,
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd)\s*[:=]\s*["'][A-Za-z0-9_\-]{12,}["']/i,
];

function localLinks(text) {
  const out = [];
  const re = /\[([^\]]+)\]\(([^)]+)\)/g;
  let m;
  while ((m = re.exec(text))) {
    let target = m[2].trim();
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue;
    const cleaned = target.split('#')[0].split('?')[0];
    if (cleaned) out.push(cleaned);
  }
  return out;
}

async function main(argv) {
  const { flags } = parseArgs(argv);
  const errors = [];
  const notes = [];
  const fail = (m) => errors.push(m);
  const topEntries = fs.readdirSync(ROOT);
  for (const entry of topEntries) {
    if (PACKAGE_EXCLUDED_NAMES.has(entry) || PACKAGE_EXCLUDED_FILES.has(entry)) continue;
    if (!TOP_LEVEL_ALLOWED.has(entry)) fail(`未允许的顶层条目：${entry}`);
  }
  for (const rel of REQUIRED_FILES) {
    const abs = path.join(ROOT, rel);
    if (!exists(abs) || !fs.statSync(abs).isFile()) fail(`缺少必备文件：${rel}`);
    else if (fs.statSync(abs).size === 0) fail(`必备文件为空：${rel}`);
  }
  // manifest and file inventory
  const manifestResult = await verifyManifest(ROOT);
  if (!manifestResult.ok) for (const e of manifestResult.errors) fail(`manifest: ${e}`);
  else notes.push(`manifest 校验通过（${manifestResult.files.length} 个文件）`);
  const actualFiles = collectPackageFiles(ROOT);
  for (const f of actualFiles) {
    const ext = path.extname(f.rel).toLowerCase();
    if (FORBIDDEN_EXT.has(ext)) fail(`包内出现禁止的目标产物/二进制：${f.rel}`);
    const parts = f.rel.split('/');
    const top = parts[0];
    if (!TOP_LEVEL_ALLOWED.has(top)) fail(`文件位于未允许的顶层目录：${f.rel}`);
    if (parts.length > 1) {
      const allowed = ALLOWED_EXT_BY_DIR[top];
      if (!allowed || !allowed.has(ext)) fail(`文件类型不在允许范围内：${f.rel}（${top} 只允许 ${allowed ? [...allowed].join('/') : '已知文件'}）`);
    }
    if (ext === '.mjs' && !ALLOWED_CODE_FILES.has(f.rel)) fail(`出现未登记的代码文件（可能夹带目标应用代码）：${f.rel}`);
  }
  // versions and package metadata
  try {
    const { pkg, version, versionText } = await readPackageVersion(ROOT);
    if (version !== versionText) fail(`VERSION=${versionText} 与 package.json=${version} 不一致`);
    if (pkg.type !== 'module') fail('package.json type 必须为 module');
    if (pkg.name !== PACKAGE_NAME) fail(`package.json name 应为 ${PACKAGE_NAME}`);
    if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) fail('package.json 不允许 dependencies');
    if (pkg.devDependencies && Object.keys(pkg.devDependencies).length > 0) fail('package.json 不允许 devDependencies');
    const eng = pkg.engines?.node || '';
    if (!/>=?\s*20/.test(eng)) fail('package.json engines.node 必须要求 Node >=20');
  } catch (err) {
    fail(`版本/元数据检查失败：${err.message}`);
  }
  // entry line limits and progressive loading
  const limits = { 'AGENTS.md': 220, 'SKILL.md': 250, 'INDEX.md': 220 };
  for (const [rel, max] of Object.entries(limits)) {
    if (exists(path.join(ROOT, rel))) {
      const n = countLines(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
      if (n > max) fail(`${rel} 行数 ${n} 超过上限 ${max}`);
      else notes.push(`${rel}: ${n} 行（≤${max}）`);
    }
  }
  const skillText = fs.readFileSync(path.join(ROOT, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
  if (!/^---\n[\s\S]*?name:\s*life-os-builder\s*\n[\s\S]*?\n---/.test(skillText)) fail('SKILL.md frontmatter 不合法（需要 name: life-os-builder）');
  const agentsText = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8');
  if (!agentsText.includes('INDEX.md')) fail('AGENTS.md 应路由到 INDEX.md');
  const indexText = fs.readFileSync(path.join(ROOT, 'INDEX.md'), 'utf8');
  for (const mod of ['10-architecture','20-core','30-features-a','40-features-b','50-features-c','60-platforms','70-quality','80-verify','90-package','95-repair']) {
    if (!indexText.includes(`${mod}.md`)) fail(`INDEX.md 未列出阶段模块：${mod}.md`);
    const p = path.join(ROOT, 'modules', `${mod}.md`);
    if (exists(p)) {
      const n = countLines(fs.readFileSync(p, 'utf8'));
      if (n > 400) fail(`阶段模块 ${mod}.md 行数 ${n} 超过 400`);
    }
  }
  // JS syntax and placeholder scan
  const mjsFiles = actualFiles.filter((f) => f.rel.endsWith('.mjs'));
  for (const f of mjsFiles) {
    const r = spawnSync(process.execPath, ['--check', f.abs], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) fail(`JS 语法检查失败：${f.rel}：${(r.stderr || '').split(/\r?\n/).slice(0, 4).join(' ')}`);
    const text = fs.readFileSync(f.abs, 'utf8');
    const placeholderRe = new RegExp('TO' + 'DO|FIX' + 'ME|' + ['not', 'implemented'].join(' '), 'i');
    if (placeholderRe.test(text)) fail(`功能脚本含占位标记：${f.rel}`);
    const notImplementedRe = new RegExp('throw new Error\\([\'\"]' + ['not', 'implemented'].join(' '), 'i');
    if (notImplementedRe.test(text)) fail(`功能脚本含未实现分支：${f.rel}`);
  }
  notes.push(`JS 语法/占位检查：${mjsFiles.length} 个 .mjs`);
  // docs and config presence
  for (const doc of ['README.md', 'START-HERE.md', 'SKILL.md', 'AGENTS.md', 'docs/ARCHITECTURE.md', 'docs/LLM_PRINCIPLES.md', 'docs/RUNBOOK.md', 'docs/RISK_REGISTER.md']) {
    const p = path.join(ROOT, doc);
    if (!exists(p)) continue;
    const text = fs.readFileSync(p, 'utf8');
    for (const link of localLinks(text)) {
      if (/^https?:/i.test(link)) continue;
      const target = path.resolve(path.dirname(p), link);
      if (!isInside(ROOT, target)) { fail(`${doc} 的链接逃出包目录：${link}`); continue; }
      if (!exists(target)) fail(`${doc} 的本地链接不存在：${link}`);
    }
  }
  // package-internal path references
  const pathPattern = /(?:^|[^\w./-])((?:AGENTS|INDEX|README|START-HERE|SKILL)\.md|(?:modules|config|checks|scripts|seed|templates|docs|tests)\/[A-Za-z0-9_./-]+\.(?:md|json|mjs|js|txt))/g;
  for (const f of [...actualFiles.filter((x) => x.rel.endsWith('.md'))]) {
    const text = fs.readFileSync(f.abs, 'utf8');
    let m;
    while ((m = pathPattern.exec(text))) {
      const ref = m[1];
      if (ref.includes('*') || ref.includes('<') || ref.includes('...')) continue;
      if (!exists(path.join(ROOT, ref))) fail(`${f.rel} 引用了不存在的包内路径：${ref}`);
    }
  }
  // command references
  const commandDocs = actualFiles.filter((f) => /^(README|START-HERE|AGENTS|SKILL|INDEX)\.md$|^docs\/.*\.md$/.test(f.rel));
  for (const f of commandDocs) {
    const text = fs.readFileSync(f.abs, 'utf8');
    const re = /lifeos\.mjs\s+([a-z][a-z-]+)/g;
    let m;
    while ((m = re.exec(text))) {
      if (!SUPPORTED_COMMANDS.includes(m[1])) fail(`${f.rel} 引用了未知控制器命令：${m[1]}`);
    }
  }
  // LLM principles coverage
  const principles = fs.readFileSync(path.join(ROOT, 'docs', 'LLM_PRINCIPLES.md'), 'utf8');
  const principleSections = (principles.match(/^## \d+\./gm) || []).length;
  if (principleSections < 8) fail(`LLM_PRINCIPLES.md 需要至少 8 个编号原理章节，实际 ${principleSections}`);
  // risk register required topics
  const risks = fs.readFileSync(path.join(ROOT, 'docs', 'RISK_REGISTER.md'), 'utf8');
  for (const topic of ['模型漂移', '虚假完成', '上下文丢失', '平台', '数据丢失', '隐私', '供应链', '成本', '独立验证', '手改']) {
    if (!risks.includes(topic)) fail(`RISK_REGISTER.md 缺少风险主题：${topic}`);
  }
  // configs and target contract/work packages
  try {
    const configs = await loadConfigSet(ROOT);
    const configErrors = await validateStaticConfigs({ ...configs, packageRoot: ROOT });
    for (const e of configErrors) fail(`配置校验：${e}`);
    if (configs.stagesConfig.stages.length !== 9) fail('stages.json 必须包含 9 个阶段');
    for (const id of REQUIRED_STAGE_IDS) if (!configs.stagesConfig.stages.some((s) => s.id === id)) fail(`stages 缺少 ${id}`);
    notes.push(`阶段/目标/工作包校验：${configErrors.length === 0 ? '通过' : '失败'}`);
  } catch (err) {
    fail(`配置读取失败：${err.message}`);
  }
  // no obvious secrets
  for (const f of actualFiles) {
    if (!/\.(md|json|mjs|js|txt|template)$/.test(f.rel) && !/^(LICENSE|VERSION)$/.test(f.rel)) continue;
    const text = fs.readFileSync(f.abs, 'utf8');
    for (const re of SECRET_PATTERNS) {
      if (re.test(text)) { fail(`疑似明文密钥/令牌出现在 ${f.rel}`); break; }
    }
  }
  notes.push('秘密模式扫描完成（只报告位置，不输出值）');
  const ok = errors.length === 0;
  const summary = {
    ok,
    package: PACKAGE_NAME,
    version: exists(path.join(ROOT, 'VERSION')) ? fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim() : null,
    files: actualFiles.length,
    errors,
    notes,
  };
  if (flags.json) process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  else {
    process.stdout.write(`verify_delivery: ${ok ? 'PASS' : 'FAIL'}\n`);
    for (const n of notes) process.stdout.write(`PASS ${n}\n`);
    for (const e of errors) process.stdout.write(`FAIL ${e}\n`);
  }
  return ok ? 0 : 1;
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((err) => {
  process.stderr.write(`verify_delivery 内部错误：${err?.message || err}\n`);
  process.exitCode = 1;
});
