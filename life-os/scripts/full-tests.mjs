#!/usr/bin/env node
// 完整回归（冻结验收命令 `full_tests`: node scripts/full-tests.mjs）：
// 用 node --test 运行 test/ 下全部 *.test.mjs（单元/功能/端到端/性能/无障碍/安全），
// 通过 V8 覆盖率（lcov reporter）解析 core/ 目录行覆盖率，低于 70% 或任何测试失败即非零退出。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COVERAGE_DIR = path.join(ROOT, 'coverage');
const LCOV = path.join(COVERAGE_DIR, 'lcov.info');
const THRESHOLD = 70;

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) walk(path.join(dir, ent.name), out);
    else if (ent.isFile() && ent.name.endsWith('.test.mjs')) out.push(path.join(dir, ent.name));
  }
  return out;
}

const testDir = path.join(ROOT, 'test');
if (!fs.existsSync(testDir)) { console.error('full-tests：缺少 test/ 目录'); process.exit(1); }
const files = walk(testDir).sort((a, b) => a.localeCompare(b));
if (files.length === 0) { console.error('full-tests：test/ 下没有 *.test.mjs'); process.exit(1); }
const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');

fs.rmSync(COVERAGE_DIR, { recursive: true, force: true });
fs.mkdirSync(COVERAGE_DIR, { recursive: true });

console.log(`full-tests：运行 ${files.length} 个测试文件（含性能/无障碍/安全/端到端），core/ 行覆盖率阈值 ${THRESHOLD}%`);
console.log(files.map((f) => `  · ${rel(f)}`).join('\n'));

const args = [
  '--test',
  '--experimental-test-coverage',
  '--test-reporter=lcov', `--test-reporter-destination=${LCOV}`,
  '--test-reporter=spec', '--test-reporter-destination=stdout',
  ...files,
];
const started = Date.now();
const child = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit', windowsHide: true });
const durationSec = ((Date.now() - started) / 1000).toFixed(1);
let failed = child.status !== 0;

function parseLcov(file) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  let cur = null;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.startsWith('SF:')) { cur = { file: line.slice(3), lf: 0, lh: 0 }; out.push(cur); }
    else if (cur && line.startsWith('LF:')) cur.lf = Number(line.slice(3)) || 0;
    else if (cur && line.startsWith('LH:')) cur.lh = Number(line.slice(3)) || 0;
  }
  return out;
}

const records = parseLcov(LCOV);
const norm = (p) => p.replace(/\\/g, '/');
const absRecord = (p) => norm(path.isAbsolute(p) ? p : path.resolve(ROOT, p));
const core = records.filter((r) => {
  const p = absRecord(r.file);
  const root = norm(ROOT) + '/';
  return p.startsWith(root + 'core/');
});
const sum = (arr, k) => arr.reduce((a, r) => a + r[k], 0);
const coreLf = sum(core, 'lf');
const coreLh = sum(core, 'lh');
const corePct = coreLf > 0 ? (coreLh / coreLf) * 100 : 0;
const lf = sum(records, 'lf');
const lh = sum(records, 'lh');
const allPct = lf > 0 ? (lh / lf) * 100 : 0;

const summary = {
  generatedAt: new Date().toISOString(), node: process.version, durationSec: Number(durationSec), files: files.length,
  testExitCode: child.status, thresholdPct: THRESHOLD,
  core: { linesFound: coreLf, linesHit: coreLh, linePct: Number(corePct.toFixed(2)), files: core.length },
  allTracked: { linesFound: lf, linesHit: lh, linePct: Number(allPct.toFixed(2)), files: records.length },
  perCoreFile: core.map((r) => ({ file: absRecord(r.file).slice(norm(ROOT).length + 1), linesFound: r.lf, linesHit: r.lh, pct: r.lf ? Number(((r.lh / r.lf) * 100).toFixed(1)) : 100 }))
    .sort((a, b) => a.pct - b.pct || a.file.localeCompare(b.file)),
};
fs.writeFileSync(path.join(COVERAGE_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
fs.mkdirSync(path.join(ROOT, 'artifacts'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'artifacts', 'coverage-summary.json'), JSON.stringify(summary, null, 2));

console.log('\n========== full-tests 汇总 ==========');
console.log(`耗时 ${durationSec}s · Node ${process.version} · 测试退出码 ${child.status}`);
if (core.length === 0) {
  console.log('⚠ 覆盖率报告中未找到 core/ 文件');
  failed = true;
} else {
  console.log(`core/ 行覆盖率：${corePct.toFixed(2)}%（${coreLh}/${coreLf} 行，${core.length} 个文件；阈值 ${THRESHOLD}%）`);
  console.log(`全部被测源码行覆盖率：${allPct.toFixed(2)}%（${lh}/${lf} 行，${records.length} 个文件）`);
  const lowest = summary.perCoreFile.slice(0, 8);
  console.log('core/ 覆盖率最低的文件：');
  for (const f of lowest) console.log(`  ${String(f.pct).padStart(5)}%  ${f.linesHit}/${f.linesFound}  ${f.file}`);
}
if (core.length > 0 && corePct < THRESHOLD) { console.error(`✗ core/ 行覆盖率 ${corePct.toFixed(2)}% 低于阈值 ${THRESHOLD}%`); failed = true; }
if (failed) { console.error('✗ full-tests 失败'); process.exit(1); }
console.log('✓ full-tests 通过：全部测试通过，core/ 覆盖率达标');
