#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { REQUIRED_VERIFIER_CHECKS, SUPPORTED_COMMANDS } from './lib/constants.mjs';
import { sha256FileSync, sha256Text, exists, redactSecrets, looksLikeTrivialCommand } from './lib/util.mjs';
import { validateReleaseManifest, validatePlatformEvidence } from './lib/gates.mjs';
import { createZip } from './lib/zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CLI = path.join(ROOT, 'checks', 'lifeos.mjs');
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'life-os-selftest-'));
let caseSeq = 0;
let failed = 0;

function tempDir() {
  caseSeq += 1;
  const dir = path.join(TMP_ROOT, `case-${caseSeq}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function cli(args, opts = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: opts.cwd || ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...(opts.env || {}) },
    timeout: opts.timeout || 120000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
}

function script(rel, args, opts = {}) {
  return spawnSync(process.execPath, [path.join(ROOT, rel), ...args], {
    cwd: opts.cwd || ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...(opts.env || {}) },
    timeout: opts.timeout || 180000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function expectExit(res, code, label) {
  if (res.status !== code) {
    const out = `${res.stdout || ''}\n${res.stderr || ''}`.trim().split(/\r?\n/).slice(-15).join('\n');
    throw new Error(`${label}: 期望退出码 ${code}，实际 ${res.status}\n${out}`);
  }
  return res;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

async function writeJson(file, obj) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

async function writeText(file, text) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, text, 'utf8');
}

function chmodFilesRecursive(dir, mode) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) chmodFilesRecursive(full, mode);
    else if (entry.isFile()) fs.chmodSync(full, mode);
  }
}

function readState(runDir) {
  return readJson(path.join(runDir, 'state.json'));
}

function topoOrder(packages) {
  const map = new Map(packages.map((p) => [p.id, p]));
  const visited = new Set();
  const visiting = new Set();
  const out = [];
  const visit = (id) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error(`工作包依赖环：${id}`);
    visiting.add(id);
    const pkg = map.get(id);
    for (const dep of pkg?.dependencies || []) visit(dep);
    visiting.delete(id);
    visited.add(id);
    out.push(id);
  };
  for (const pkg of packages) visit(pkg.id);
  return out;
}

const CHECK_SCRIPT = `import fs from 'node:fs';
const id = process.argv[2];
if (!id) { console.error('missing command id'); process.exit(2); }
const marker = '.fixture/' + id + '.ok';
if (!fs.existsSync(marker)) { console.error('missing marker ' + marker); process.exit(1); }
const text = fs.readFileSync(marker, 'utf8').trim();
if (text === 'fail') { console.error('fixture marker says fail'); process.exit(1); }
console.log('fixture command ' + id + ' ok');
`;

const SLEEP_SCRIPT = `setTimeout(() => { console.log('fixture timeout test'); }, 30000);\n`;

function makeHandoff(stage, extra = {}) {
  return {
    stage,
    summary: `fixture ${stage}`,
    delivered: [`${stage} fixture output`],
    changed_files: [],
    commands_run: [],
    decisions: [],
    open_issues: [],
    next_inputs: [],
    executor_context_id: `exec-${stage}`,
    ...extra,
  };
}

async function writeHandoff(runDir, stage, extra = {}) {
  await writeJson(path.join(runDir, 'handoffs', `${stage}.json`), makeHandoff(stage, extra));
}

async function initRun(base, opts = {}) {
  const runDir = path.join(base, 'run');
  const res = cli(['init', '--run', runDir, '--context-id', opts.contextId || 'producer-selftest']);
  expectExit(res, 0, 'init');
  return runDir;
}

async function writeArchitectureFixture(runDir, opts = {}) {
  const configs = {
    workPackages: readJson(path.join(ROOT, 'config', 'work-packages.json')),
    contract: readJson(path.join(ROOT, 'seed', 'life-os.contract.json')),
  };
  const workspace = path.join(runDir, 'workspace');
  await writeText(path.join(workspace, 'tools', 'checks.mjs'), CHECK_SCRIPT);
  await writeText(path.join(workspace, 'tools', 'sleep.mjs'), SLEEP_SCRIPT);
  const commandIds = configs.contract.test_command_ids;
  const commands = {};
  for (const id of commandIds) {
    commands[id] = {
      argv: ['node', 'tools/checks.mjs', id],
      cwd: '.',
      timeoutSec: 60,
      expectExitCode: 0,
      description: `fixture command ${id}`,
      acceptance: ['fixture'],
    };
    await writeText(path.join(workspace, '.fixture', `${id}.ok`), 'ok');
  }
  if (opts.trivial) {
    commands.core_tests.argv = ['true'];
  }
  if (opts.coreSleep) {
    commands.core_tests = {
      argv: ['node', 'tools/sleep.mjs', 'core_tests'],
      cwd: '.',
      timeoutSec: 1,
      expectExitCode: 0,
      description: 'fixture timeout command',
      acceptance: ['fixture'],
    };
  }
  for (const id of opts.omitCommands || []) delete commands[id];
  if (opts.falseExpectOne) {
    for (const id of Object.keys(commands)) {
      commands[id] = { argv: ['false'], cwd: '.', timeoutSec: 10, expectExitCode: 1, description: 'fixture false with nonzero expectation', acceptance: ['fixture'] };
    }
  }
  if (opts.trivialShell) {
    for (const id of Object.keys(commands)) {
      commands[id] = { argv: ['sh', '-c', 'true'], cwd: '.', timeoutSec: 10, expectExitCode: 0, description: 'fixture shell true', acceptance: ['fixture'] };
    }
  }
  await writeJson(path.join(runDir, 'artifacts', 'verification.json'), { schema_version: 1, commands });

  const available = Object.keys(commands);
  const planRef = available.includes('full_tests') ? 'full_tests' : available[0];
  const plan = {
    schema_version: 1,
    packages: configs.workPackages.packages.map((pkg) => ({
      id: pkg.id,
      paths: [`src/${pkg.id}`],
      verification: [planRef],
      owner: `single-writer: ${pkg.id}`,
    })),
    integrationOrder: topoOrder(configs.workPackages.packages),
  };
  await writeJson(path.join(runDir, 'artifacts', 'plan.json'), plan);
  const decisions = {
    schema_version: 1,
    decision: 'fixture chooses a stack that covers two platforms',
    candidates: [
      { id: 'a', title: 'Candidate A', summary: 'fixture candidate A', tradeoffs: 'fixture tradeoff A' },
      { id: 'b', title: 'Candidate B', summary: 'fixture candidate B', tradeoffs: 'fixture tradeoff B' },
    ],
    chosen: { stack: 'fixture-stack', runtime: 'node', tui: 'fixture-tui', storage: 'fixture-storage' },
    platformStrategy: { windows: 'fixture', 'arch-linux': 'fixture' },
    dataModel: { entities: ['fixture'], storage: 'fixture', migration: 'fixture', export: 'fixture' },
    testing: { layers: ['unit', 'integration', 'tui'], commands: 'artifacts/verification.json' },
    risks: [{ risk: 'fixture risk', mitigation: 'fixture mitigation' }],
  };
  await writeJson(path.join(runDir, 'artifacts', 'decisions.json'), decisions);
  await writeText(path.join(runDir, 'artifacts', 'architecture.md'), '# Fixture architecture\n\nFixture architecture details.\n');
  if (opts.omitDecisions) await fsp.rm(path.join(runDir, 'artifacts', 'decisions.json'), { force: true });
  if (opts.omitPlan) await fsp.rm(path.join(runDir, 'artifacts', 'plan.json'), { force: true });
  if (opts.omitVerification) await fsp.rm(path.join(runDir, 'artifacts', 'verification.json'), { force: true });
  const extra = {};
  if (opts.oversizeHandoff) extra.summary = 'X'.repeat(9000);
  await writeHandoff(runDir, 'architecture', extra);
}

async function setupArchitectureRun(base, opts = {}) {
  const runDir = await initRun(base, opts);
  await writeArchitectureFixture(runDir, opts);
  return runDir;
}

async function writePlatformEvidence(runDir) {
  const evidence = {
    schema_version: 1,
    platforms: {
      windows: { status: 'passed', command: 'platform_windows', evidence: ['workspace/.fixture/platform_windows.ok'] },
      'arch-linux': { status: 'passed', command: 'platform_arch', evidence: ['workspace/.fixture/platform_arch.ok'] },
    },
  };
  await writeJson(path.join(runDir, 'artifacts', 'platform-evidence.json'), evidence);
}

async function writeQualityEvidence(runDir) {
  const workspace = path.join(runDir, 'workspace');
  const docs = {
    'docs/user-guide.md': '# User guide\n',
    'docs/platforms.md': '# Platforms\n',
    'docs/architecture.md': '# Architecture\n',
    'docs/developer-guide.md': '# Developer guide\n',
    'CHANGELOG.md': '# Changelog\n',
    'README.md': '# Fixture life-os\n',
    'LICENSE': 'MIT fixture license\n',
  };
  for (const [rel, text] of Object.entries(docs)) await writeText(path.join(workspace, rel), text);
  const report = {
    schema_version: 1,
    status: 'passed',
    tests: { unit: true, integration: true, tui: true, migration_backup: true, platforms: true },
    work_packages_completed: readJson(path.join(ROOT, 'config', 'work-packages.json')).packages.map((pkg) => pkg.id),
    coverage: { core_line_percent: 75, exception: null },
    security: { status: 'passed' },
    accessibility: { status: 'passed', min_terminal: '80x24', keyboard_only: true, color_not_only: true },
    performance: { desktop_startup_ms: 1500, interaction_ms_at_10000: 120, search_ms_at_10000: 600 },
    docs: ['docs/user-guide.md', 'docs/platforms.md', 'docs/architecture.md', 'docs/developer-guide.md', 'CHANGELOG.md'],
    open_defects: { p0: 0, p1: 0 },
  };
  await writeJson(path.join(runDir, 'artifacts', 'quality-report.json'), report);
}

async function writeReleaseEvidence(runDir) {
  const workspace = path.join(runDir, 'workspace');
  const version = '1.0.0';
  const artifacts = {
    windows: 'dist/life-os-windows-1.0.0.zip',
    'arch-linux': 'dist/life-os-arch-1.0.0.tar.gz',
  };
  for (const [id, rel] of Object.entries(artifacts)) {
    const abs = path.join(workspace, rel);
    await writeText(abs, `fixture ${id} artifact ${version}\n`);
  }
  const manifest = {
    schema_version: 1,
    name: 'life-os',
    version,
    platforms: {
      windows: { status: 'passed', artifact: artifacts.windows, sha256: sha256FileSync(path.join(workspace, artifacts.windows)), verification: 'platform_windows' },
      'arch-linux': { status: 'passed', artifact: artifacts['arch-linux'], sha256: sha256FileSync(path.join(workspace, artifacts['arch-linux'])), verification: 'platform_arch' },
    },
    docs: ['README.md', 'docs/user-guide.md', 'docs/platforms.md', 'docs/architecture.md', 'docs/developer-guide.md'],
    license: 'LICENSE',
    changelog: 'CHANGELOG.md',
  };
  await writeJson(path.join(runDir, 'artifacts', 'release-manifest.json'), manifest);
}

function makeReport(nonce, opts = {}) {
  let checks = REQUIRED_VERIFIER_CHECKS.map((id) => ({ id, result: 'pass', evidence: `fixture check ${id}` }));
  if (opts.failCheck) checks[0].result = 'fail';
  if (opts.dropCheck) checks = checks.filter((c) => c.id !== opts.dropCheck);
  return {
    schema_version: 1,
    nonce,
    verifier_context_id: opts.contextId || 'verifier-selftest',
    result: opts.result || 'pass',
    verified_at: new Date().toISOString(),
    checks,
    findings: opts.findings || [],
    evidence_paths: opts.evidencePaths || ['verifier/packet.json'],
  };
}

let reportSeq = 0;
async function submitReport(base, runDir, report) {
  reportSeq += 1;
  const file = path.join(base, `verifier-report-${reportSeq}.json`);
  await writeJson(file, report);
  return cli(['verify', '--run', runDir, '--report', file]);
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test('help 列出全部控制器命令', async () => {
  const res = expectExit(cli(['help']), 0, 'help');
  for (const cmd of SUPPORTED_COMMANDS) assert(res.stdout.includes(cmd), `help 未列出命令 ${cmd}`);
});

test('doctor 对完整交付包通过', async () => {
  const res = expectExit(cli(['doctor', '--json']), 0, 'doctor');
  const data = JSON.parse(res.stdout);
  assert(data.ok === true, 'doctor.ok 应为 true');
  assert(data.checks.some((c) => c.name === 'manifest_integrity' && c.ok), 'manifest 检查应通过');
  assert(data.checks.some((c) => c.name === 'node_version' && c.ok), 'Node 检查应通过');
});

test('init 幂等、非空目录拒绝', async () => {
  const base = tempDir();
  const runDir = await initRun(base);
  const before = sha256FileSync(path.join(runDir, 'state.json'));
  const second = expectExit(cli(['init', '--run', runDir, '--json']), 0, 'second init');
  const secondJson = JSON.parse(second.stdout);
  assert(secondJson.alreadyInitialized === true, '第二次 init 应提示运行已存在');
  assert(secondJson.state.stage_title, '幂等 init 的 JSON 应包含 stage_title');
  assert(secondJson.state.next_action.includes('next'), '幂等 init 的 JSON 应包含可用的 next_action');
  assert(sha256FileSync(path.join(runDir, 'state.json')) === before, '第二次 init 不应改变 state');
  const nonEmpty = path.join(base, 'nonempty');
  fs.mkdirSync(nonEmpty, { recursive: true });
  await writeText(path.join(nonEmpty, 'junk.txt'), 'x');
  const res = cli(['init', '--run', nonEmpty]);
  assert(res.status !== 0, '非空无 state 的目录 init 应失败');
});

test('init/status/next 生成最小上下文且不泄露其他模块或日志', async () => {
  const base = tempDir();
  const runDir = await initRun(base);
  const status = expectExit(cli(['status', '--run', runDir, '--json']), 0, 'status');
  const summary = JSON.parse(status.stdout);
  assert(summary.current_stage === 'architecture', '初始阶段应为 architecture');
  const next = expectExit(cli(['next', '--run', runDir, '--json']), 0, 'next');
  const meta = JSON.parse(next.stdout);
  const prompt = fs.readFileSync(meta.promptPath, 'utf8');
  assert(prompt.includes(path.join('modules', '10-architecture.md')), 'prompt 应包含当前模块路径');
  assert(!prompt.includes('核心存储、领域模型与 TUI 外壳'), 'prompt 不应包含其他阶段模块正文');
  const context = readJson(meta.contextPath);
  assert(context.included_files.some((f) => f.path.endsWith('10-architecture.md')), 'context 应列出当前模块');
  assert(!context.included_files.some((f) => f.path.endsWith('20-core.md')), 'context 不应列出下一阶段模块');
  assert(prompt.length <= 30000, 'prompt 不应超过默认字符预算');
  await writeText(path.join(runDir, 'evidence', 'architecture', 'huge.log'), 'HUGE_LOG_MARKER_' + 'Z'.repeat(20000));
  const next2 = expectExit(cli(['next', '--run', runDir, '--json']), 0, 'next 2');
  const prompt2 = fs.readFileSync(JSON.parse(next2.stdout).promptPath, 'utf8');
  assert(!prompt2.includes('HUGE_LOG_MARKER_'), 'next 不应把大日志内容放入 prompt');
});

test('未知命令、缺 run 与无权限目录返回非零且可理解', async () => {
  const unknown = cli(['frobnicate']);
  assert(unknown.status !== 0, '未知命令应失败');
  assert((unknown.stderr || '').includes('UNKNOWN_COMMAND'), '应报告 UNKNOWN_COMMAND');
  const base = tempDir();
  const missing = cli(['status', '--run', path.join(base, 'no-such-run')]);
  assert(missing.status !== 0, '不存在的 run 应失败');
  assert((missing.stderr || '').includes('NO_RUN'), '应报告 NO_RUN');
  if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
    const ro = path.join(base, 'readonly');
    fs.mkdirSync(ro);
    fs.chmodSync(ro, 0o500);
    let res;
    try { res = cli(['init', '--run', path.join(ro, 'run')]); }
    finally { fs.chmodSync(ro, 0o700); }
    assert(res.status !== 0, '不可写父目录 init 应失败');
    assert(((res.stderr || '') + (res.stdout || '')).includes('WRITE_FAILED'), '应报告 WRITE_FAILED');
  }
});

test('手改 state 被检测', async () => {
  const base = tempDir();
  const runDir = await initRun(base);
  const state = readState(runDir);
  state.current_stage = 'core';
  await writeJson(path.join(runDir, 'state.json'), state);
  const res = cli(['status', '--run', runDir]);
  assert(res.status !== 0, '手改 state 后 status 应失败');
  assert((res.stderr || '').includes('STATE_TAMPERED'), '应报告 STATE_TAMPERED');
});

test('互斥锁阻止并发命令且 unlock --force 可清理', async () => {
  const base = tempDir();
  const runDir = await initRun(base);
  await writeText(path.join(runDir, '.lock'), JSON.stringify({ pid: 999999, startedAt: new Date().toISOString() }));
  const blocked = cli(['next', '--run', runDir]);
  assert(blocked.status !== 0, '锁存在时 next 应失败');
  assert((blocked.stderr || '').includes('RUN_LOCKED'), '应报告 RUN_LOCKED');
  expectExit(cli(['unlock', '--run', runDir, '--force']), 0, 'unlock');
  expectExit(cli(['next', '--run', runDir]), 0, 'next after unlock');
});

test('architecture gate 正常通过并推进；通过后 replan 被拒', async () => {
  const base = tempDir();
  const runDir = await setupArchitectureRun(base);
  expectExit(cli(['gate', '--run', runDir]), 0, 'architecture gate');
  let state = readState(runDir);
  assert(state.current_stage === 'core', 'architecture gate 后应进入 core');
  assert(state.verification_sha256, 'architecture gate 后应冻结 verification');
  const stagesFile = path.join(base, 'stages-new.json');
  await writeJson(stagesFile, readJson(path.join(ROOT, 'config', 'stages.json')));
  const res = cli(['replan', '--run', runDir, '--file', stagesFile, '--reason', 'should fail']);
  assert(res.status !== 0, '已有 gate 通过后 replan 应失败');
  assert((res.stderr || '').includes('PLAN_FROZEN'), '应报告 PLAN_FROZEN');
});

test('architecture 非法命令导致 gate 失败、达到上限 blocked、unblock 后修复可继续', async () => {
  const base = tempDir();
  const runDir = await setupArchitectureRun(base, { trivial: true });
  let res = cli(['gate', '--run', runDir]);
  assert(res.status !== 0, '非法 verification 应使 architecture gate 失败');
  res = cli(['gate', '--run', runDir]);
  assert(res.status !== 0, '第二次失败 gate 应仍失败');
  let state = readState(runDir);
  assert(state.status === 'blocked', '两次失败后应 blocked');
  assert(state.stage_attempts.architecture === 2, 'architecture 失败计数应为 2');
  expectExit(cli(['unblock', '--run', runDir, '--reason', 'selftest 人工解除']), 0, 'unblock');
  state = readState(runDir);
  assert(state.status === 'active' && state.stage_attempts.architecture === 0, 'unblock 后应 active 且计数归零');
  await writeArchitectureFixture(runDir, { trivial: false });
  expectExit(cli(['gate', '--run', runDir]), 0, 'fixed architecture gate');
  state = readState(runDir);
  assert(state.current_stage === 'core', '修复后应推进到 core');
});

test('false + 非零 expectExitCode 的恒真命令被 architecture gate 拒绝', async () => {
  const base = tempDir();
  const runDir = await setupArchitectureRun(base, { falseExpectOne: true });
  const res = cli(['gate', '--run', runDir]);
  assert(res.status !== 0, 'false + expectExitCode=1 不应通过 architecture gate');
  const out = (res.stdout || '') + (res.stderr || '');
  assert(out.includes('expectExitCode'), '应报告 expectExitCode 必须为 0');
  assert(out.includes('恒真'), '应报告恒真命令');
});

test('shell/Node/env/timeout 等恒真包装被拒，正常包装不误伤', async () => {
  for (const argv of [
    ['sh', '-c', 'true'], ['node', '--eval', 'process.exit(0)'], ['node', '-e', 'console.log(1)'],
    ['env', 'true'], ['env', 'FOO=bar', 'true'], ['timeout', '5', 'true'], ['nice', '-n', '10', 'true'],
    ['stdbuf', '-o0', 'true'], ['setsid', 'true'], ['time', 'true'],
    ['timeout', '-s', 'TERM', '5', 'true'], ['stdbuf', '-o', 'L', 'true'], ['/usr/bin/time', '-f', '%e', 'true'],
    ['taskset', '-c', '0-3', 'true'], ['strace', '-f', 'true'], ['env', '-u', 'FOO', 'true'],
  ]) {
    assert(looksLikeTrivialCommand(argv), `应识别恒真命令：${JSON.stringify(argv)}`);
  }
  assert(!looksLikeTrivialCommand(['sh', '-c', 'node tools/checks.mjs core_tests']), '合法的 sh -c 包装不应被误判');
  assert(!looksLikeTrivialCommand(['timeout', '60', 'node', 'tools/checks.mjs', 'core_tests']), '合法的 timeout 包装不应被误判');
  assert(!looksLikeTrivialCommand(['timeout', '-s', 'TERM', '60', 'node', 'tools/checks.mjs', 'core_tests']), '带选项值的 timeout 包装不应被误判');
  assert(!looksLikeTrivialCommand(['strace', '-f', 'node', 'tools/checks.mjs', 'core_tests']), 'strace 包装真实命令不应被误判');
  const base = tempDir();
  const runDir = await setupArchitectureRun(base, { trivialShell: true });
  const res = cli(['gate', '--run', runDir]);
  assert(res.status !== 0, 'sh -c true 命令不应通过 architecture gate');
  assert(((res.stdout || '') + (res.stderr || '')).includes('恒真'), '应报告恒真命令');
});

test('缺少必需产物与缺少验证命令分别被拒', async () => {
  const base1 = tempDir();
  const run1 = await setupArchitectureRun(base1, { omitDecisions: true });
  const res1 = cli(['gate', '--run', run1]);
  assert(res1.status !== 0, '缺少 decisions.json 应失败');
  assert(((res1.stdout || '') + (res1.stderr || '')).includes('decisions.json'), '错误应点名 decisions.json');
  const base2 = tempDir();
  const run2 = await setupArchitectureRun(base2, { omitCommands: ['build_release'] });
  const res2 = cli(['gate', '--run', run2]);
  assert(res2.status !== 0, '缺少 build_release 命令定义应失败');
  assert((res2.stdout || '').includes('build_release'), '错误应点名 build_release');
});

test('超大 handoff 被预算拒绝', async () => {
  const base = tempDir();
  const runDir = await setupArchitectureRun(base, { oversizeHandoff: true });
  const res = cli(['gate', '--run', runDir]);
  assert(res.status !== 0, '超大 handoff 应失败');
  assert(((res.stdout || '') + (res.stderr || '')).includes('超过预算'), '应提示超过预算');
});

test('命令超时被记录为 TEST 失败', async () => {
  const base = tempDir();
  const runDir = await setupArchitectureRun(base, { coreSleep: true });
  expectExit(cli(['gate', '--run', runDir]), 0, 'architecture gate');
  await writeHandoff(runDir, 'core');
  const res = cli(['gate', '--run', runDir], { timeout: 30000 });
  assert(res.status !== 0, '超时命令应使 gate 失败');
  assert((res.stdout || '').includes('timedOut=true'), '失败信息应显示 timedOut=true');
  const state = readState(runDir);
  assert(state.failure && state.failure.code === 'TEST', '应记录 TEST 失败');
});

test('architecture gate 通过后修改 verification 被拒', async () => {
  const base = tempDir();
  const runDir = await setupArchitectureRun(base);
  expectExit(cli(['gate', '--run', runDir]), 0, 'architecture gate');
  const verificationPath = path.join(runDir, 'artifacts', 'verification.json');
  const verification = readJson(verificationPath);
  verification.commands.core_tests.argv = ['true'];
  await writeJson(verificationPath, verification);
  await writeHandoff(runDir, 'core');
  const res = cli(['gate', '--run', runDir]);
  assert(res.status !== 0, '修改冻结的 verification 应失败');
  assert((res.stdout || '').includes('architecture gate 通过后被修改'), '应指出 verification 被修改');
});

test('尚无 gate 通过时 replan 成功并记录备份', async () => {
  const base = tempDir();
  const runDir = await initRun(base);
  const before = readState(runDir).plan_hashes['stages.json'];
  const stages = readJson(path.join(ROOT, 'config', 'stages.json'));
  stages.stages[0].goal = stages.stages[0].goal + '（replan fixture）';
  const file = path.join(base, 'stages.json');
  await writeJson(file, stages);
  expectExit(cli(['replan', '--run', runDir, '--file', file, '--reason', 'selftest replan']), 0, 'replan');
  const state = readState(runDir);
  assert(state.plan_hashes['stages.json'] !== before, 'replan 后 stages 哈希应变化');
  assert(state.replan_history.length === 1, '应记录 replan 历史');
  const backups = fs.readdirSync(path.join(runDir, 'plan', 'backups'));
  assert(backups.some((f) => f.startsWith('stages-')), '应生成旧计划备份');
});

test('replan 不能削弱门禁、产物或命令', async () => {
  const base = tempDir();
  const runDir = await initRun(base);
  const original = readJson(path.join(ROOT, 'config', 'stages.json'));
  const beforeHash = readState(runDir).plan_hashes['stages.json'];
  // Variant 1: 保留命令但删除特殊门与必需产物
  const weak1 = JSON.parse(JSON.stringify(original));
  for (const stage of weak1.stages) {
    stage.special = null;
    stage.requiredArtifacts = [];
  }
  let file = path.join(base, 'weak1.json');
  await writeJson(file, weak1);
  let res = cli(['replan', '--run', runDir, '--file', file, '--reason', 'weaken special gates']);
  assert(res.status !== 0, '删除特殊门/产物的 replan 应失败');
  assert((res.stderr || '').includes('PLAN_WEAKENED'), '应报告 PLAN_WEAKENED');
  assert(readState(runDir).plan_hashes['stages.json'] === beforeHash, '失败 replan 不应改变计划哈希');
  // Variant 2: 清空 requiredCommands，把命令移到不执行的 requireVerificationIds
  const weak2 = JSON.parse(JSON.stringify(original));
  for (const stage of weak2.stages) {
    stage.requiredCommands = [];
    if (stage.id === 'architecture') stage.requireVerificationIds = readJson(path.join(ROOT, 'seed', 'life-os.contract.json')).test_command_ids;
  }
  file = path.join(base, 'weak2.json');
  await writeJson(file, weak2);
  res = cli(['replan', '--run', runDir, '--file', file, '--reason', 'remove executable commands']);
  assert(res.status !== 0, '清空 requiredCommands 的 replan 应失败');
  assert(((res.stderr || '') + (res.stdout || '')).includes('requiredCommands'), '应报告 requiredCommands 缺失');
  assert(readState(runDir).plan_hashes['stages.json'] === beforeHash, '失败 replan 不应改变计划哈希');
});

test('篡改运行快照后 replan 或 init 不能洗白', async () => {
  const base = tempDir();
  const runDir = await initRun(base);
  const beforeHash = readState(runDir).plan_hashes['stages.json'];
  const stagesPath = path.join(runDir, 'plan', 'stages.json');
  const stages = readJson(stagesPath);
  for (const stage of stages.stages) {
    if (stage.id === 'verify') { stage.special = null; stage.requiredArtifacts = []; }
  }
  await writeJson(stagesPath, stages);
  const contractPath = path.join(runDir, 'plan', 'life-os.contract.json');
  const contract = readJson(contractPath);
  contract.quality_thresholds.core_line_coverage_percent = 1;
  contract.quality_thresholds.desktop_startup_ms = 999999;
  await writeJson(contractPath, contract);
  const replan = cli(['replan', '--run', runDir, '--file', stagesPath, '--reason', 'wash tampered plan']);
  assert(replan.status !== 0, '篡改快照后 replan 应失败');
  assert((replan.stderr || '').includes('PLAN_TAMPERED'), 'replan 应报告 PLAN_TAMPERED');
  assert(readState(runDir).plan_hashes['stages.json'] === beforeHash, '失败 replan 不应改写计划哈希');
  const init = cli(['init', '--run', runDir, '--json']);
  assert(init.status !== 0, '篡改快照后幂等 init 应失败');
  assert((init.stderr || '').includes('PLAN_TAMPERED'), 'init 应报告 PLAN_TAMPERED');
});

test('upgrade 迁移 schema 0 并拒绝更新 schema', async () => {
  const base = tempDir();
  const runDir = await initRun(base);
  const current = readState(runDir);
  const v0 = {
    schema_version: 0,
    run_id: current.run_id,
    builder_version: current.builder_version,
    title: current.title,
    created_at: current.created_at,
    updated_at: current.updated_at,
    run_dir: current.run_dir,
    workspace: current.workspace,
    current_stage: 'architecture',
    status: 'active',
    stage_attempts: {},
    stage_history: [],
    gate_history: [],
  };
  await writeJson(path.join(runDir, 'state.json'), v0);
  const upgradeRes = expectExit(cli(['upgrade', '--run', runDir, '--json']), 0, 'upgrade v0');
  const upgradeJson = JSON.parse(upgradeRes.stdout);
  assert(upgradeJson.migrated === true, 'upgrade 结果应标记 migrated');
  assert(upgradeJson.state && upgradeJson.state.stage_title, 'upgrade 迁移 JSON 应含 state.stage_title');
  assert(upgradeJson.state.next_action, 'upgrade 迁移 JSON 应含 state.next_action');
  const migrated = readState(runDir);
  assert(migrated.schema_version === 1, '迁移后 schema 应为 1');
  assert(migrated.integrity && migrated.plan_hashes, '迁移后应有 integrity 与 plan_hashes');
  assert(fs.readdirSync(runDir).some((f) => f.startsWith('state.schema0.bak')), '应保留 schema0 备份');
  expectExit(cli(['status', '--run', runDir]), 0, 'status after upgrade');
  expectExit(cli(['upgrade', '--run', runDir]), 0, 'upgrade no-op');
  const future = { ...migrated, schema_version: 2 };
  await writeJson(path.join(runDir, 'state.json'), future);
  const before = sha256FileSync(path.join(runDir, 'state.json'));
  const res = cli(['upgrade', '--run', runDir]);
  assert(res.status !== 0, '更新 schema 应被拒绝');
  assert((res.stderr || '').includes('STATE_SCHEMA_NEWER'), '应报告 STATE_SCHEMA_NEWER');
  assert(sha256FileSync(path.join(runDir, 'state.json')) === before, '拒绝时不应修改原 state');
});

test('upgrade v0 不会重新锚定与已有哈希不一致的快照', async () => {
  const base = tempDir();
  const runDir = await initRun(base);
  const state = readState(runDir);
  const stagesPath = path.join(runDir, 'plan', 'stages.json');
  const stages = readJson(stagesPath);
  stages.stages[0].title = 'tampered title';
  await writeJson(stagesPath, stages);
  state.schema_version = 0;
  delete state.integrity;
  await writeJson(path.join(runDir, 'state.json'), state);
  const res = cli(['upgrade', '--run', runDir, '--json']);
  assert(res.status !== 0, '带旧 plan_hashes 的 v0 迁移应拒绝不匹配快照');
  assert((res.stderr || '').includes('LEGACY_HASH_MISMATCH'), '应报告 LEGACY_HASH_MISMATCH');
  assert(readJson(path.join(runDir, 'state.json')).schema_version === 0, '失败的迁移不应改写 state schema');

  const base2 = tempDir();
  const runDir2 = await setupArchitectureRun(base2);
  expectExit(cli(['gate', '--run', runDir2]), 0, 'architecture gate for upgrade anchor');
  const state2 = readState(runDir2);
  const verificationPath = path.join(runDir2, 'artifacts', 'verification.json');
  const verification = readJson(verificationPath);
  verification.commands.core_tests.description = 'tampered description';
  await writeJson(verificationPath, verification);
  state2.schema_version = 0;
  delete state2.integrity;
  await writeJson(path.join(runDir2, 'state.json'), state2);
  const res2 = cli(['upgrade', '--run', runDir2, '--json']);
  assert(res2.status !== 0, '带旧 verification_sha256 的 v0 迁移应拒绝不匹配验证文件');
  assert((res2.stderr || '').includes('LEGACY_HASH_MISMATCH'), '应报告 verification 的 LEGACY_HASH_MISMATCH');
});

test('安装、覆盖升级、卸载与受保护数据', async () => {
  const base = tempDir();
  const projectRoot = path.join(base, 'project');
  expectExit(script('scripts/install.mjs', ['install', '--scope', 'project', '--project-root', projectRoot]), 0, 'project install');
  const dest = path.join(projectRoot, '.dsh', 'skills', 'life-os-builder');
  assert(exists(path.join(dest, 'AGENTS.md')), '安装后应有 AGENTS.md');
  assert(exists(path.join(dest, 'manifest.json')), '安装后应有 manifest.json');
  const again = script('scripts/install.mjs', ['install', '--scope', 'project', '--project-root', projectRoot]);
  assert(again.status !== 0, '无 --force 不应覆盖已有安装');
  await writeText(path.join(dest, 'runs', 'keep.txt'), 'preserve me');
  chmodFilesRecursive(dest, 0o444);
  expectExit(script('scripts/install.mjs', ['install', '--scope', 'project', '--project-root', projectRoot, '--force']), 0, 'force upgrade over read-only files');
  assert(fs.readFileSync(path.join(dest, 'runs', 'keep.txt'), 'utf8') === 'preserve me', '升级应保留未管理 runs 数据');
  assert((fs.statSync(path.join(dest, 'AGENTS.md')).mode & 0o200) !== 0, '升级后文件应可再次写入');
  expectExit(script('scripts/install.mjs', ['uninstall', '--scope', 'project', '--project-root', projectRoot]), 0, 'uninstall');
  assert(fs.readFileSync(path.join(dest, 'runs', 'keep.txt'), 'utf8') === 'preserve me', '卸载默认应保留 runs 数据');
  const userHome = path.join(base, 'dsh-home');
  expectExit(script('scripts/install.mjs', ['install', '--scope', 'user'], { env: { DSH_HOME: userHome } }), 0, 'user install');
  assert(exists(path.join(userHome, 'skills', 'life-os-builder', 'AGENTS.md')), 'user 安装路径应正确');
  expectExit(script('scripts/install.mjs', ['uninstall', '--scope', 'user'], { env: { DSH_HOME: userHome } }), 0, 'user uninstall');
  const bad = script('scripts/install.mjs', ['install', '--scope', 'project', '--project-root', ROOT]);
  assert(bad.status !== 0, '安装到源树内部应被拒绝');
});

test('完整阶段流程：真实命令失败/恢复、独立验证、完成与历史复验', async () => {
  const base = tempDir();
  const runDir = await setupArchitectureRun(base, { contextId: 'producer-selftest' });
  expectExit(cli(['gate', '--run', runDir]), 0, 'architecture');
  // command failure at core, then recover
  await writeHandoff(runDir, 'core');
  await fsp.rm(path.join(runDir, 'workspace', '.fixture', 'core_tests.ok'), { force: true });
  let res = cli(['gate', '--run', runDir]);
  assert(res.status !== 0, '缺少 core_tests marker 应使 core gate 失败');
  assert((res.stdout || '').includes('TEST'), '应报告 TEST 失败');
  await writeText(path.join(runDir, 'workspace', '.fixture', 'core_tests.ok'), 'ok');
  expectExit(cli(['gate', '--run', runDir]), 0, 'core after fix');
  await writeHandoff(runDir, 'features-a');
  expectExit(cli(['gate', '--run', runDir]), 0, 'features-a');
  await writeHandoff(runDir, 'features-b');
  expectExit(cli(['gate', '--run', runDir]), 0, 'features-b');
  await writeHandoff(runDir, 'features-c');
  expectExit(cli(['gate', '--run', runDir]), 0, 'features-c');
  await writePlatformEvidence(runDir);
  await writeHandoff(runDir, 'platforms');
  expectExit(cli(['gate', '--run', runDir]), 0, 'platforms');
  await writeQualityEvidence(runDir);
  await writeHandoff(runDir, 'quality');
  expectExit(cli(['gate', '--run', runDir]), 0, 'quality');
  // verify stage: packet + invalid reports + fail report + reissue + pass
  expectExit(cli(['verifier-packet', '--run', runDir]), 0, 'verifier-packet');
  let state = readState(runDir);
  assert(state.current_stage === 'verify' && state.verifier.nonce, '应生成 verify nonce');
  const nonce = state.verifier.nonce;
  const packet = readJson(path.join(runDir, 'verifier', 'packet.json'));
  assert(Array.isArray(packet.known_risks) && packet.known_risks.length > 0, 'verifier packet 应包含已知风险摘要');
  let r = await submitReport(base, runDir, makeReport('bad-nonce'));
  assert(r.status !== 0, '错误 nonce 应被拒');
  r = await submitReport(base, runDir, makeReport(nonce, { contextId: 'producer-selftest' }));
  assert(r.status !== 0, '相同上下文 id 应被拒');
  r = await submitReport(base, runDir, makeReport(nonce, { findings: [{ severity: 'P0', title: 'fixture P0', detail: 'fixture' }] }));
  assert(r.status !== 0, 'pass 报告带 P0 应被拒');
  const missingCheckFixture = readJson(path.join(ROOT, 'tests', 'fixtures', 'verifier-report.missing-check.json'));
  r = await submitReport(base, runDir, { ...missingCheckFixture, nonce });
  assert(r.status !== 0, '缺少必需检查应被拒');
  r = await submitReport(base, runDir, makeReport(nonce, { evidencePaths: ['not/does-not-exist.json'] }));
  assert(r.status !== 0, '不存在的 evidence_paths 应被拒');
  r = await submitReport(base, runDir, makeReport(nonce, { result: 'fail', contextId: 'verifier-selftest', failCheck: true }));
  assert(r.status === 2, '合法 fail 报告应被记录并返回 2');
  expectExit(cli(['verifier-packet', '--run', runDir]), 0, 'reissue packet');
  state = readState(runDir);
  const nonce2 = state.verifier.nonce;
  assert(nonce2 !== nonce, '重新生成 packet 应换 nonce');
  const passReport = makeReport(nonce2, { contextId: 'verifier-selftest-2' });
  r = await submitReport(base, runDir, passReport);
  expectExit(r, 0, 'verify pass report');
  await writeHandoff(runDir, 'verify');
  expectExit(cli(['gate', '--run', runDir]), 0, 'verify gate');
  await writeReleaseEvidence(runDir);
  await writeHandoff(runDir, 'package');
  const packetBytes = fs.readFileSync(path.join(runDir, 'verifier', 'packet.json'));
  const reportBytes = fs.readFileSync(path.join(runDir, 'verifier', 'report.json'));
  await fsp.rm(path.join(runDir, 'verifier', 'packet.json'), { force: true });
  await fsp.rm(path.join(runDir, 'verifier', 'report.json'), { force: true });
  let packageRes = cli(['gate', '--run', runDir]);
  assert(packageRes.status !== 0, '删除 verifier 文件后 package gate 应失败');
  assert(((packageRes.stdout || '') + (packageRes.stderr || '')).includes('verifier'), '失败信息应指向 verifier 文件');
  await fsp.writeFile(path.join(runDir, 'verifier', 'packet.json'), packetBytes);
  await fsp.writeFile(path.join(runDir, 'verifier', 'report.json'), reportBytes);
  expectExit(cli(['gate', '--run', runDir]), 0, 'package gate after restoring verifier files');
  state = readState(runDir);
  assert(state.status === 'done' && state.current_stage === 'done', '最终应为 done');
  const verifyGate = state.gate_history.find((g) => g.stage === 'verify');
  const packageGate = state.gate_history.find((g) => g.stage === 'package');
  assert(verifyGate && verifyGate.commands.length === 13, 'verify gate 应真实执行全部 13 个验证命令');
  assert(packageGate && packageGate.commands.length === 13, 'package gate 应真实执行全部 13 个验证命令');
  // idempotent gate: done no-op and historical recheck
  expectExit(cli(['gate', '--run', runDir]), 0, 'gate on done');
  expectExit(cli(['gate', '--run', runDir, '--stage', 'architecture']), 0, 'historical recheck');
  state = readState(runDir);
  assert(state.current_stage === 'done', '历史复验不应推进/回退');
  const metricsRes = expectExit(cli(['metrics', '--run', runDir, '--json']), 0, 'metrics');
  const metrics = JSON.parse(metricsRes.stdout);
  assert(metrics.gates.passed >= 9, 'metrics 应记录 9 个阶段通过');
  assert(metrics.gates.failed >= 2, 'metrics 应记录 core 与 package 门的失败');
  assert(metrics.tokens.actual_usage_reported.length === 0, 'fixture 未报告 actual usage');
  assert(metrics.tokens.usage_unknown_stages.length >= 9, '应标记 unknown 用量阶段');
  const statusRes = expectExit(cli(['status', '--run', runDir, '--json']), 0, 'status after done');
  assert(JSON.parse(statusRes.stdout).status === 'done', 'status --json 应显示 done');
  const doctorRes = expectExit(cli(['doctor', '--run', runDir, '--json']), 0, 'doctor --run');
  assert(JSON.parse(doctorRes.stdout).ok === true, 'doctor --run 应通过');
});

test('release manifest 拒绝缺失产物与哈希不符', async () => {
  const base = tempDir();
  const ws = path.join(base, 'ws');
  await fsp.mkdir(path.join(ws, 'dist'), { recursive: true });
  await writeText(path.join(ws, 'LICENSE'), 'fixture license\n');
  await writeText(path.join(ws, 'CHANGELOG.md'), '# changelog\n');
  await writeText(path.join(ws, 'docs', 'guide.md'), '# guide\n');
  const artifactPaths = {
    windows: 'dist/windows.zip',
    'arch-linux': 'dist/arch.tar.gz',
  };
  for (const [id, rel] of Object.entries(artifactPaths)) await writeText(path.join(ws, rel), `fixture ${id}\n`);
  const contract = readJson(path.join(ROOT, 'seed', 'life-os.contract.json'));
  const manifest = {
    schema_version: 1,
    name: 'life-os',
    version: '1.0.0',
    platforms: {
      windows: { status: 'passed', artifact: artifactPaths.windows, sha256: sha256FileSync(path.join(ws, artifactPaths.windows)), verification: 'platform_windows' },
      'arch-linux': { status: 'passed', artifact: artifactPaths['arch-linux'], sha256: sha256FileSync(path.join(ws, artifactPaths['arch-linux'])), verification: 'platform_arch' },
    },
    docs: ['docs/guide.md'],
    license: 'LICENSE',
    changelog: 'CHANGELOG.md',
  };
  let errors = validateReleaseManifest(manifest, contract, ws);
  assert(errors.length === 0, `完整 release manifest 应通过，实际：${errors.join('；')}`);
  await fsp.rm(path.join(ws, artifactPaths['arch-linux']), { force: true });
  errors = validateReleaseManifest(manifest, contract, ws);
  assert(errors.some((e) => e.includes('arch-linux') && e.includes('产物不存在')), '缺少平台产物应失败');
  await writeText(path.join(ws, artifactPaths['arch-linux']), 'different content\n');
  errors = validateReleaseManifest(manifest, contract, ws);
  assert(errors.some((e) => e.includes('arch-linux') && e.includes('sha256 不匹配')), '哈希不符应失败');
  manifest.platforms['arch-linux'].sha256 = sha256FileSync(path.join(ws, artifactPaths['arch-linux']));
  errors = validateReleaseManifest(manifest, contract, ws);
  assert(errors.length === 0, `修正哈希后应通过：${errors.join('；')}`);
  manifest.platforms['arch-linux'].verification = 'lint';
  errors = validateReleaseManifest(manifest, contract, ws);
  assert(errors.some((e) => e.includes('arch-linux') && e.includes('verification 必须等于 platform_arch')), '平台 verification 必须等于平台命令');
});

test('platform evidence 的路径必须真实存在', async () => {
  const base = tempDir();
  const ws = path.join(base, 'workspace');
  await fsp.mkdir(ws, { recursive: true });
  const contract = readJson(path.join(ROOT, 'seed', 'life-os.contract.json'));
  const commands = { windows: 'platform_windows', 'arch-linux': 'platform_arch' };
  const evidence = { schema_version: 1, platforms: {} };
  for (const platform of contract.platforms) {
    const rel = `workspace/${platform.id}.evidence`;
    await writeText(path.join(base, rel), 'fixture evidence');
    evidence.platforms[platform.id] = { status: 'passed', command: commands[platform.id], evidence: [rel] };
  }
  let errors = validatePlatformEvidence(evidence, contract, base, ws);
  assert(errors.length === 0, `完整平台证据应通过：${errors.join('；')}`);
  evidence.platforms['arch-linux'].evidence = ['workspace/missing.evidence'];
  errors = validatePlatformEvidence(evidence, contract, base, ws);
  assert(errors.some((e) => e.includes('arch-linux') && e.includes('evidence 不存在')), '缺失平台证据文件应失败');
});

test('ZIP 条目携带可读的 Unix 权限', () => {
  const buf = createZip([{ name: 'a.txt', data: Buffer.from('x'), mtime: new Date('2020-01-01T00:00:00Z') }]);
  const idx = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert(idx >= 0, '应能找到 ZIP 中央目录头');
  const mode = (buf.readUInt32LE(idx + 38) >>> 16) & 0o777;
  assert(mode === 0o644, `ZIP 条目权限应为 0644，实际 ${mode.toString(8)}`);
});

test('secret redaction 不输出明文', async () => {
  const fake = ['sk', 'A'.repeat(24)].join('-');
  const out = redactSecrets(`api_key = ${fake}`);
  assert(!out.includes(fake), 'redactSecrets 应移除形似密钥的内容');
  assert(out.includes('REDACTED'), '应留下脱敏标记');
});

async function main() {
  for (const t of tests) {
    try {
      await t.fn();
      process.stdout.write(`PASS ${t.name}\n`);
    } catch (err) {
      failed += 1;
      process.stdout.write(`FAIL ${t.name}\n  ${String(err.message || err).split(/\r?\n/).join('\n  ')}\n`);
    }
  }
  process.stdout.write(`selftest: ${tests.length - failed}/${tests.length} passed\n`);
  if (failed === 0) {
    try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch { /* ignore */ }
  } else {
    process.stdout.write(`临时测试目录保留：${TMP_ROOT}\n`);
  }
  return failed === 0 ? 0 : 1;
}

main().then((code) => { process.exitCode = code; }).catch((err) => {
  process.stderr.write(`selftest 内部错误：${err?.stack || err}\n`);
  process.exitCode = 1;
});
