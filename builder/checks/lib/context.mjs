import fs from 'node:fs';
import path from 'node:path';
import { exists, estimateTokens, truncate, CliError, readJsonSync } from './util.mjs';
import { effectiveBudget } from './plan.mjs';

function fileInfo(absPath, rootKind, root, role) {
  let chars = 0;
  let present = false;
  try {
    const stat = fs.statSync(absPath);
    if (stat.isFile()) {
      present = true;
      chars = fs.readFileSync(absPath, 'utf8').length;
    }
  } catch {
    present = false;
  }
  return {
    path: absPath,
    root: rootKind,
    relative: path.relative(root, absPath).split(path.sep).join('/'),
    role,
    chars,
    present,
  };
}

function orderedStages(stages) {
  const byId = new Map(stages.map((s) => [s.id, s]));
  const out = [];
  let cur = stages[0];
  let guard = 0;
  while (cur && guard < stages.length + 2) {
    out.push(cur);
    if (cur.next === 'done') break;
    cur = byId.get(cur.next);
    guard += 1;
  }
  return out;
}

function pickHandoffSummary(handoff) {
  if (!handoff || typeof handoff !== 'object') return null;
  return {
    stage: handoff.stage,
    summary: handoff.summary,
    delivered: Array.isArray(handoff.delivered) ? handoff.delivered : [],
    decisions: Array.isArray(handoff.decisions) ? handoff.decisions : [],
    open_issues: Array.isArray(handoff.open_issues) ? handoff.open_issues : [],
    next_inputs: Array.isArray(handoff.next_inputs) ? handoff.next_inputs : [],
  };
}

export function buildStageContext({ runDir, builderRoot, state, plan, stage }) {
  const budgets = effectiveBudget(stage, plan.budgets);
  const ordered = orderedStages(plan.stagesConfig.stages);
  const index = ordered.findIndex((s) => s.id === stage.id);
  const previous = index > 0 ? ordered[index - 1] : null;
  const stageAttempts = state.stage_attempts?.[stage.id] || 0;

  const files = [];
  const add = (absPath, rootKind, root, role) => {
    const info = fileInfo(absPath, rootKind, root, role);
    if (info.present) files.push(info);
  };
  add(path.join(builderRoot, 'AGENTS.md'), 'builder', builderRoot, 'entry');
  add(path.join(builderRoot, 'INDEX.md'), 'builder', builderRoot, 'index');
  add(path.join(builderRoot, stage.module), 'builder', builderRoot, 'current-module');
  add(path.join(runDir, 'plan', 'life-os.contract.md'), 'run', runDir, 'target-contract');
  add(path.join(runDir, 'artifacts', 'verification.json'), 'run', runDir, 'verification-plan');
  add(path.join(runDir, 'artifacts', 'plan.json'), 'run', runDir, 'architecture-plan');
  add(path.join(runDir, 'artifacts', 'decisions.json'), 'run', runDir, 'architecture-decisions');
  if (previous) add(path.join(runDir, 'handoffs', `${previous.id}.json`), 'run', runDir, 'previous-handoff');
  if (['quality', 'verify', 'package'].includes(stage.id)) {
    add(path.join(runDir, 'artifacts', 'quality-report.json'), 'run', runDir, 'quality-report');
    add(path.join(runDir, 'artifacts', 'platform-evidence.json'), 'run', runDir, 'platform-evidence');
  }
  if (['verify', 'package'].includes(stage.id)) add(path.join(runDir, 'verifier', 'report.json'), 'run', runDir, 'verifier-report');
  if (stage.id === 'architecture') {
    add(path.join(runDir, 'plan', 'stages.json'), 'run', runDir, 'stage-plan');
    add(path.join(runDir, 'plan', 'work-packages.json'), 'run', runDir, 'work-packages');
    add(path.join(runDir, 'plan', 'budgets.json'), 'run', runDir, 'budgets');
    add(path.join(runDir, 'plan', 'life-os.contract.json'), 'run', runDir, 'target-contract-json');
    add(path.join(builderRoot, 'templates', 'verification.template.json'), 'builder', builderRoot, 'verification-template');
    add(path.join(builderRoot, 'templates', 'architecture-decisions.template.json'), 'builder', builderRoot, 'decisions-template');
    add(path.join(builderRoot, 'templates', 'plan.template.json'), 'builder', builderRoot, 'plan-template');
  }

  let previousSummary = null;
  let previousHandoffPath = null;
  if (previous) {
    const p = path.join(runDir, 'handoffs', `${previous.id}.json`);
    if (exists(p)) {
      previousHandoffPath = p;
      try {
        previousSummary = pickHandoffSummary(JSON.parse(fs.readFileSync(p, 'utf8')));
      } catch {
        previousSummary = null;
      }
    }
  }

  const modulePath = path.join(builderRoot, stage.module);
  const promptParts = [];
  promptParts.push(`# life-os-builder · 阶段任务书：${stage.id}（${stage.title}）`);
  promptParts.push('');
  promptParts.push(`- Builder root: ${builderRoot}`);
  promptParts.push(`- Run dir: ${runDir}`);
  promptParts.push(`- Workspace（life-os 代码在这里生成）: ${path.resolve(runDir, state.workspace)}`);
  promptParts.push(`- 当前状态: ${state.status}; 阶段: ${stage.id}; 本阶段已失败尝试: ${stageAttempts}/${budgets.maxStageAttempts}`);
  promptParts.push(`- 本阶段预算: prompt/context ≤ ${budgets.maxPromptChars} 字符；handoff ≤ ${budgets.maxHandoffChars} 字符；命令输出摘要 ≤ ${budgets.maxCommandOutputSummaryChars} 字符`);
  promptParts.push('');
  promptParts.push('## 加载纪律（必须遵守）');
  promptParts.push('- 只读下面列出的文件与产物；不要预读全部 modules、全部 docs、完整日志或所有历史证据。');
  promptParts.push('- 当前阶段模块是唯一流程依据；若需更多信息，按路径检索。不要重写目标契约、阶段计划或验证命令来降低要求。');
  promptParts.push('- 不伪造测试结果、证据、用户确认或 verifier 报告；失败就记录失败并修复。');
  promptParts.push('');
  promptParts.push('## 本阶段必须读的文件');
  files.forEach((f) => {
    promptParts.push(`- ${f.path}（${f.root}；${f.chars} 字符；role=${f.role}）`);
  });
  promptParts.push('');
  promptParts.push('## 本阶段目标');
  promptParts.push(stage.goal);
  promptParts.push('');
  promptParts.push('## 当前阶段模块');
  promptParts.push(`- 先读：${modulePath}`);
  promptParts.push('- 按该模块的步骤、产出、验证与 handoff 要求执行。');
  promptParts.push('');
  promptParts.push('## 产物与验证');
  promptParts.push('- 必须产物（相对 run 目录）：' + (stage.requiredArtifacts.length ? stage.requiredArtifacts.map((x) => '`' + x + '`').join('、') : '（无额外文件；仍必须写 handoff）'));
  promptParts.push('- 必须运行的验证命令 ID（由 artifacts/verification.json 定义）：' + (stage.requiredCommands.length ? stage.requiredCommands.map((x) => '`' + x + '`').join('、') : '（本阶段无）'));
  if (stage.special) promptParts.push(`- 特殊门：${stage.special}（由 gate 脚本执行，详见模块）`);
  promptParts.push('');
  promptParts.push('## 检索提示（按需读取，不要整段塞入）');
  promptParts.push(`- 证据目录：${path.join(runDir, 'evidence')}（按阶段/门批次/命令 ID 检索 JSON 与日志）`);
  promptParts.push(`- 产物目录：${path.join(runDir, 'artifacts')}`);
  promptParts.push(`- 历史 handoff：${path.join(runDir, 'handoffs')}`);
  promptParts.push('');
  promptParts.push('## Handoff（阶段结束时必须写入）');
  promptParts.push(`- 路径：${path.join(runDir, 'handoffs', `${stage.id}.json`)}`);
  promptParts.push('- 固定字段：stage、summary、delivered、changed_files、commands_run、decisions、open_issues、next_inputs、executor_context_id；可选 usage。');
  promptParts.push('- summary 简短；长日志、源码与证据只写路径或摘要。commands_run 写命令 ID/结果，详细日志留在 evidence/。');
  promptParts.push('- executor_context_id 填当前 DSH 上下文 ID（若宿主提供 DSH_SESSION_ID 则用其值；否则用你为本次执行分配的稳定短 ID）。');
  if (previousSummary) {
    promptParts.push('');
    promptParts.push('## 上一阶段 handoff 摘要（不是完整历史；完整文件见上方 previous-handoff 路径）');
    promptParts.push('```json');
    promptParts.push(JSON.stringify(previousSummary, null, 2));
    promptParts.push('```');
  }
  promptParts.push('');
  promptParts.push('## 完成后的动作');
  promptParts.push('1. 写入本阶段产物与 handoff（检查大小）。');
  promptParts.push(`2. 在 Builder root 下运行：\`node ${path.join(builderRoot, 'checks', 'lifeos.mjs')} gate --run ${runDir}\``);
  promptParts.push('3. gate 失败：读失败原因与证据，按 modules/95-repair.md 局部修复后重跑；不要绕过 gate。');
  promptParts.push('4. gate 通过后运行 `next --run` 获取下一阶段任务书。');
  if (stage.id === 'verify') {
    promptParts.push('');
    promptParts.push('## verify 阶段的独立上下文纪律');
    promptParts.push('本阶段还需要生成 verifier packet，并让全新 DSH 会话/独立 subagent 产出报告；不得由当前生产上下文续写 verifier 报告。详见 modules/80-verify.md。');
  }
  promptParts.push('');
  promptParts.push('## 交付边界');
  promptParts.push('- 本轮只运行 life-os-builder 的一个阶段；不要预先生成其他阶段成果或 prose 文档代替真实代码/测试。');
  promptParts.push('- 若环境缺少必需工具或某平台暂时无法验证，必须如实记录为 blocker/gap，不得伪造通过。');
  promptParts.push('');

  const build = (summary) => {
    const parts = promptParts.slice();
    if (summary) {
      // Replace the already-inserted previous summary block by rebuilding from the marker.
      const idx = parts.indexOf('## 上一阶段 handoff 摘要（不是完整历史；完整文件见上方 previous-handoff 路径）');
      if (idx >= 0) {
        const endIdx = parts.indexOf('## 完成后的动作');
        const replacement = [
          parts[idx],
          '```json',
          JSON.stringify(summary, null, 2),
          '```',
          '',
        ];
        parts.splice(idx, endIdx - idx, ...replacement);
      }
    }
    return parts.join('\n');
  };

  let prompt = build(previousSummary);
  if (prompt.length > budgets.maxPromptChars && previousSummary) {
    prompt = build({ ...previousSummary, decisions: [], open_issues: [], next_inputs: [] });
  }
  if (prompt.length > budgets.maxPromptChars && previousSummary) {
    prompt = build({ stage: previousSummary.stage, summary: truncate(previousSummary.summary, 1200), delivered: [], decisions: [], open_issues: [], next_inputs: [] });
  }
  if (prompt.length > budgets.maxPromptChars) {
    throw new CliError(
      'BUDGET_EXCEEDED',
      `生成的阶段任务书 ${prompt.length} 字符超过预算 ${budgets.maxPromptChars}`,
      '压缩上一阶段 handoff 或检查阶段配置；不要通过去掉验收来缩小。',
    );
  }
  const estimatedTokens = estimateTokens(prompt.length, budgets.estimatedCharsPerToken || 4);
  const metadata = {
    schema_version: 1,
    stage: stage.id,
    generated_at: new Date().toISOString(),
    prompt_chars: prompt.length,
    estimated_tokens: estimatedTokens,
    estimated_chars_per_token: budgets.estimatedCharsPerToken || 4,
    included_files: files.map((f) => ({
      path: f.path,
      relative: f.relative,
      root: f.root,
      role: f.role,
      chars: f.chars,
      inlined: false,
    })),
    previous_handoff_path: previousHandoffPath,
    previous_handoff_included_summary: Boolean(previousSummary),
    budgets: {
      maxPromptChars: budgets.maxPromptChars,
      maxHandoffChars: budgets.maxHandoffChars,
      maxStageAttempts: budgets.maxStageAttempts,
    },
  };
  return { prompt, metadata, files };
}
