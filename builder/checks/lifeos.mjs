#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  CliError,
  assertKnownFlags,
  parseArgs,
  optionalStringFlag,
  requireStringFlag,
  nowIso,
  randomId,
  exists,
  sha256FileSync,
  sha256Text,
  truncate,
  redactSecrets,
  resolveUnder,
  ensureDir,
  writeJsonAtomic,
  writeTextAtomic,
} from './lib/util.mjs';
import {
  STATE_SCHEMA_VERSION,
  SUPPORTED_COMMANDS,
  PACKAGE_NAME,
  PLATFORM_IDS,
} from './lib/constants.mjs';
import {
  loadState,
  loadStateRaw,
  saveState,
  withLock,
  verifyPlanSnapshot,
  writeStateMarkdown,
  appendRuntimeEvent,
  readRuntime,
  verifyRuntimeChain,
  planFileHashes,
  stateSummary,
  createRunDirs,
  runPaths,
} from './lib/state.mjs';
import {
  loadConfigSet,
  validateStaticConfigs,
  loadRunPlan,
  stageById,
  effectiveBudget,
  validateReplanMonotonic,
} from './lib/plan.mjs';
import { evaluateStageGate } from './lib/gates.mjs';
import { buildStageContext } from './lib/context.mjs';
import { issueVerifierPacket, validateReportObject } from './lib/verifier.mjs';
import { verifyManifest, readPackageVersion } from './lib/manifest.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(HERE, '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')).version;

const HELP = `${PACKAGE_NAME} v${VERSION} · DSH 可执行编排器

用法：
  node checks/lifeos.mjs <命令> [选项]

命令：
  help                 显示本帮助
  doctor               检查 Node、包完整性、可选运行状态与工具链（不自动安装）
  init                 初始化一次运行；默认运行目录为 ./life-os-run
  status               查看当前阶段、尝试、阻塞原因与下一步
  next                 生成当前阶段的最小上下文任务书
  gate                 校验当前阶段并推进（真实运行验证命令并保存证据）
  verifier-packet      在 verify 阶段生成独立验证包与 nonce
  verify               提交独立上下文产出的 verifier 报告
  stop                 终止本次运行（需 --reason）
  unblock              从 blocked 恢复（需 --reason；保留历史）
  unlock               清理遗留锁（需 --force）
  metrics              汇总 token/字符估算、门通过率、命令耗时等（不伪造实际用量）
  upgrade              迁移旧 schema 的运行状态（当前 schema=${STATE_SCHEMA_VERSION}）
  replan               在尚无 gate 通过时替换阶段计划快照（需 --file 与 --reason）

常用选项：
  --run <dir>          运行目录；init 可省略（默认 ./life-os-run）
  --workspace <dir>    init 时指定 life-os 工作区（默认 <run>/workspace）
  --context-id <id>    init 时显式记录生产者上下文 ID（默认读取 DSH_SESSION_ID 或生成随机短 ID）
  --stage <id>         gate 时复验历史阶段（不重复推进）；用于幂等复核
  --report <file>      verify 时指定 verifier 报告 JSON
  --file <file>        replan 时指定新的 stages.json
  --reason <text>      stop/unblock/replan 的原因
  --force              unlock 强制清理遗留锁
  --json               以 JSON 输出（doctor/status/gate/metrics 等）
  --help               显示本帮助

一句话启动：
  把工作目录设为 life-os-builder 根目录，然后对 DSH 说：执行 life-os-builder，生成完整生产级 life-os

边界：
  本控制器不调用模型、不管理 API 凭据、不自动启动 DSH 会话。每阶段由 DSH 执行者按需加载模块并运行 gate；需要新上下文时请开新 DSH 会话继续。独立验证必须使用全新会话/独立 subagent。
`;

function resolveRunDir(flags, { optional = false } = {}) {
  const raw = flags.run;
  if (raw === true) throw new CliError('BAD_ARGS', '--run 需要一个目录参数');
  if (raw === undefined || raw === '') {
    if (optional) return path.resolve(process.cwd(), 'life-os-run');
    return path.resolve(process.cwd(), 'life-os-run');
  }
  if (typeof raw !== 'string') throw new CliError('BAD_ARGS', '--run 需要一个目录参数');
  return path.resolve(process.cwd(), raw);
}

function emit(flags, human, obj) {
  if (flags.json) process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
  else process.stdout.write((Array.isArray(human) ? human.join('\n') : String(human)) + '\n');
}

function shortFailures(failures) {
  return failures.map((f) => `[${f.code}] ${redactSecrets(f.message)}${f.hint ? ' — ' + redactSecrets(f.hint) : ''}`);
}

function gateFailuresToArray(failures) {
  return failures.slice(0, 25).map((f) => ({ code: f.code, message: truncate(redactSecrets(f.message), 1000), hint: truncate(redactSecrets(f.hint || ''), 500) }));
}

async function commit(runDir, state, plan, event) {
  const saved = await saveState(runDir, state);
  await writeStateMarkdown(runDir, saved, plan?.stagesConfig || null);
  await appendRuntimeEvent(runDir, { ...event, stateHash: saved.integrity.value });
  return saved;
}

async function loadRunPlanChecked(runDir, state) {
  await verifyPlanSnapshot(runDir, state);
  return loadRunPlan(runDir);
}

function orderedStageIds(plan) {
  const byId = new Map(plan.stagesConfig.stages.map((s) => [s.id, s]));
  const out = [];
  const seen = new Set();
  let cur = plan.stagesConfig.stages[0];
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.push(cur.id);
    if (cur.next === 'done') break;
    cur = byId.get(cur.next);
  }
  return out;
}

async function cmdInit(flags) {
  assertKnownFlags(flags, ['run', 'workspace', 'context-id', 'title', 'json', 'help']);
  const runDir = resolveRunDir(flags);
  if (exists(path.join(runDir, 'state.json'))) {
    const state = await loadState(runDir);
    await verifyPlanSnapshot(runDir, state);
    const plan = await loadRunPlan(runDir);
    emit(flags, [
      `运行已存在，未修改：${runDir}`,
      `状态：${state.status}；当前阶段：${state.current_stage}`,
      `下一步：node checks/lifeos.mjs next --run ${runDir}`,
    ], { alreadyInitialized: true, runDir, state: stateSummary(state, plan) });
    return 0;
  }
  if (exists(runDir)) {
    const entries = fs.readdirSync(runDir).filter((x) => x !== '.lock');
    if (entries.length > 0) {
      throw new CliError('RUN_DIR_NOT_EMPTY', `运行目录非空且没有 state.json：${runDir}`, '换一个运行目录，或清理该空目录后重试；不要覆盖未知文件。');
    }
  }
  const configs = await loadConfigSet(PACKAGE_ROOT);
  const configErrors = await validateStaticConfigs({ ...configs, packageRoot: PACKAGE_ROOT });
  if (configErrors.length > 0) {
    throw new CliError('INVALID_PACKAGE', `交付包静态配置无效：${configErrors.join('；')}`, '先运行 doctor 并修复交付包。');
  }
  const explicitWorkspace = optionalStringFlag(flags, 'workspace');
  const workspace = explicitWorkspace
    ? path.resolve(process.cwd(), explicitWorkspace)
    : path.join(runDir, 'workspace');
  await ensureDir(runDir);
  return withLock(runDir, async () => {
    if (exists(path.join(runDir, 'state.json'))) {
      const state = await loadState(runDir);
      await verifyPlanSnapshot(runDir, state);
      const plan = await loadRunPlan(runDir);
      emit(flags, `运行已存在，未修改：${runDir}`, { alreadyInitialized: true, runDir, state: stateSummary(state, plan) });
      return 0;
    }
    await createRunDirs(runDir);
    await ensureDir(workspace);
    const planDir = path.join(runDir, 'plan');
    const snapshots = [
      ['stages.json', configs.stagesConfig],
      ['budgets.json', configs.budgets],
      ['work-packages.json', configs.workPackages],
      ['life-os.contract.json', configs.contract],
    ];
    for (const [name, value] of snapshots) {
      await writeJsonAtomic(path.join(planDir, name), value);
    }
    await writeTextAtomic(path.join(planDir, 'life-os.contract.md'), await fsp.readFile(path.join(PACKAGE_ROOT, 'seed', 'life-os.contract.md'), 'utf8'));
    const plan_hashes = await planFileHashes(planDir);
    const contextId = optionalStringFlag(flags, 'context-id') || process.env.DSH_SESSION_ID || `producer-${randomId(6)}`;
    const createdAt = nowIso();
    const state = {
      schema_version: STATE_SCHEMA_VERSION,
      run_id: `run-${createdAt.replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomId(3)}`,
      builder_version: VERSION,
      title: optionalStringFlag(flags, 'title') || 'life-os build',
      created_at: createdAt,
      updated_at: createdAt,
      run_dir: runDir,
      workspace,
      current_stage: configs.stagesConfig.stages[0].id,
      status: 'active',
      producer_context_id: contextId,
      stage_attempts: {},
      total_failed_gates: 0,
      stage_history: [],
      gate_history: [],
      plan_hashes,
      verification_sha256: null,
      context: {},
      verifier: null,
      failure: null,
      replan_history: [],
    };
    const saved = await saveState(runDir, state);
    await writeStateMarkdown(runDir, saved, configs.stagesConfig);
    await appendRuntimeEvent(runDir, {
      type: 'init',
      runId: state.run_id,
      builderVersion: VERSION,
      stage: state.current_stage,
      workspace,
      planHashes: plan_hashes,
      stateHash: saved.integrity.value,
    });
    emit(flags, [
      `已初始化：${runDir}`,
      `工作区：${workspace}`,
      `当前阶段：${state.current_stage}`,
      `下一步：node checks/lifeos.mjs next --run ${runDir}`,
    ], { ok: true, runDir, workspace, state: stateSummary(saved, configs.stagesConfig) });
    return 0;
  });
}

async function cmdStatus(flags) {
  assertKnownFlags(flags, ['run', 'json', 'help']);
  const runDir = resolveRunDir(flags);
  const state = await loadState(runDir);
  const plan = await loadRunPlanChecked(runDir, state);
  const summary = stateSummary(state, plan.stagesConfig);
  emit(flags, [
    `运行：${state.run_id}（${state.status}）`,
    `运行目录：${runDir}`,
    `当前阶段：${state.current_stage}${summary.stage_title ? ' · ' + summary.stage_title : ''}`,
    `工作区：${state.workspace}`,
    `失败尝试：${JSON.stringify(state.stage_attempts)}`,
    state.failure ? `最近失败：[${state.failure.code}] ${state.failure.reason}` : '最近失败：无',
    state.verifier ? `独立验证：${state.verifier.status}${state.verifier.result ? ' / ' + state.verifier.result : ''}` : '独立验证：尚未开始',
    `下一步：${summary.next_action}`,
  ], summary);
  return 0;
}

async function cmdNext(flags) {
  assertKnownFlags(flags, ['run', 'json', 'help']);
  const runDir = resolveRunDir(flags);
  const initial = await loadState(runDir);
  if (initial.status !== 'active') {
    throw new CliError('BAD_STATE', `当前状态为 ${initial.status}，不能生成下一阶段任务书`, initial.status === 'blocked' ? `先运行 unblock --run ${runDir} --reason "<原因>"` : '需要继续请新建运行。');
  }
  return withLock(runDir, async () => {
    const state = await loadState(runDir);
    if (state.status !== 'active') throw new CliError('BAD_STATE', `当前状态为 ${state.status}，不能生成下一阶段任务书`);
    const plan = await loadRunPlanChecked(runDir, state);
    const stage = stageById(plan.stagesConfig, state.current_stage);
    if (!stage) throw new CliError('BAD_STATE', `当前阶段不存在：${state.current_stage}`, '检查阶段计划快照。');
    const { prompt, metadata } = buildStageContext({ runDir, builderRoot: PACKAGE_ROOT, state, plan, stage });
    const promptRel = `prompts/${stage.id}.md`;
    const contextRel = `prompts/${stage.id}.context.json`;
    const promptPath = path.join(runDir, promptRel);
    const contextPath = path.join(runDir, contextRel);
    await fsp.mkdir(path.join(runDir, 'prompts'), { recursive: true });
    await writeTextAtomic(promptPath, prompt);
    const contextMeta = { ...metadata, prompt_path: promptRel, prompt_sha256: sha256Text(prompt) };
    await writeJsonAtomic(contextPath, contextMeta);
    state.context = {
      stage: stage.id,
      prompt_path: promptRel,
      context_path: contextRel,
      prompt_chars: prompt.length,
      estimated_tokens: metadata.estimated_tokens,
      prompt_sha256: contextMeta.prompt_sha256,
      included_files: metadata.included_files.map((f) => ({ path: f.path, chars: f.chars, role: f.role })),
      generated_at: metadata.generated_at,
    };
    await commit(runDir, state, plan, {
      type: 'next',
      stage: stage.id,
      promptPath: promptRel,
      promptChars: prompt.length,
      estimatedTokens: metadata.estimated_tokens,
      includedFiles: metadata.included_files.length,
      promptSha256: contextMeta.prompt_sha256,
    });
    emit(flags, [
      `阶段任务书已生成：${promptPath}`,
      `上下文清单：${contextPath}`,
      `阶段：${stage.id}；prompt 字符数：${prompt.length}；估算 token：${metadata.estimated_tokens}；允许读取文件：${metadata.included_files.length}`,
      `下一步：读该任务书与当前阶段模块（${stage.module}）后执行；完成后运行 gate --run ${runDir}`,
    ], {
      ok: true,
      stage: stage.id,
      promptPath,
      contextPath,
      promptChars: prompt.length,
      estimatedTokens: metadata.estimated_tokens,
      includedFiles: metadata.included_files,
    });
    return 0;
  });
}

async function cmdGate(flags) {
  assertKnownFlags(flags, ['run', 'stage', 'json', 'help']);
  const runDir = resolveRunDir(flags);
  let snapshot = await loadState(runDir);
  if (snapshot.status === 'done' && !flags.stage) {
    emit(flags, `运行已完成（done）：${runDir}`, { ok: true, alreadyDone: true, runDir });
    return 0;
  }
  if (!['active', 'done'].includes(snapshot.status)) {
    throw new CliError('BAD_STATE', `当前状态为 ${snapshot.status}，不能运行 gate`, snapshot.status === 'blocked' ? `先运行 unblock --run ${runDir} --reason "<原因>"` : '本次运行已停止；继续请新建运行。');
  }
  return withLock(runDir, async () => {
    const state = await loadState(runDir);
    if (!['active', 'done'].includes(state.status)) throw new CliError('BAD_STATE', `当前状态为 ${state.status}，不能运行 gate`);
    const plan = await loadRunPlanChecked(runDir, state);
    const ordered = orderedStageIds(plan);
    const currentIndex = ordered.indexOf(state.current_stage);
    if (flags.stage === true) throw new CliError('BAD_ARGS', '--stage 需要一个阶段 id');
    let targetId = flags.stage && flags.stage !== true ? String(flags.stage) : state.current_stage;
    if (state.status === 'done' && !flags.stage) {
      emit(flags, `运行已完成（done）：${runDir}`, { ok: true, alreadyDone: true, runDir });
      return 0;
    }
    const targetIndex = ordered.indexOf(targetId);
    if (targetIndex < 0) throw new CliError('BAD_ARGS', `未知阶段：${targetId}`, `可选阶段：${ordered.join('、')}`);
    let historical;
    if (state.status === 'done') {
      historical = true;
    } else if (state.status === 'active') {
      historical = targetIndex < currentIndex;
      if (targetIndex > currentIndex) throw new CliError('BAD_ARGS', `不能提前 gate 尚未到达的阶段：${targetId}`, '按 next 顺序推进。');
    } else {
      throw new CliError('BAD_STATE', '当前状态不能推进');
    }
    const stage = stageById(plan.stagesConfig, targetId);
    const budgets = effectiveBudget(stage, plan.budgets);
    const result = await evaluateStageGate({ runDir, state, plan, stage });
    const attempt = (state.stage_attempts[stage.id] || 0) + 1;
    const at = nowIso();
    if (result.failures.length > 0) {
      const lines = shortFailures(result.failures);
      if (historical) {
        await appendRuntimeEvent(runDir, {
          type: 'gate_recheck', stage: stage.id, ok: false, failures: gateFailuresToArray(result.failures), stateHash: state.integrity.value,
        });
        emit(flags, [`阶段复验失败：${stage.id}`, ...lines], { ok: false, historical: true, stage: stage.id, failures: gateFailuresToArray(result.failures) });
        return 1;
      }
      state.stage_attempts[stage.id] = attempt;
      state.total_failed_gates = (state.total_failed_gates || 0) + 1;
      const blocked = attempt >= budgets.maxStageAttempts || state.total_failed_gates >= budgets.maxTotalStageAttempts;
      state.failure = {
        stage: stage.id,
        code: result.failures[0].code,
        reason: truncate(result.failures.map((f) => f.message).join(' | '), 4000),
        hint: truncate(result.failures[0].hint || '', 1000),
        at,
        gateLabel: result.gateLabel,
        failures: gateFailuresToArray(result.failures),
      };
      if (blocked) state.status = 'blocked';
      state.stage_history.push({ stage: stage.id, at, result: 'failed', attempt, code: state.failure.code });
      await commit(runDir, state, plan, {
        type: 'gate', stage: stage.id, ok: false, attempt, blocked, failureCodes: result.failures.map((f) => f.code),
        failures: gateFailuresToArray(result.failures), handoffChars: result.handoffChars, handoffSha256: result.handoffSha,
        gateLabel: result.gateLabel, commands: result.commands.map((c) => ({ id: c.commandId, exitCode: c.exitCode, passed: c.passed, durationMs: c.durationMs, evidencePath: c.evidencePath })),
      });
      emit(flags, [
        `阶段 gate 失败：${stage.id}（本阶段第 ${attempt}/${budgets.maxStageAttempts} 次失败）`,
        ...lines,
        blocked ? `已进入 blocked：运行 unblock --run ${runDir} --reason "<原因>" 后重试。` : `下一步：按上述原因与 evidence 修复，再运行 gate --run ${runDir}。`,
      ], { ok: false, stage: stage.id, attempt, blocked, failures: gateFailuresToArray(result.failures), commands: result.commands.map((c) => ({ id: c.commandId, exitCode: c.exitCode, passed: c.passed })) });
      return 1;
    }
    if (historical) {
      await appendRuntimeEvent(runDir, {
        type: 'gate_recheck', stage: stage.id, ok: true, stateHash: state.integrity.value,
        commands: result.commands.map((c) => ({ id: c.commandId, exitCode: c.exitCode })),
      });
      emit(flags, [`阶段复验通过：${stage.id}（历史阶段，不重复推进）`], { ok: true, historical: true, stage: stage.id, commands: result.commands.map((c) => ({ id: c.commandId, exitCode: c.exitCode, passed: c.passed })) });
      return 0;
    }
    const commandsSummary = result.commands.map((c) => ({ id: c.commandId, exitCode: c.exitCode, passed: c.passed, durationMs: c.durationMs, evidencePath: c.evidencePath }));
    state.gate_history.push({
      stage: stage.id,
      at,
      ok: true,
      commands: commandsSummary,
      handoff_sha256: result.handoffSha,
      handoff_chars: result.handoffChars,
      verification_sha256: result.verificationSha,
      gateLabel: result.gateLabel,
    });
    state.stage_history.push({ stage: stage.id, at, result: 'passed', attempt });
    state.failure = null;
    if (stage.special === 'architecture') state.verification_sha256 = result.verificationSha;
    const next = stage.next;
    if (next === 'done') {
      state.current_stage = 'done';
      state.status = 'done';
      state.completed_at = at;
    } else {
      state.current_stage = next;
    }
    await commit(runDir, state, plan, {
      type: 'gate', stage: stage.id, ok: true, attempt, nextStage: next, status: state.status,
      handoffChars: result.handoffChars, handoffSha256: result.handoffSha, gateLabel: result.gateLabel,
      commands: commandsSummary,
    });
    emit(flags, [
      `阶段 gate PASS：${stage.id} -> ${next}`,
      next === 'done' ? `运行完成（done）：life-os 产物在工作区 ${state.workspace}` : `下一步：node checks/lifeos.mjs next --run ${runDir}`,
    ], { ok: true, stage: stage.id, nextStage: next, status: state.status, commands: commandsSummary });
    return 0;
  });
}

async function cmdVerifierPacket(flags) {
  assertKnownFlags(flags, ['run', 'json', 'help']);
  const runDir = resolveRunDir(flags);
  let state = await loadState(runDir);
  if (state.status !== 'active') throw new CliError('BAD_STATE', `当前状态为 ${state.status}，不能生成验证包`);
  if (state.current_stage !== 'verify') throw new CliError('WRONG_STAGE', `只能在 verify 阶段生成验证包；当前是 ${state.current_stage}`, '先通过 quality gate。');
  return withLock(runDir, async () => {
    state = await loadState(runDir);
    const plan = await loadRunPlanChecked(runDir, state);
    const verificationPath = path.join(runDir, 'artifacts', 'verification.json');
    if (!exists(verificationPath)) throw new CliError('ARTIFACT_MISSING', '缺少 artifacts/verification.json');
    if (!state.verification_sha256) throw new CliError('GATE', 'architecture 阶段尚未冻结 verification.json', '重新通过 architecture gate 或新建运行。');
    if (sha256FileSync(verificationPath) !== state.verification_sha256) {
      throw new CliError('GATE', 'artifacts/verification.json 与 architecture 冻结哈希不一致', '不要修改验证命令；修复源码与测试而不是降低验收。');
    }
    const issued = await issueVerifierPacket({ runDir, builderRoot: PACKAGE_ROOT, plan, state });
    state.verifier = {
      nonce: issued.nonce,
      producer_context_id: state.producer_context_id,
      status: 'issued',
      issued_at: nowIso(),
      packet_sha256: issued.packetSha,
      packet_path: 'verifier/packet.json',
      packet_md_path: 'verifier/packet.md',
      required_checks: issued.requiredChecks,
      verifier_context_id: null,
      report_sha256: null,
      result: null,
    };
    await commit(runDir, state, plan, { type: 'verifier_packet', nonce: issued.nonce, packetSha: issued.packetSha, requiredChecks: issued.requiredChecks });
    emit(flags, [
      `独立验证包已生成：${path.join(runDir, 'verifier', 'packet.json')}`,
      `说明：${path.join(runDir, 'verifier', 'packet.md')}`,
      `nonce：${issued.nonce}`,
      '下一步：用全新 DSH 会话或独立 subagent，按 packet 与 modules/80-verify.md 复核并运行关键命令，写出 report.json；然后运行：',
      `node checks/lifeos.mjs verify --run ${runDir} --report <report.json>`,
    ], { ok: true, nonce: issued.nonce, packetPath: path.join(runDir, 'verifier', 'packet.json'), packetMdPath: path.join(runDir, 'verifier', 'packet.md'), requiredChecks: issued.requiredChecks });
    return 0;
  });
}

async function cmdVerify(flags) {
  assertKnownFlags(flags, ['run', 'report', 'json', 'help']);
  const runDir = resolveRunDir(flags);
  const reportArg = requireStringFlag(flags, 'report', '传入独立上下文产出的 --report <file>。');
  let reportPath;
  try {
    reportPath = path.resolve(process.cwd(), reportArg);
  } catch {
    throw new CliError('BAD_ARGS', `报告路径非法：${reportArg}`);
  }
  let state = await loadState(runDir);
  if (state.status !== 'active') throw new CliError('BAD_STATE', `当前状态为 ${state.status}，不能提交 verifier 报告`);
  if (state.current_stage !== 'verify') throw new CliError('WRONG_STAGE', `只能在 verify 阶段提交报告；当前是 ${state.current_stage}`);
  if (!state.verifier || !state.verifier.nonce) throw new CliError('VERIFY_NOT_READY', '尚未生成 verification packet', `先运行 verifier-packet --run ${runDir}`);
  if (!exists(reportPath)) throw new CliError('READ_FAILED', `找不到 verifier 报告：${reportPath}`, '传入 verifier 产出的 JSON 报告路径。');
  let report;
  try {
    report = JSON.parse(await fsp.readFile(reportPath, 'utf8'));
  } catch (err) {
    throw new CliError('BAD_JSON', `verifier 报告不是合法 JSON：${err.message}`);
  }
  return withLock(runDir, async () => {
    state = await loadState(runDir);
    const plan = await loadRunPlanChecked(runDir, state);
    const errors = await validateReportObject({ report, state, runDir, builderRoot: PACKAGE_ROOT, plan });
    if (errors.length > 0) {
      await appendRuntimeEvent(runDir, {
        type: 'verify_report_rejected', stage: 'verify', reason: errors.map((e) => e.message).join(' | ').slice(0, 2000), stateHash: state.integrity.value,
      });
      throw new CliError('VERIFY_REJECTED', `独立验证报告被拒绝：${errors.map((e) => e.message).join('；')}`, '确认 nonce 正确、报告来自不同上下文、覆盖全部必需检查、无 P0/P1 finding，且字段完整。');
    }
    const storedPath = path.join(runDir, 'verifier', 'report.json');
    await writeJsonAtomic(storedPath, report);
    const reportSha = sha256FileSync(storedPath);
    const failed = report.result !== 'pass';
    state.verifier = {
      ...state.verifier,
      status: failed ? 'failed' : 'submitted',
      result: report.result,
      verifier_context_id: report.verifier_context_id,
      verified_at: report.verified_at,
      report_sha256: reportSha,
      submitted_at: nowIso(),
      checks_count: report.checks.length,
      findings_count: Array.isArray(report.findings) ? report.findings.length : 0,
    };
    await commit(runDir, state, plan, {
      type: 'verify_report', stage: 'verify', result: report.result, verifierContextId: report.verifier_context_id,
      reportSha256: reportSha, checksCount: report.checks.length,
    });
    if (failed) {
      process.stderr.write(`独立验证结果为 fail，报告已保存：${storedPath}\n`);
      process.stderr.write(`按 findings 修复后重新运行 verifier-packet，并让新的独立上下文再次验证。\n`);
      return 2;
    }
    emit(flags, [
      `独立验证报告已接受：${storedPath}`,
      `下一步：运行 gate --run ${runDir}（gate 会再次真实运行全量目标检查并进入 package）。`,
    ], { ok: true, reportPath: storedPath, result: report.result, verifierContextId: report.verifier_context_id });
    return 0;
  });
}

async function cmdStop(flags) {
  assertKnownFlags(flags, ['run', 'reason', 'json', 'help']);
  const reason = requireStringFlag(flags, 'reason', '传入 stop 的原因。');
  const runDir = resolveRunDir(flags);
  let state = await loadState(runDir);
  if (state.status === 'stopped') {
    emit(flags, `运行已经停止：${runDir}`, { ok: true, alreadyStopped: true, runDir });
    return 0;
  }
  if (state.status === 'done') throw new CliError('BAD_STATE', '已完成的运行不能 stop');
  return withLock(runDir, async () => {
    state = await loadState(runDir);
    const plan = await loadRunPlanChecked(runDir, state);
    state.status = 'stopped';
    state.stopped_at = nowIso();
    state.stop_reason = redactSecrets(reason);
    state.stage_history.push({ stage: state.current_stage, at: state.stopped_at, result: 'stopped', reason: state.stop_reason });
    await commit(runDir, state, plan, { type: 'stop', stage: state.current_stage, reason: state.stop_reason });
    emit(flags, `已停止：${runDir}；原因：${state.stop_reason}`, { ok: true, status: 'stopped', runDir, reason: state.stop_reason });
    return 0;
  });
}

async function cmdUnblock(flags) {
  assertKnownFlags(flags, ['run', 'reason', 'json', 'help']);
  const reason = requireStringFlag(flags, 'reason', '传入 unblock 的原因，记录人工解除依据。');
  const runDir = resolveRunDir(flags);
  let state = await loadState(runDir);
  if (state.status !== 'blocked') throw new CliError('BAD_STATE', `只有 blocked 可以 unblock；当前状态是 ${state.status}`);
  return withLock(runDir, async () => {
    state = await loadState(runDir);
    if (state.status !== 'blocked') throw new CliError('BAD_STATE', `只有 blocked 可以 unblock；当前状态是 ${state.status}`);
    const stage = state.current_stage;
    const plan = await loadRunPlanChecked(runDir, state);
    const oldAttempts = state.stage_attempts[stage] || 0;
    state.status = 'active';
    state.stage_attempts[stage] = 0;
    state.total_failed_gates = 0;
    state.failure = null;
    state.stage_history.push({ stage, at: nowIso(), result: 'unblocked', attempt: oldAttempts, reason: redactSecrets(reason) });
    await commit(runDir, state, plan, { type: 'unblock', stage, reason: redactSecrets(reason), previousAttempts: oldAttempts });
    emit(flags, [
      `已解除阻塞：${stage}`,
      `下一步：运行 next --run ${runDir} 获取当前阶段任务书（保留历史证据）。`,
    ], { ok: true, status: 'active', stage, previousAttempts: oldAttempts, reason: redactSecrets(reason) });
    return 0;
  });
}

async function cmdUnlock(flags) {
  assertKnownFlags(flags, ['run', 'force', 'json', 'help']);
  const runDir = resolveRunDir(flags);
  if (!exists(runDir)) throw new CliError('NO_RUN', `运行目录不存在：${runDir}`);
  const lockPath = path.join(runDir, '.lock');
  if (!exists(lockPath)) {
    emit(flags, '没有遗留锁。', { ok: true, hadLock: false });
    return 0;
  }
  if (flags.force !== true) throw new CliError('LOCK_EXISTS', '存在 .lock；只有确认没有其他命令运行时才能强制清理', `加 --force：node checks/lifeos.mjs unlock --run ${runDir} --force`);
  await fsp.rm(lockPath, { force: true });
  await appendRuntimeEvent(runDir, { type: 'unlock', forced: true });
  emit(flags, `已清理遗留锁：${lockPath}`, { ok: true, hadLock: true, forced: true });
  return 0;
}

function computeMetrics({ runDir, state, events, plan }) {
  const prompts = events.filter((e) => e.type === 'next').map((e) => ({
    stage: e.stage, at: e.at, promptChars: e.promptChars, estimatedTokens: e.estimatedTokens, includedFiles: e.includedFiles, promptPath: e.promptPath, promptSha256: e.promptSha256,
  }));
  const gateEvents = events.filter((e) => e.type === 'gate');
  const gateCommands = events.filter((e) => e.type === 'gate_command');
  const rechecks = events.filter((e) => e.type === 'gate_recheck');
  const gatesPassed = gateEvents.filter((e) => e.ok).length;
  const gatesFailed = gateEvents.filter((e) => !e.ok).length;
  const commandTotal = gateCommands.length;
  const commandFailed = gateCommands.filter((e) => !e.passed).length;
  const commandDurationMs = gateCommands.reduce((n, e) => n + (Number(e.durationMs) || 0), 0);
  const handoffs = state.gate_history.map((g) => ({ stage: g.stage, at: g.at, chars: g.handoff_chars, sha256: g.handoff_sha256, gateLabel: g.gateLabel }));
  const stageIds = plan.stagesConfig.stages.map((s) => s.id);
  const usageReported = [];
  const usageUnknown = [];
  for (const stageId of stageIds) {
    const file = path.join(runDir, 'handoffs', `${stageId}.json`);
    if (!exists(file)) continue;
    try {
      const h = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (h.usage && typeof h.usage === 'object' && ['input_tokens', 'output_tokens', 'total_tokens'].some((k) => typeof h.usage[k] === 'number')) {
        usageReported.push({ stage: stageId, input_tokens: h.usage.input_tokens ?? null, output_tokens: h.usage.output_tokens ?? null, total_tokens: h.usage.total_tokens ?? null, source: h.usage.source || 'handoff' });
      } else {
        usageUnknown.push(stageId);
      }
    } catch {
      usageUnknown.push(stageId);
    }
  }
  const promptCharsTotal = prompts.reduce((n, p) => n + (Number(p.promptChars) || 0), 0);
  const estimatedTokensTotal = prompts.reduce((n, p) => n + (Number(p.estimatedTokens) || 0), 0);
  const failureCodes = {};
  for (const e of gateEvents) {
    if (e.ok) continue;
    for (const code of e.failureCodes || []) failureCodes[code] = (failureCodes[code] || 0) + 1;
  }
  return {
    run_id: state.run_id,
    status: state.status,
    current_stage: state.current_stage,
    prompts,
    handoffs,
    gates: {
      passed: gatesPassed,
      failed: gatesFailed,
      rechecks_passed: rechecks.filter((e) => e.ok).length,
      rechecks_failed: rechecks.filter((e) => !e.ok).length,
      attempts_by_stage: state.stage_attempts,
      failure_codes: failureCodes,
    },
    commands: { total: commandTotal, failed: commandFailed, totalDurationMs: commandDurationMs },
    tokens: {
      note: 'estimatedTokensTotal 由 prompt 字符数估算，不是 provider 实际用量；实际用量仅来自执行者 handoff.usage，缺失时记入 usage_unknown_stages。',
      prompt_chars_total: promptCharsTotal,
      estimated_tokens_total: estimatedTokensTotal,
      estimated_chars_per_token: plan.budgets.estimatedCharsPerToken || 4,
      actual_usage_reported: usageReported,
      usage_unknown_stages: usageUnknown,
    },
    verifier: state.verifier ? { status: state.verifier.status, result: state.verifier.result || null, verifier_context_id: state.verifier.verifier_context_id || null, checks_count: state.verifier.checks_count || null } : null,
    failure: state.failure,
  };
}

async function cmdMetrics(flags) {
  assertKnownFlags(flags, ['run', 'json', 'help']);
  const runDir = resolveRunDir(flags);
  const state = await loadState(runDir);
  const plan = await loadRunPlanChecked(runDir, state);
  const events = await readRuntime(runDir);
  const metrics = computeMetrics({ runDir, state, events, plan });
  emit(flags, [
    `运行：${state.run_id}（${state.status}，阶段 ${state.current_stage}）`,
    `阶段门：通过 ${metrics.gates.passed}，失败 ${metrics.gates.failed}；复验通过 ${metrics.gates.rechecks_passed}，失败 ${metrics.gates.rechecks_failed}`,
    `命令：${metrics.commands.total} 次，失败 ${metrics.commands.failed} 次，总耗时 ${metrics.commands.totalDurationMs}ms`,
    `Prompt：${metrics.prompts.length} 次生成，共 ${metrics.tokens.prompt_chars_total} 字符；估算 ${metrics.tokens.estimated_tokens_total} tokens（不是实测）`,
    `Handoff：${metrics.handoffs.length} 个阶段记录`,
    `实际用量报告：${metrics.tokens.actual_usage_reported.length} 个阶段；未知用量阶段：${metrics.tokens.usage_unknown_stages.join('、') || '无'}`,
    `Verifier：${metrics.verifier ? metrics.verifier.status + ' / ' + (metrics.verifier.result || '未出结果') : '未开始'}`,
  ], metrics);
  return 0;
}

async function cmdUpgrade(flags) {
  assertKnownFlags(flags, ['run', 'json', 'help']);
  const runDir = resolveRunDir(flags);
  if (!exists(path.join(runDir, 'state.json'))) throw new CliError('NO_RUN', `找不到运行状态：${runDir}`, '先运行 init。');
  return withLock(runDir, async () => {
    const raw = await loadStateRaw(runDir);
    const sv = raw.schema_version;
    if (sv === STATE_SCHEMA_VERSION) {
      const state = await loadState(runDir);
      await verifyPlanSnapshot(runDir, state);
      const plan = await loadRunPlan(runDir);
      emit(flags, `状态已是当前 schema=${STATE_SCHEMA_VERSION}，无需迁移：${runDir}`, { ok: true, migrated: false, schema_version: STATE_SCHEMA_VERSION, state: stateSummary(state, plan.stagesConfig) });
      return 0;
    }
    if (sv > STATE_SCHEMA_VERSION) {
      throw new CliError('STATE_SCHEMA_NEWER', `运行使用 schema ${sv}，当前只支持 ${STATE_SCHEMA_VERSION}`, '升级 life-os-builder 后再打开；不要降级状态。');
    }
    if (sv !== 0) {
      throw new CliError('STATE_SCHEMA_UNKNOWN', `不支持的 schema 版本：${String(sv)}`, '保留原文件，使用匹配版本的编排器或新建运行。');
    }
    const plan = await loadRunPlan(runDir);
    const plan_hashes = await planFileHashes(path.join(runDir, 'plan'));
    const verificationPath = path.join(runDir, 'artifacts', 'verification.json');
    if (raw.plan_hashes && typeof raw.plan_hashes === 'object') {
      for (const [name, oldHash] of Object.entries(raw.plan_hashes)) {
        if (plan_hashes[name] !== oldHash) {
          throw new CliError('LEGACY_HASH_MISMATCH', `旧状态记录的 ${name} 哈希与当前快照不一致`, '不要手改状态降级后继续；保留文件并新建运行或使用匹配版本的编排器。');
        }
      }
    }
    if (raw.verification_sha256 && (!exists(verificationPath) || sha256FileSync(verificationPath) !== raw.verification_sha256)) {
      throw new CliError('LEGACY_HASH_MISMATCH', '旧状态记录的 verification.json 哈希与当前文件不一致', '不要手改状态降级后继续；保留文件并新建运行或使用匹配版本的编排器。');
    }
    const rawText = await fsp.readFile(path.join(runDir, 'state.json'), 'utf8');
    let backup = path.join(runDir, 'state.schema0.bak.json');
    if (exists(backup)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      backup = path.join(runDir, `state.schema0.bak.${stamp}.json`);
    }
    await writeTextAtomic(backup, rawText);
    const stageIds = plan.stagesConfig.stages.map((s) => s.id);
    const currentStage = raw.current_stage || raw.stage || stageIds[0];
    if (!['done', ...stageIds].includes(currentStage)) {
      throw new CliError('BAD_STATE', `旧状态中的阶段无效：${String(currentStage)}`, '保留原文件；检查旧运行。');
    }
    if (!['active', 'blocked', 'done', 'stopped'].includes(raw.status)) {
      throw new CliError('BAD_STATE', `旧状态中的 status 无效：${String(raw.status)}`, '保留原文件；检查旧运行。');
    }
    const migrated = {
      ...raw,
      schema_version: STATE_SCHEMA_VERSION,
      builder_version: VERSION,
      current_stage: currentStage,
      status: raw.status,
      workspace: raw.workspace || 'workspace',
      producer_context_id: raw.producer_context_id || process.env.DSH_SESSION_ID || `producer-${randomId(6)}`,
      stage_attempts: raw.stage_attempts && typeof raw.stage_attempts === 'object' ? raw.stage_attempts : {},
      total_failed_gates: Number.isInteger(raw.total_failed_gates) ? raw.total_failed_gates : 0,
      stage_history: Array.isArray(raw.stage_history) ? raw.stage_history : [],
      gate_history: Array.isArray(raw.gate_history) ? raw.gate_history : [],
      plan_hashes,
      verification_sha256: raw.verification_sha256 || (exists(verificationPath) ? sha256FileSync(verificationPath) : null),
      context: raw.context && typeof raw.context === 'object' ? raw.context : {},
      verifier: raw.verifier ?? null,
      failure: raw.failure ?? null,
      replan_history: Array.isArray(raw.replan_history) ? raw.replan_history : [],
      run_dir: runDir,
    };
    delete migrated.integrity;
    const saved = await saveState(runDir, migrated);
    await writeStateMarkdown(runDir, saved, plan.stagesConfig);
    await appendRuntimeEvent(runDir, { type: 'upgrade', fromSchema: 0, toSchema: STATE_SCHEMA_VERSION, backup, planHashes: plan_hashes, stateHash: saved.integrity.value });
    emit(flags, [
      `已迁移 state schema 0 -> ${STATE_SCHEMA_VERSION}：${runDir}`,
      `原文件备份：${backup}`,
      `当前阶段：${saved.current_stage}；状态：${saved.status}`,
    ], { ok: true, migrated: true, fromSchema: 0, toSchema: STATE_SCHEMA_VERSION, backup, runDir, state: stateSummary(saved, plan.stagesConfig) });
    return 0;
  });
}

async function cmdReplan(flags) {
  assertKnownFlags(flags, ['run', 'file', 'reason', 'json', 'help']);
  const file = requireStringFlag(flags, 'file', '传入新的 stages.json：--file <file>。');
  const reason = requireStringFlag(flags, 'reason', '传入 replan 原因，记录变更依据。');
  const runDir = resolveRunDir(flags);
  const newStagesPath = path.resolve(process.cwd(), file);
  if (!exists(newStagesPath)) throw new CliError('READ_FAILED', `找不到阶段计划文件：${newStagesPath}`);
  let newStages;
  try {
    newStages = JSON.parse(await fsp.readFile(newStagesPath, 'utf8'));
  } catch (err) {
    throw new CliError('BAD_JSON', `新阶段计划不是合法 JSON：${err.message}`);
  }
  let state = await loadState(runDir);
  if (state.gate_history.length > 0 || (state.stage_history || []).some((x) => x.result === 'passed')) {
    throw new CliError('PLAN_FROZEN', '已有阶段 gate 通过，不能原地 replan', '新建运行；不要改已验证的阶段计划或验收。');
  }
  return withLock(runDir, async () => {
    state = await loadState(runDir);
    if (state.gate_history.length > 0 || (state.stage_history || []).some((x) => x.result === 'passed')) {
      throw new CliError('PLAN_FROZEN', '已有阶段 gate 通过，不能原地 replan', '新建运行；不要改已验证的阶段计划或验收。');
    }
    await verifyPlanSnapshot(runDir, state);
    const plan = await loadRunPlan(runDir);
    const errors = await validateStaticConfigs({ stagesConfig: newStages, budgets: plan.budgets, workPackages: plan.workPackages, contract: plan.contract, packageRoot: PACKAGE_ROOT });
    if (errors.length > 0) throw new CliError('INVALID_PLAN', `新阶段计划不合法：${errors.join('；')}`);
    const weakenErrors = validateReplanMonotonic(plan.stagesConfig, newStages);
    if (weakenErrors.length > 0) throw new CliError('PLAN_WEAKENED', `replan 不能削弱既有门禁/产物/命令：${weakenErrors.join('；')}`, '只允许增加或修改非门禁元数据；不要删除验收、阶段门、必需产物或必需命令。');
    if (!newStages.stages.some((s) => s.id === state.current_stage)) throw new CliError('INVALID_PLAN', `新计划不包含当前阶段 ${state.current_stage}`);
    const oldText = await fsp.readFile(path.join(runDir, 'plan', 'stages.json'), 'utf8');
    const backupDir = path.join(runDir, 'plan', 'backups');
    await fsp.mkdir(backupDir, { recursive: true });
    const backup = path.join(backupDir, `stages-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    await fsp.writeFile(backup, oldText, 'utf8');
    await fsp.writeFile(path.join(runDir, 'plan', 'stages.json'), JSON.stringify(newStages, null, 2) + '\n', 'utf8');
    const plan_hashes = await planFileHashes(path.join(runDir, 'plan'));
    const oldSha = sha256FileSync(backup);
    state.plan_hashes = plan_hashes;
    state.replan_history.push({ at: nowIso(), reason: redactSecrets(reason), old_sha256: oldSha, new_sha256: plan_hashes['stages.json'], backup });
    await commit(runDir, state, { ...plan, stagesConfig: newStages }, { type: 'replan', reason: redactSecrets(reason), oldSha256: oldSha, newSha256: plan_hashes['stages.json'], backup });
    emit(flags, [
      `阶段计划已更新（尚无 gate 通过）：${runDir}`,
      `备份：${backup}`,
      '下一步：重新运行 next --run <run> 获取新计划下的任务书。',
    ], { ok: true, runDir, backup, oldSha256: oldSha, newSha256: plan_hashes['stages.json'] });
    return 0;
  });
}

function commandExists(name) {
  const res = spawnSync(name, ['--version'], { encoding: 'utf8', windowsHide: true });
  if (!res.error) return true;
  // Node 24 on Windows cannot spawn .cmd shims directly (ENOENT/EINVAL); ask cmd.exe instead.
  if (process.platform === 'win32') {
    const viaCmd = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `${name}.cmd --version`], { encoding: 'utf8', windowsHide: true });
    return !viaCmd.error && viaCmd.status === 0;
  }
  return false;
}

async function cmdDoctor(flags) {
  assertKnownFlags(flags, ['run', 'json', 'help']);
  const checks = [];
  const add = (name, ok, detail, critical = true) => checks.push({ name, ok: Boolean(ok), detail, critical });
  const major = Number(process.versions.node.split('.')[0]);
  add('node_version', major >= 20, `Node ${process.versions.node}（要求 >=20）`);
  let versionInfo = null;
  try {
    versionInfo = await readPackageVersion(PACKAGE_ROOT);
  } catch (err) {
    add('package_version', false, err.message);
  }
  if (versionInfo) add('package_version', versionInfo.version === versionInfo.versionText, `package.json=${versionInfo.version}; VERSION=${versionInfo.versionText}`);
  let manifestResult;
  try {
    manifestResult = await verifyManifest(PACKAGE_ROOT);
    add('manifest_integrity', manifestResult.ok, manifestResult.ok ? `${manifestResult.files.length} 个文件哈希校验通过` : manifestResult.errors.slice(0, 5).join('；'), true);
  } catch (err) {
    add('manifest_integrity', false, err.message);
  }
  const toolchains = { node: true, git: commandExists('git'), npm: commandExists('npm') };
  add('toolchain_discovery', toolchains.git || toolchains.npm || toolchains.node, `node=${toolchains.node}, git=${toolchains.git}, npm=${toolchains.npm}（不自动安装；目标技术栈在 architecture 选定）`, false);
  const writableTarget = flags.run ? resolveRunDir(flags) : process.cwd();
  try {
    if (flags.run && !exists(writableTarget)) throw new Error('运行目录不存在');
    fs.accessSync(writableTarget, fs.constants.W_OK);
    add('write_access', true, `${writableTarget} 可写`, Boolean(flags.run));
  } catch (err) {
    add('write_access', false, `${writableTarget} 不可写或不存在：${err.message}`, Boolean(flags.run));
  }
  let runReport = null;
  if (flags.run) {
    const runDir = resolveRunDir(flags);
    try {
      const state = await loadState(runDir);
      runReport = stateSummary(state, null);
      add('run_state', true, `${state.status} / ${state.current_stage}`);
      try {
        await verifyPlanSnapshot(runDir, state);
        add('plan_hashes', true, '阶段计划、预算、工作包与目标契约快照哈希一致');
        try {
          const planForDoctor = await loadRunPlan(runDir);
          runReport = stateSummary(state, planForDoctor.stagesConfig);
        } catch { /* summary remains basic */ }
      } catch (err) {
        add('plan_hashes', false, err.message);
      }
      const runtime = await verifyRuntimeChain(runDir);
      add('runtime_chain', runtime.ok, runtime.ok ? 'runtime.jsonl 哈希链完整' : `runtime.jsonl 异常：${runtime.reason}`);
      add('lock_absent', !exists(path.join(runDir, '.lock')), exists(path.join(runDir, '.lock')) ? '存在 .lock；确认没有其他命令后 unlock --force' : '无遗留锁');
      add('workspace_exists', exists(path.resolve(runDir, state.workspace)) || exists(state.workspace), `工作区 ${state.workspace}`);
      if (exists(path.resolve(runDir, state.workspace))) {
        try {
          fs.accessSync(path.resolve(runDir, state.workspace), fs.constants.W_OK);
          add('workspace_writable', true, '工作区可写');
        } catch (err) {
          add('workspace_writable', false, `工作区不可写：${err.message}`);
        }
      }
    } catch (err) {
      add('run_state', false, err.message, true);
    }
  }
  const failedCritical = checks.filter((c) => c.critical && !c.ok);
  const ok = failedCritical.length === 0;
  emit(flags, [
    `doctor: ${ok ? 'PASS' : 'FAIL'}（critical 失败 ${failedCritical.length} 项）`,
    ...checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'}${c.critical ? '' : '(info)'} ${c.name}: ${c.detail}`),
  ], { ok, checks, node: process.versions.node, packageVersion: VERSION, packageRoot: PACKAGE_ROOT, toolchains, run: runReport });
  return ok ? 0 : 1;
}

function printHelp() {
  process.stdout.write(HELP + '\n');
  return 0;
}

async function main(argv) {
  const { positional, flags } = parseArgs(argv);
  if (flags.help || positional.length === 0) return printHelp();
  const cmd = positional[0];
  if (positional.length > 1) throw new CliError('BAD_ARGS', `多余的参数：${positional.slice(1).join(' ')}`, '每个命令只接收选项；查看 help。');
  if (!SUPPORTED_COMMANDS.includes(cmd)) throw new CliError('UNKNOWN_COMMAND', `未知命令：${cmd}`, `使用 node checks/lifeos.mjs help 查看支持的命令。`);
  switch (cmd) {
    case 'help': return printHelp();
    case 'doctor': return cmdDoctor(flags);
    case 'init': return cmdInit(flags);
    case 'status': return cmdStatus(flags);
    case 'next': return cmdNext(flags);
    case 'gate': return cmdGate(flags);
    case 'verifier-packet': return cmdVerifierPacket(flags);
    case 'verify': return cmdVerify(flags);
    case 'stop': return cmdStop(flags);
    case 'unblock': return cmdUnblock(flags);
    case 'unlock': return cmdUnlock(flags);
    case 'metrics': return cmdMetrics(flags);
    case 'upgrade': return cmdUpgrade(flags);
    case 'replan': return cmdReplan(flags);
    default: throw new CliError('UNKNOWN_COMMAND', `未知命令：${cmd}`);
  }
}

main(process.argv.slice(2))
  .then((code) => { process.exitCode = code; })
  .catch((err) => {
    if (err instanceof CliError) {
      process.stderr.write(`错误 [${err.code}]: ${redactSecrets(err.message)}\n`);
      if (err.hint) process.stderr.write(`建议: ${redactSecrets(err.hint)}\n`);
      process.exitCode = err.exitCode || 1;
    } else {
      process.stderr.write(`内部错误: ${redactSecrets(err?.message || String(err))}\n`);
      if (process.env.LIFE_OS_DEBUG) process.stderr.write(String(err?.stack || '') + '\n');
      process.exitCode = 1;
    }
  });
