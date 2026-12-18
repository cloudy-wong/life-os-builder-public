import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  CliError,
  exists,
  readJson,
  readText,
  writeJsonAtomic,
  writeTextAtomic,
  sha256FileSync,
  sha256Text,
  hashObject,
  randomId,
  nowIso,
  resolveUnder,
  truncate,
  isInside,
} from './util.mjs';
import { REQUIRED_VERIFIER_CHECKS, PLATFORM_IDS } from './constants.mjs';
import { stageById, validateVerificationCommands } from './plan.mjs';

function walkJson(dir, out = []) {
  if (!exists(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJson(full, out);
    else if (entry.isFile() && entry.name.endsWith('.json')) out.push(full);
  }
  return out;
}

export function collectEvidenceIndex(runDir) {
  const evidenceDir = path.join(runDir, 'evidence');
  const entries = [];
  for (const file of walkJson(evidenceDir)) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data && data.commandId) {
        entries.push({
          stage: data.stage,
          commandId: data.commandId,
          exitCode: data.exitCode,
          passed: data.passed,
          durationMs: data.durationMs,
          evidencePath: path.relative(runDir, file).split(path.sep).join('/'),
          logPath: data.logPath || null,
        });
      }
    } catch {
      // Non-evidence JSON is ignored; malformed evidence is caught by the gate.
    }
  }
  entries.sort((a, b) => String(a.stage).localeCompare(String(b.stage)) || String(a.commandId).localeCompare(String(b.commandId)));
  return entries;
}

export async function issueVerifierPacket({ runDir, builderRoot, plan, state }) {
  if (state.current_stage !== 'verify') {
    throw new CliError('WRONG_STAGE', `只能在 verify 阶段生成验证包；当前阶段是 ${state.current_stage}`, '先通过 quality gate。');
  }
  if (state.status !== 'active') {
    throw new CliError('BAD_STATE', `当前运行状态是 ${state.status}，无法生成验证包`, '先处理阻塞/终止状态。');
  }
  const stage = stageById(plan.stagesConfig, 'verify');
  if (!stage) throw new CliError('PLAN_MISSING', '阶段计划缺少 verify 阶段');
  const verifierDir = path.join(runDir, 'verifier');
  await fsp.mkdir(verifierDir, { recursive: true });

  const verificationPath = path.join(runDir, 'artifacts', 'verification.json');
  if (!exists(verificationPath)) throw new CliError('ARTIFACT_MISSING', '缺少 artifacts/verification.json', '先完成 architecture 阶段的验证计划。');
  const verification = await readJson(verificationPath, 'artifacts/verification.json');
  const commandErrors = validateVerificationCommands(verification.commands, stage.requiredCommands || [], plan.budgets);
  if (commandErrors.length > 0) {
    throw new CliError('BAD_VERIFICATION', `验证命令不可用于生成验证包：${commandErrors.join('；')}`, '修复 verification.json 或重新执行 architecture。');
  }

  // Preserve any previous failed report instead of silently deleting it.
  const reportPath = path.join(verifierDir, 'report.json');
  if (exists(reportPath)) {
    const archive = path.join(verifierDir, 'archive');
    await fsp.mkdir(archive, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await fsp.rename(reportPath, path.join(archive, `report-${stamp}.json`));
  }

  const qualityPath = path.join(runDir, 'artifacts', 'quality-report.json');
  let qualityReport = null;
  if (exists(qualityPath)) {
    try { qualityReport = JSON.parse(await fsp.readFile(qualityPath, 'utf8')); } catch { qualityReport = null; }
  }
  const contractPath = path.join(runDir, 'plan', 'life-os.contract.md');
  if (!exists(contractPath)) throw new CliError('ARTIFACT_MISSING', '缺少运行快照 plan/life-os.contract.md', '不要删除或修改运行快照。');
  const riskRegisterPath = path.join(builderRoot, 'docs', 'RISK_REGISTER.md');
  let knownRisks = [];
  if (exists(riskRegisterPath)) {
    try {
      const riskText = await readText(riskRegisterPath, 'docs/RISK_REGISTER.md');
      knownRisks = riskText.split(/\r?\n/).map((line) => {
        const m = line.match(/^\|\s*(R-\d+)\s*\|\s*([^|]+)\|/);
        return m ? { id: m[1].trim(), risk: m[2].trim() } : null;
      }).filter(Boolean);
    } catch { knownRisks = []; }
  }
  let qualityOpenIssues = [];
  try {
    const qHandoffPath = path.join(runDir, 'handoffs', 'quality.json');
    if (exists(qHandoffPath)) {
      const qh = JSON.parse(await fsp.readFile(qHandoffPath, 'utf8'));
      qualityOpenIssues = Array.isArray(qh.open_issues) ? qh.open_issues : [];
    }
  } catch { qualityOpenIssues = []; }
  const nonce = randomId(16);
  const requiredChecks = [...REQUIRED_VERIFIER_CHECKS];
  if (qualityReport?.coverage?.exception) requiredChecks.push('coverage-exception');

  const criticalArtifacts = [
    'artifacts/quality-report.json',
    'artifacts/platform-evidence.json',
    'artifacts/verification.json',
    'artifacts/plan.json',
    'artifacts/decisions.json',
  ];
  const criticalArtifactHashes = {};
  for (const rel of criticalArtifacts) {
    const abs = path.join(runDir, rel);
    if (exists(abs)) criticalArtifactHashes[rel] = sha256FileSync(abs);
  }
  const packet = {
    schema_version: 1,
    packet_type: 'life-os-verifier',
    critical_artifact_hashes: criticalArtifactHashes,
    run_id: state.run_id,
    created_at: nowIso(),
    nonce,
    producer_context_id: state.producer_context_id,
    builder_root: builderRoot,
    run_dir: runDir,
    workspace: state.workspace,
    target_contract_path: contractPath,
    target_contract_sha256: sha256FileSync(contractPath),
    known_risks: knownRisks,
    risk_register_path: riskRegisterPath,
    open_issues_from_quality: qualityOpenIssues,
    quality_exception: qualityReport?.coverage?.exception || null,
    verifier_module: path.join(builderRoot, 'modules', '80-verify.md'),
    report_path: reportPath,
    required_checks: requiredChecks,
    verify_commands: (stage.requiredCommands || []).map((id) => ({ id, ...verification.commands[id] })),
    test_commands: Object.fromEntries(
      Object.entries(verification.commands || {}).map(([id, cmd]) => [
        id,
        { argv: cmd.argv, cwd: cmd.cwd, description: cmd.description, acceptance: cmd.acceptance },
      ]),
    ),
    evidence_index: collectEvidenceIndex(runDir),
    quality_report_path: qualityPath,
    quality_report_sha256: exists(qualityPath) ? sha256FileSync(qualityPath) : null,
    handoff_path: path.join(runDir, 'handoffs', 'quality.json'),
    instructions:
      '你在一个独立上下文中工作。只依据本 packet、目标契约与产物核验，不要把生产者的口头总结当作证据。' +
      '运行 verify_commands（可独立重跑或复核证据），逐项给出 required_checks 的结果；产出 report.json 并交回调用者执行 verify --report。' +
      '如发现 P0/P1 问题，result 必须为 fail。',
    report_schema: {
      schema_version: 1,
      nonce: '<packet.nonce>',
      verifier_context_id: '<new independent context id>',
      result: 'pass|fail',
      verified_at: 'ISO-8601',
      checks: [{ id: '<required check id>', result: 'pass|fail', evidence: '<what you checked and saw>' }],
      findings: [{ severity: 'P0|P1|P2|info', title: '...', detail: '...' }],
      evidence_paths: ['<relative or absolute paths>'],
    },
  };
  const packetPath = path.join(verifierDir, 'packet.json');
  await writeJsonAtomic(packetPath, packet);
  const packetSha = sha256FileSync(packetPath);
  const md = [
    '# life-os-builder · 独立验证包',
    '',
    `- run_id: ${state.run_id}`,
    `- nonce: ${nonce}`,
    `- producer_context_id: ${state.producer_context_id}`,
    `- builder_root: ${builderRoot}`,
    `- run_dir: ${runDir}`,
    `- workspace: ${state.workspace}`,
    `- 目标契约: ${contractPath}`,
    `- 验证模块: ${path.join(builderRoot, 'modules', '80-verify.md')}`,
    `- 质量报告: ${qualityPath}`,
    '',
    '## 你必须做的事',
    '',
    '1. 以独立上下文阅读本包、modules/80-verify.md、目标契约与工作区产物。',
    '2. 独立运行或复核 verify_commands，不要只看生产者日志的结论。',
    '3. 对照目标契约与质量阈值检查功能、平台、测试、安全、无障碍、性能、文档与发布证据。',
    '4. 必须逐项覆盖 required_checks，并写出 report JSON；P0/P1 问题必须导致 result=fail。',
    '5. 将报告交给调用者运行 verify --report <report.json>。',
    '',
    '## Known risks',
    '',
    ...knownRisks.map((r) => `- ${r.id}: ${r.risk}`),
    ...qualityOpenIssues.map((x) => `- open issue: ${typeof x === 'string' ? x : JSON.stringify(x)}`),
    '',
    '## Required checks',
    '',
    ...requiredChecks.map((c) => `- ${c}`),
    '',
    '## Verify commands',
    '',
    ...(stage.requiredCommands || []).map((id) => `- ${id}: ${JSON.stringify(verification.commands[id].argv)} (cwd=${verification.commands[id].cwd})`),
    '',
    '## Evidence index',
    '',
    ...packet.evidence_index.map((e) => `- ${e.stage}/${e.commandId}: exitCode=${e.exitCode}, passed=${e.passed}, ${e.evidencePath}`),
    '',
    '完整细节见 packet.json。',
    '',
  ].join('\n');
  await writeTextAtomic(path.join(verifierDir, 'packet.md'), md);
  return {
    packet,
    packetPath,
    packetMdPath: path.join(verifierDir, 'packet.md'),
    packetSha,
    qualityReport,
    requiredChecks,
    nonce,
  };
}

export async function validateReportObject({ report, state, runDir, builderRoot, plan }) {
  const errors = [];
  const push = (code, message) => errors.push({ code, message });
  if (!report || typeof report !== 'object') return [{ code: 'VERIFY', message: 'verifier 报告必须是对象' }];
  if (report.schema_version !== 1) push('VERIFY', 'report.schema_version 必须为 1');
  if (typeof report.nonce !== 'string' || report.nonce !== state.verifier?.nonce) push('VERIFY', 'report.nonce 与当前验证包 nonce 不匹配');
  if (typeof report.verifier_context_id !== 'string' || !report.verifier_context_id.trim()) {
    push('VERIFY', 'report.verifier_context_id 不能为空');
  } else if (report.verifier_context_id === state.producer_context_id) {
    push('VERIFY', 'verifier_context_id 不能等于生产者上下文；独立验证必须在新的上下文中进行');
  }
  if (!['pass', 'fail'].includes(report.result)) push('VERIFY', 'report.result 必须是 pass 或 fail');
  if (typeof report.verified_at !== 'string' || Number.isNaN(Date.parse(report.verified_at))) push('VERIFY', 'report.verified_at 必须是 ISO 时间');
  if (!Array.isArray(report.checks) || report.checks.length === 0) {
    push('VERIFY', 'report.checks 不能为空');
  }
  const checkMap = new Map();
  for (const [i, check] of (Array.isArray(report.checks) ? report.checks : []).entries()) {
    if (!check || typeof check !== 'object') {
      push('VERIFY', `report.checks[${i}] 必须是对象`);
      continue;
    }
    if (typeof check.id !== 'string' || !check.id) push('VERIFY', `report.checks[${i}].id 不能为空`);
    if (!['pass', 'fail'].includes(check.result)) push('VERIFY', `report.checks[${i}].result 必须是 pass 或 fail`);
    if (typeof check.evidence !== 'string' || !check.evidence.trim()) push('VERIFY', `report.checks[${i}].evidence 不能为空`);
    if (check.id) {
      if (checkMap.has(check.id)) push('VERIFY', `report.checks 中 id 重复：${check.id}`);
      checkMap.set(check.id, check);
    }
  }
  const required = [...REQUIRED_VERIFIER_CHECKS];
  const qualityPath = path.join(runDir, 'artifacts', 'quality-report.json');
  let qualityException = false;
  if (exists(qualityPath)) {
    try {
      const quality = JSON.parse(fs.readFileSync(qualityPath, 'utf8'));
      qualityException = Boolean(quality?.coverage?.exception);
    } catch {
      qualityException = false;
    }
  }
  if (qualityException) required.push('coverage-exception');
  if (report.result === 'pass') {
    for (const [id, check] of checkMap) {
      if (check.result !== 'pass') push('VERIFY', `pass 报告的检查 ${id} 不是 pass`);
    }
    for (const id of required) {
      const check = checkMap.get(id);
      if (!check) push('VERIFY', `pass 报告缺少必需检查：${id}`);
      else if (check.result !== 'pass') push('VERIFY', `pass 报告的检查 ${id} 不是 pass`);
    }
    if (!Array.isArray(report.findings)) push('VERIFY', 'report.findings 必须是数组');
    else if (report.findings.some((f) => f && ['P0', 'P1'].includes(f.severity))) {
      push('VERIFY', '存在 P0/P1 finding 时不能给出 pass');
    }
    if (!Array.isArray(report.evidence_paths) || report.evidence_paths.length === 0) {
      push('VERIFY', 'pass 报告必须提供 evidence_paths');
    } else {
      for (const ev of report.evidence_paths) {
        if (typeof ev !== 'string' || !ev.trim()) {
          push('VERIFY', 'report.evidence_paths 含空路径');
          continue;
        }
        const candidates = path.isAbsolute(ev) ? [path.resolve(ev)] : [path.resolve(runDir, ev)];
        const ok = candidates.some((cand) => exists(cand) && isInside(runDir, cand));
        if (!ok) push('VERIFY', `report.evidence_paths 指向不存在或不允许的路径：${ev}`);
      }
    }
  } else {
    if (!Array.isArray(report.findings)) push('VERIFY', 'report.findings 必须是数组');
  }
  return errors;
}

export async function validateStoredVerifierReport(runDir, state, plan) {
  const errors = [];
  const push = (code, message) => errors.push({ code, message });
  const v = state.verifier;
  if (!v || v.status !== 'submitted') {
    push('VERIFY', '尚未提交独立验证报告；先运行 verifier-packet，再由独立上下文执行 verify --report');
    return errors;
  }
  if (v.result !== 'pass') {
    push('VERIFY', '独立验证报告结果为 fail');
    return errors;
  }
  const packetPath = path.join(runDir, 'verifier', 'packet.json');
  const reportPath = path.join(runDir, 'verifier', 'report.json');
  if (!exists(packetPath)) push('ARTIFACT', '缺少 verifier/packet.json');
  if (!exists(reportPath)) push('ARTIFACT', '缺少 verifier/report.json');
  if (errors.length) return errors;
  if (sha256FileSync(packetPath) !== v.packet_sha256) push('VERIFY', 'verifier/packet.json 与 state 中记录的哈希不一致');
  if (sha256FileSync(reportPath) !== v.report_sha256) push('VERIFY', 'verifier/report.json 与 state 中记录的哈希不一致');
  let packetObj;
  try {
    packetObj = JSON.parse(await fsp.readFile(packetPath, 'utf8'));
    for (const [rel, expected] of Object.entries(packetObj.critical_artifact_hashes || {})) {
      const abs = path.resolve(runDir, rel);
      if (!isInside(runDir, abs) || !exists(abs) || sha256FileSync(abs) !== expected) {
        push('VERIFY', `验证包生成后关键产物被修改或删除：${rel}`);
      }
    }
    if (packetObj.quality_report_sha256) {
      const q = path.join(runDir, 'artifacts', 'quality-report.json');
      if (!exists(q)) push('VERIFY', '质量报告在验证包生成后被删除');
      else if (sha256FileSync(q) !== packetObj.quality_report_sha256) push('VERIFY', '质量报告在验证包生成后被修改');
    }
  } catch (err) {
    push('VERIFY', `无法解析 verifier/packet.json：${err.message}`);
  }
  let report;
  try {
    report = JSON.parse(await fsp.readFile(reportPath, 'utf8'));
  } catch (err) {
    push('VERIFY', `无法解析 verifier/report.json：${err.message}`);
    return errors;
  }
  const reportErrors = await validateReportObject({ report, state, runDir, plan });
  for (const e of reportErrors) push(e.code, e.message);
  return errors;
}
