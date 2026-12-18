import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  CliError,
  exists,
  readJson,
  readText,
  writeJsonAtomic,
  atomicWriteFile,
  sha256FileSync,
  redactSecrets,
  truncate,
  nowIso,
  resolveUnder,
  isInside,
} from './util.mjs';
import {
  validateVerificationCommands,
  validateArchitectureDecisions,
  validateArchitecturePlan,
  effectiveBudget,
} from './plan.mjs';
import { appendRuntimeEvent, verifyPlanSnapshot } from './state.mjs';
import { validateStoredVerifierReport } from './verifier.mjs';

const REQUIRED_HANDOFF_FIELDS = [
  'stage',
  'summary',
  'delivered',
  'changed_files',
  'commands_run',
  'decisions',
  'open_issues',
  'next_inputs',
  'executor_context_id',
];

function failure(code, message, hint = '') {
  return { code, message, hint };
}

function readJsonFileIfExists(file, label) {
  if (!exists(file)) return { missing: true };
  try {
    return { data: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (err) {
    return { error: `${label} 不是合法 JSON：${err.message}` };
  }
}

export async function validateHandoff(runDir, stageId, budgets) {
  const failures = [];
  const file = path.join(runDir, 'handoffs', `${stageId}.json`);
  if (!exists(file)) {
    failures.push(failure('ARTIFACT', `缺少 handoff：handoffs/${stageId}.json`, '完成阶段后写固定字段 JSON，再运行 gate。'));
    return { failures, handoff: null, chars: 0, sha256: null };
  }
  const text = await readText(file, `handoffs/${stageId}.json`);
  const chars = text.length;
  if (chars > budgets.maxHandoffChars) {
    failures.push(failure('BUDGET', `handoff 长度 ${chars} 超过预算 ${budgets.maxHandoffChars}`, '压缩 summary/delivered/next_inputs，把长日志留为路径。'));
  }
  let handoff;
  try {
    handoff = JSON.parse(text);
  } catch (err) {
    failures.push(failure('ARTIFACT', `handoff 不是合法 JSON：${err.message}`));
    return { failures, handoff: null, chars, sha256: null };
  }
  for (const field of REQUIRED_HANDOFF_FIELDS) {
    if (!(field in handoff)) failures.push(failure('ARTIFACT', `handoff 缺少字段：${field}`));
  }
  if (handoff.stage !== stageId) failures.push(failure('ARTIFACT', `handoff.stage 应为 ${stageId}，实际为 ${String(handoff.stage)}`));
  if (typeof handoff.summary !== 'string' || !handoff.summary.trim()) failures.push(failure('ARTIFACT', 'handoff.summary 不能为空'));
  if (!Array.isArray(handoff.delivered) || handoff.delivered.length === 0) failures.push(failure('ARTIFACT', 'handoff.delivered 必须是非空数组'));
  for (const key of ['changed_files', 'commands_run', 'decisions', 'open_issues', 'next_inputs']) {
    if (!Array.isArray(handoff[key])) failures.push(failure('ARTIFACT', `handoff.${key} 必须是数组`));
  }
  if (typeof handoff.executor_context_id !== 'string' || !handoff.executor_context_id.trim()) {
    failures.push(failure('ARTIFACT', 'handoff.executor_context_id 不能为空'));
  }
  if (handoff.usage != null && (typeof handoff.usage !== 'object' || Array.isArray(handoff.usage))) {
    failures.push(failure('ARTIFACT', 'handoff.usage 必须是对象'));
  }
  return { failures, handoff, chars, sha256: sha256FileSync(file) };
}

async function runDeclaredCommand({ runDir, workspace, stageId, id, cmd, budgets, gateLabel }) {
  const startedAt = nowIso();
  const start = Date.now();
  const argv = Array.isArray(cmd.argv) ? cmd.argv.map(String) : [];
  const timeoutMs = Math.max(1000, (Number(cmd.timeoutSec ?? budgets.defaultCommandTimeoutSec) || 600) * 1000);
  const cwd = resolveUnder(workspace, cmd.cwd || '.', `command ${id} cwd`);
  const evidenceDir = path.join(runDir, 'evidence', stageId, gateLabel || 'gate');
  await fsp.mkdir(evidenceDir, { recursive: true });
  const safeId = /^[A-Za-z0-9_.-]+$/.test(id) ? id : `cmd-${Buffer.from(id).toString('hex').slice(0, 16)}`;
  const logPath = path.join(evidenceDir, `${safeId}.log`);
  const evidencePath = path.join(evidenceDir, `${safeId}.json`);
  const maxLogBytes = budgets.maxEvidenceLogBytes || 2000000;
  let stdout = '';
  let stderr = '';
  let logBytes = 0;
  let truncated = false;
  let timedOut = false;
  let spawnError = null;
  let child;
  const appendChunk = (target, chunk) => {
    const text = chunk.toString('utf8');
    logBytes += Buffer.byteLength(text);
    if (logBytes > maxLogBytes) {
      if (!truncated) target += '\n...[日志超过长度上限，已截断]...\n';
      truncated = true;
      return target;
    }
    return target + text;
  };
  const result = await new Promise((resolve) => {
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd,
        env: { ...process.env, LIFE_OS_RUN: runDir, LIFE_OS_WORKSPACE: workspace, LIFE_OS_STAGE: stageId },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      resolve({ code: null, signal: null, error: err.message });
      return;
    }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        finish({ code: null, signal: 'SIGKILL', error: `超时（${timeoutMs}ms）` });
      }, 2000).unref?.();
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout = appendChunk(stdout, chunk); });
    child.stderr?.on('data', (chunk) => { stderr = appendChunk(stderr, chunk); });
    child.on('error', (err) => {
      spawnError = err.message;
      finish({ code: null, signal: null, error: err.message });
    });
    child.on('close', (code, signal) => finish({ code, signal, error: spawnError || (timedOut ? '超时' : null) }));
  });
  const durationMs = Date.now() - start;
  const expectedExitCode = 0;
  const passed = !timedOut && !result.error && result.code === expectedExitCode;
  const redactedStdout = redactSecrets(stdout);
  const redactedStderr = redactSecrets(stderr);
  const stdoutPart = truncated ? redactedStdout + '\n...[输出超过上限，已截断]...\n' : redactedStdout;
  const stderrPart = truncated ? redactedStderr + '\n...[输出超过上限，已截断]...\n' : redactedStderr;
  const logText = [
    `# command: ${redactSecrets(argv.join(' '))}`,
    `# cwd: ${cwd}`,
    `# exitCode: ${String(result.code)}`,
    `# signal: ${String(result.signal)}`,
    `# expectedExitCode: ${expectedExitCode}`,
    `# durationMs: ${durationMs}`,
    `# timedOut: ${timedOut}`,
    `# error: ${result.error || ''}`,
    '',
    '=== STDOUT ===',
    stdoutPart,
    '',
    '=== STDERR ===',
    stderrPart,
    '',
  ].join('\n');
  await atomicWriteFile(logPath, logText);
  const summary = truncate(redactSecrets(`${stdout}\n${stderr}`.trim()), budgets.maxCommandOutputSummaryChars || 2000);
  const evidence = {
    schema_version: 1,
    stage: stageId,
    commandId: id,
    argv: argv.map((a) => redactSecrets(a)),
    cwd: path.relative(runDir, cwd).split(path.sep).join('/') || '.',
    expectedExitCode,
    exitCode: result.code,
    signal: result.signal,
    timedOut,
    error: result.error ? redactSecrets(result.error) : null,
    passed,
    startedAt,
    durationMs,
    logPath: path.relative(runDir, logPath).split(path.sep).join('/'),
    summary,
    redacted: true,
    logTruncated: truncated,
  };
  const evidenceRel = path.relative(runDir, evidencePath).split(path.sep).join('/');
  await writeJsonAtomic(evidencePath, evidence);
  await appendRuntimeEvent(runDir, {
    type: 'gate_command',
    stage: stageId,
    commandId: id,
    exitCode: result.code,
    timedOut,
    passed,
    durationMs,
    evidencePath: evidenceRel,
    logPath: evidence.logPath,
    truncated,
  });
  return { ...evidence, evidencePath: evidenceRel };
}

export function validateQualityReport(report, contract, workspace, packages = []) {
  const errors = [];
  if (!report || typeof report !== 'object') return ['quality-report 必须是对象'];
  if (report.schema_version !== 1) errors.push('quality-report.schema_version 必须为 1');
  if (report.status !== 'passed') errors.push('quality-report.status 必须为 passed');
  const tests = report.tests || {};
  for (const key of ['unit', 'integration', 'tui', 'migration_backup', 'platforms']) {
    if (tests[key] !== true) errors.push(`quality-report.tests.${key} 必须为 true`);
  }
  const thresholds = contract.quality_thresholds || {};
  const coverage = report.coverage || {};
  if (typeof coverage.core_line_percent !== 'number') errors.push('quality-report.coverage.core_line_percent 必须是数字');
  else if (coverage.core_line_percent < (thresholds.core_line_coverage_percent ?? 70)) {
    const ex = coverage.exception;
    if (!ex || typeof ex !== 'object' || !['reason', 'scope', 'evidence'].every((k) => typeof ex[k] === 'string' && ex[k].trim())) {
      errors.push(`核心行覆盖率 ${coverage.core_line_percent}% 低于阈值 ${thresholds.core_line_coverage_percent ?? 70}%，且缺少格式正确的 coverage.exception`);
    }
  }
  if (!Array.isArray(report.work_packages_completed)) errors.push('quality-report.work_packages_completed 必须是数组');
  else {
    for (const pkg of packages) {
      if (!report.work_packages_completed.includes(pkg.id)) errors.push(`quality-report.work_packages_completed 缺少工作包：${pkg.id}`);
    }
  }
  if (report.security?.status !== 'passed') errors.push('quality-report.security.status 必须为 passed');
  if (report.accessibility?.status !== 'passed') errors.push('quality-report.accessibility.status 必须为 passed');
  if (report.accessibility?.min_terminal !== (thresholds.min_terminal || '80x24')) errors.push('quality-report.accessibility.min_terminal 必须匹配目标契约');
  if (report.accessibility?.keyboard_only !== true) errors.push('quality-report.accessibility.keyboard_only 必须为 true');
  if (report.accessibility?.color_not_only !== true) errors.push('quality-report.accessibility.color_not_only 必须为 true');
  const perf = report.performance || {};
  const perfMap = [
    ['desktop_startup_ms', thresholds.desktop_startup_ms],
    ['interaction_ms_at_10000', thresholds.task_interaction_ms_at_10000],
    ['search_ms_at_10000', thresholds.search_ms_at_10000],
  ];
  for (const [key, max] of perfMap) {
    if (typeof perf[key] !== 'number') errors.push(`quality-report.performance.${key} 必须是数字`);
    else if (typeof max === 'number' && perf[key] > max) errors.push(`quality-report.performance.${key}=${perf[key]} 超过阈值 ${max}`);
  }
  if (!Array.isArray(report.docs) || report.docs.length < 4) errors.push('quality-report.docs 至少需要 4 个文档路径');
  else {
    for (const doc of report.docs) {
      try {
        const abs = resolveUnder(workspace, doc, `quality-report 文档 ${doc}`);
        if (!exists(abs) || !fs.statSync(abs).isFile() || fs.statSync(abs).size === 0) errors.push(`quality-report 文档不存在或为空：${doc}`);
      } catch (err) {
        errors.push(`quality-report 文档路径非法：${err.message}`);
      }
    }
  }
  if (!report.open_defects || report.open_defects.p0 !== 0 || report.open_defects.p1 !== 0) errors.push('quality-report.open_defects 的 p0 与 p1 必须为 0');
  return errors;
}

export function validatePlatformEvidence(evidence, contract, runDir, workspace) {
  const errors = [];
  if (!evidence || typeof evidence !== 'object') return ['platform-evidence 必须是对象'];
  if (evidence.schema_version !== 1) errors.push('platform-evidence.schema_version 必须为 1');
  const platforms = evidence.platforms;
  if (!platforms || typeof platforms !== 'object') return [...errors, 'platform-evidence.platforms 必须是对象'];
  for (const platform of contract.platforms) {
    const e = platforms[platform.id];
    if (!e) {
      errors.push(`平台 ${platform.id} 缺少证据`);
      continue;
    }
    if (e.status !== 'passed') errors.push(`平台 ${platform.id} 状态不是 passed（当前 ${String(e.status)}）`);
    if (e.command !== platform.verification_command) errors.push(`平台 ${platform.id} command 应为 ${platform.verification_command}`);
    if (!Array.isArray(e.evidence) || e.evidence.length === 0) errors.push(`平台 ${platform.id} evidence 不能为空`);
    else {
      for (const ev of e.evidence) {
        if (typeof ev !== 'string' || !ev.trim()) {
          errors.push(`平台 ${platform.id} evidence 含空路径`);
          continue;
        }
        let candidates = [];
        if (path.isAbsolute(ev)) candidates = [path.resolve(ev)];
        else {
          candidates = [path.resolve(runDir, ev), path.resolve(workspace, ev)];
        }
        const ok = candidates.some((cand) => {
          if (!exists(cand)) return false;
          return isInside(runDir, cand) || isInside(workspace, cand);
        });
        if (!ok) errors.push(`平台 ${platform.id} evidence 不存在或不在本次运行范围内：${ev}`);
      }
    }
  }
  return errors;
}

export function validateReleaseManifest(manifest, contract, workspace) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') return ['release-manifest 必须是对象'];
  if (manifest.schema_version !== 1) errors.push('release-manifest.schema_version 必须为 1');
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) errors.push('release-manifest.name 不能为空');
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) errors.push('release-manifest.version 不能为空');
  if (!manifest.platforms || typeof manifest.platforms !== 'object') return [...errors, 'release-manifest.platforms 必须是对象'];
  for (const platform of contract.platforms) {
    const e = manifest.platforms[platform.id];
    if (!e) {
      errors.push(`release-manifest 缺少平台 ${platform.id}`);
      continue;
    }
    if (e.status !== 'passed') errors.push(`release-manifest 平台 ${platform.id} 状态不是 passed`);
    if (e.verification !== platform.verification_command) {
      errors.push(`release-manifest 平台 ${platform.id} verification 必须等于 ${platform.verification_command}`);
    }
    if (typeof e.artifact !== 'string' || !e.artifact.trim()) {
      errors.push(`release-manifest 平台 ${platform.id} 缺少 artifact`);
    } else {
      try {
        const abs = resolveUnder(workspace, e.artifact, `release artifact ${platform.id}`);
        if (!exists(abs) || !fs.statSync(abs).isFile() || fs.statSync(abs).size === 0) {
          errors.push(`release-manifest 平台 ${platform.id} 产物不存在或为空：${e.artifact}`);
        } else if (typeof e.sha256 !== 'string' || sha256FileSync(abs) !== e.sha256) {
          errors.push(`release-manifest 平台 ${platform.id} 产物 sha256 不匹配`);
        }
      } catch (err) {
        errors.push(`release-manifest 平台 ${platform.id} 产物路径非法：${err.message}`);
      }
    }
  }
  if (!Array.isArray(manifest.docs) || manifest.docs.length === 0) errors.push('release-manifest.docs 不能为空');
  else {
    for (const doc of manifest.docs) {
      try {
        const abs = resolveUnder(workspace, doc, `release doc ${doc}`);
        if (!exists(abs) || !fs.statSync(abs).isFile() || fs.statSync(abs).size === 0) errors.push(`release-manifest 文档不存在或为空：${doc}`);
      } catch (err) {
        errors.push(`release-manifest 文档路径非法：${err.message}`);
      }
    }
  }
  for (const key of ['license', 'changelog']) {
    if (typeof manifest[key] !== 'string' || !manifest[key].trim()) errors.push(`release-manifest.${key} 不能为空`);
    else {
      try {
        const abs = resolveUnder(workspace, manifest[key], `release ${key}`);
        if (!exists(abs) || !fs.statSync(abs).isFile() || fs.statSync(abs).size === 0) errors.push(`release-manifest.${key} 文件不存在或为空：${manifest[key]}`);
      } catch (err) {
        errors.push(`release-manifest.${key} 路径非法：${err.message}`);
      }
    }
  }
  return errors;
}

export async function evaluateStageGate({ runDir, state, plan, stage }) {
  const failures = [];
  const budgets = effectiveBudget(stage, plan.budgets);
  const gateLabel = `gate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const workspace = areWorkspaceOk(state, runDir) ? path.resolve(runDir, state.workspace) : path.resolve(runDir, state.workspace);
  let handoffResult;
  try {
    handoffResult = await validateHandoff(runDir, stage.id, budgets);
  } catch (err) {
    if (err instanceof CliError) {
      return { failures: [failure('ARTIFACT', err.message, err.hint)], commands: [], handoff: null, gateLabel, handoffChars: 0, handoffSha: null };
    }
    throw err;
  }
  for (const f of handoffResult.failures) failures.push(f);
  if (handoffResult.failures.length > 0) return { failures, commands: [], handoff: handoffResult.handoff, gateLabel, handoffChars: handoffResult.chars, handoffSha: handoffResult.sha256 };

  if (!exists(workspace) || !fs.statSync(workspace).isDirectory()) {
    failures.push(failure('ARTIFACT', `工作区不存在或不是目录：${workspace}`, 'init 时创建或显式传入 --workspace。'));
    return { failures, commands: [], handoff: handoffResult.handoff, gateLabel, handoffChars: handoffResult.chars, handoffSha: handoffResult.sha256 };
  }

  const verificationPath = path.join(runDir, 'artifacts', 'verification.json');
  let verification = null;
  if (!exists(verificationPath)) {
    failures.push(failure('ARTIFACT', '缺少 artifacts/verification.json', 'architecture 阶段必须生成验证命令计划。'));
  } else {
    try {
      verification = JSON.parse(await fsp.readFile(verificationPath, 'utf8'));
    } catch (err) {
      failures.push(failure('ARTIFACT', `artifacts/verification.json 无法解析：${err.message}`));
    }
  }
  const verificationSha = exists(verificationPath) ? sha256FileSync(verificationPath) : null;
  if (verification) {
    if (state.verification_sha256 && verificationSha !== state.verification_sha256) {
      failures.push(
        failure('GATE', 'artifacts/verification.json 在 architecture gate 通过后被修改', '验证命令与验收映射在 architecture 后冻结；不要降低验收，需变更请新建运行并重新规划。'),
      );
    } else if (stage.special !== 'architecture' && !state.verification_sha256) {
      failures.push(failure('GATE', '运行缺少 architecture 阶段对 verification.json 的冻结哈希', '重新通过 architecture gate 或新建运行。'));
    }
  }
  const commandIds = verification?.commands ? Object.keys(verification.commands) : [];

  if (stage.special === 'architecture') {
    const decisions = readJsonFileIfExists(path.join(runDir, 'artifacts', 'decisions.json'), 'artifacts/decisions.json');
    if (decisions.missing) failures.push(failure('ARTIFACT', '缺少 artifacts/decisions.json'));
    else if (decisions.error) failures.push(failure('ARTIFACT', decisions.error));
    else for (const e of validateArchitectureDecisions(decisions.data)) failures.push(failure('GATE', e));
    if (verification) {
      for (const e of validateVerificationCommands(verification.commands, stage.requireVerificationIds || [], budgets)) {
        failures.push(failure('GATE', e));
      }
    }
    const planJson = readJsonFileIfExists(path.join(runDir, 'artifacts', 'plan.json'), 'artifacts/plan.json');
    if (planJson.missing) failures.push(failure('ARTIFACT', '缺少 artifacts/plan.json'));
    else if (planJson.error) failures.push(failure('ARTIFACT', planJson.error));
    else {
      for (const e of validateArchitecturePlan(planJson.data, plan.workPackages.packages, commandIds)) {
        failures.push(failure('GATE', e));
      }
    }
  } else if (verification) {
    for (const e of validateVerificationCommands(verification.commands, stage.requiredCommands || [], budgets)) {
      failures.push(failure('GATE', e));
    }
  }

  const commands = [];
  const canRunCommands = failures.length === 0 && verification && stage.requiredCommands.length > 0;
  if (canRunCommands) {
    for (const id of stage.requiredCommands) {
      const cmd = verification.commands[id];
      const evidence = await runDeclaredCommand({ runDir, workspace, stageId: stage.id, id, cmd, budgets, gateLabel });
      commands.push(evidence);
      if (!evidence.passed) {
        failures.push(
          failure(
            'TEST',
            `命令 ${id} 失败：exitCode=${String(evidence.exitCode)}, timedOut=${evidence.timedOut}${evidence.error ? ', error=' + evidence.error : ''}`,
            `查看 ${evidence.logPath}，修复后重跑 gate；不要改 verification.json 来绕过。`,
          ),
        );
      }
    }
  } else if (stage.requiredCommands.length > 0 && failures.length === 0) {
    failures.push(failure('ARTIFACT', '缺少可执行的验证计划', '先完成 architecture 阶段的 verification.json。'));
  }

  for (const rel of stage.requiredArtifacts || []) {
    try {
      const abs = resolveUnder(runDir, rel, `artifact ${rel}`);
      if (!exists(abs) || !fs.statSync(abs).isFile() || fs.statSync(abs).size === 0) {
        failures.push(failure('ARTIFACT', `阶段产物不存在或为空：${rel}`));
      } else if (rel.endsWith('.json')) {
        try {
          JSON.parse(await fsp.readFile(abs, 'utf8'));
        } catch (err) {
          failures.push(failure('ARTIFACT', `阶段产物 JSON 非法：${rel}（${err.message}）`));
        }
      }
    } catch (err) {
      failures.push(failure('ARTIFACT', `阶段产物路径非法：${rel}（${err.message}）`));
    }
  }

  if (stage.special === 'platforms') {
    const file = path.join(runDir, 'artifacts', 'platform-evidence.json');
    const parsed = readJsonFileIfExists(file, 'artifacts/platform-evidence.json');
    if (!parsed.missing && !parsed.error) {
      for (const e of validatePlatformEvidence(parsed.data, plan.contract, runDir, workspace)) failures.push(failure('GATE', e));
    }
  } else if (stage.special === 'quality') {
    const file = path.join(runDir, 'artifacts', 'quality-report.json');
    const parsed = readJsonFileIfExists(file, 'artifacts/quality-report.json');
    if (!parsed.missing && !parsed.error) {
      for (const e of validateQualityReport(parsed.data, plan.contract, workspace, plan.workPackages.packages)) failures.push(failure('GATE', e));
    }
  } else if (stage.special === 'verify') {
    for (const e of await validateStoredVerifierReport(runDir, state, plan)) {
      failures.push(failure(e.code || 'VERIFY', e.message));
    }
  } else if (stage.special === 'release') {
    for (const e of await validateStoredVerifierReport(runDir, state, plan)) {
      failures.push(failure(e.code || 'VERIFY', e.message));
    }
    const file = path.join(runDir, 'artifacts', 'release-manifest.json');
    const parsed = readJsonFileIfExists(file, 'artifacts/release-manifest.json');
    if (!parsed.missing && !parsed.error) {
      for (const e of validateReleaseManifest(parsed.data, plan.contract, workspace)) failures.push(failure('GATE', e));
    }
  }

  return { failures, commands, handoff: handoffResult.handoff, verificationSha, gateLabel, handoffChars: handoffResult.chars, handoffSha: handoffResult.sha256 };
}

function areWorkspaceOk(state, runDir) {
  return typeof state.workspace === 'string' && state.workspace.length > 0;
}
