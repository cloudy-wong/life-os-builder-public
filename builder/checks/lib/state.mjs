import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  CliError,
  readJson,
  writeJsonAtomic,
  atomicWriteFile,
  hashObject,
  nowIso,
  sha256FileSync,
  exists,
  readText,
  isInside,
} from './util.mjs';
import { STATE_SCHEMA_VERSION } from './constants.mjs';

export function runPaths(runDir) {
  return {
    runDir,
    state: path.join(runDir, 'state.json'),
    stateMd: path.join(runDir, 'state.md'),
    runtime: path.join(runDir, 'runtime.jsonl'),
    lock: path.join(runDir, '.lock'),
    planDir: path.join(runDir, 'plan'),
    prompts: path.join(runDir, 'prompts'),
    handoffs: path.join(runDir, 'handoffs'),
    artifacts: path.join(runDir, 'artifacts'),
    evidence: path.join(runDir, 'evidence'),
    verifier: path.join(runDir, 'verifier'),
    workspace: path.join(runDir, 'workspace'),
  };
}

export async function createRunDirs(runDir) {
  const p = runPaths(runDir);
  for (const dir of [runDir, p.planDir, p.prompts, p.handoffs, p.artifacts, p.evidence, p.verifier, p.workspace]) {
    await fsp.mkdir(dir, { recursive: true });
  }
}

export function computeStateIntegrity(state) {
  const copy = JSON.parse(JSON.stringify(state));
  delete copy.integrity;
  return hashObject(copy);
}

export function verifyStateIntegrity(state) {
  if (!state || typeof state !== 'object') return false;
  if (!state.integrity || state.integrity.algorithm !== 'sha256' || typeof state.integrity.value !== 'string') return false;
  return computeStateIntegrity(state) === state.integrity.value;
}

export async function saveState(runDir, state) {
  state.updated_at = nowIso();
  const value = computeStateIntegrity(state);
  state.integrity = { algorithm: 'sha256', value };
  await writeJsonAtomic(path.join(runDir, 'state.json'), state);
  return state;
}

export async function loadStateRaw(runDir) {
  const file = path.join(runDir, 'state.json');
  if (!exists(file)) {
    throw new CliError('NO_RUN', `找不到运行状态：${file}`, '先运行 init --run <运行目录>。');
  }
  const state = await readJson(file, 'state.json');
  if (!state || typeof state !== 'object') {
    throw new CliError('BAD_STATE', 'state.json 必须是对象', '恢复备份或新建运行；不要手改状态。');
  }
  return state;
}

export async function loadState(runDir) {
  const state = await loadStateRaw(runDir);
  const sv = state.schema_version;
  if (!Number.isInteger(sv)) {
    throw new CliError('STATE_SCHEMA_UNKNOWN', `state.schema_version 无效：${String(sv)}`, '运行 upgrade --run <运行目录> 或检查状态文件。');
  }
  if (sv > STATE_SCHEMA_VERSION) {
    throw new CliError(
      'STATE_SCHEMA_NEWER',
      `该运行使用 state schema ${sv}，当前编排器只支持到 ${STATE_SCHEMA_VERSION}`,
      '升级 life-os-builder 后再打开此运行；不要降级或手改状态。',
    );
  }
  if (sv < STATE_SCHEMA_VERSION) {
    throw new CliError(
      'STATE_SCHEMA_OLDER',
      `该运行使用旧 schema ${sv}，需要先迁移`,
      `运行：node checks/lifeos.mjs upgrade --run ${runDir}`,
    );
  }
  if (!verifyStateIntegrity(state)) {
    throw new CliError(
      'STATE_TAMPERED',
      'state.json 完整性校验失败：文件可能被手动修改或损坏',
      '不要手改 state.json；从备份恢复，或在确认后使用 unblock/upgrade 等受控命令。',
    );
  }
  if (!['active', 'blocked', 'done', 'stopped'].includes(state.status)) {
    throw new CliError('BAD_STATE', `state.status 非法：${String(state.status)}`, '从备份恢复或新建运行。');
  }
  return state;
}

export async function acquireLock(runDir) {
  const lockPath = path.join(runDir, '.lock');
  await fsp.mkdir(runDir, { recursive: true });
  let handle;
  try {
    handle = await fsp.open(lockPath, 'wx');
  } catch (err) {
    if (err.code === 'EEXIST') {
      let info = '';
      try {
        info = await readText(lockPath, '.lock');
      } catch {
        info = '';
      }
      throw new CliError(
        'RUN_LOCKED',
        `运行目录被锁住（.lock）。${info ? '锁内容：' + info.replace(/\s+/g, ' ').slice(0, 200) : ''}`,
        `若确认没有其他命令在运行，执行：node checks/lifeos.mjs unlock --run ${runDir} --force`,
      );
    }
    throw new CliError('LOCK_FAILED', `无法创建锁：${err.message}`, '检查运行目录写权限。');
  }
  await handle.writeFile(
    JSON.stringify({ pid: process.pid, startedAt: nowIso(), cwd: process.cwd() }) + '\n',
    'utf8',
  );
  await handle.close();
  return async () => {
    try {
      await fsp.rm(lockPath, { force: true });
    } catch {
      // best effort
    }
  };
}

export async function withLock(runDir, fn) {
  const release = await acquireLock(runDir);
  try {
    return await fn();
  } finally {
    await release();
  }
}

export async function readRuntime(runDir) {
  const file = path.join(runDir, 'runtime.jsonl');
  if (!exists(file)) return [];
  const text = await fsp.readFile(file, 'utf8');
  const events = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch (err) {
      throw new CliError('RUNTIME_TAMPERED', `runtime.jsonl 第 ${index + 1} 行不是合法 JSON：${err.message}`, '检查运行日志；不要手改日志。');
    }
  }
  return events;
}

export function verifyRuntimeRecords(records) {
  let prevHash = 'GENESIS';
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (!record || typeof record !== 'object') return { ok: false, index: i, reason: '记录不是对象' };
    if (record.prevHash !== prevHash) return { ok: false, index: i, reason: 'prevHash 不匹配' };
    const base = { ...record };
    delete base.prevHash;
    delete base.hash;
    if (hashObject(base) !== record.hash) return { ok: false, index: i, reason: '事件哈希不匹配' };
    prevHash = record.hash;
  }
  return { ok: true, lastHash: prevHash };
}

export async function verifyRuntimeChain(runDir) {
  try {
    const records = await readRuntime(runDir);
    return verifyRuntimeRecords(records);
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

export async function appendRuntimeEvent(runDir, event) {
  const file = path.join(runDir, 'runtime.jsonl');
  await fsp.mkdir(runDir, { recursive: true });
  let prevHash = 'GENESIS';
  if (exists(file)) {
    const text = await fsp.readFile(file, 'utf8');
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length > 0) {
      let last;
      try {
        last = JSON.parse(lines[lines.length - 1]);
      } catch (err) {
        throw new CliError('RUNTIME_TAMPERED', `runtime.jsonl 末行损坏：${err.message}`, '从备份恢复运行日志或新建运行。');
      }
      if (!last.hash) {
        throw new CliError('RUNTIME_TAMPERED', 'runtime.jsonl 末行缺少 hash', '从备份恢复运行日志或新建运行。');
      }
      prevHash = last.hash;
    }
  }
  const base = { ...event, at: event.at || nowIso() };
  const record = { ...base, prevHash, hash: hashObject(base) };
  await fsp.appendFile(file, JSON.stringify(record) + '\n', 'utf8');
  return record;
}

export async function persistState(runDir, state, event) {
  const saved = await saveState(runDir, state);
  const record = await appendRuntimeEvent(runDir, { ...event, stateHash: saved.integrity.value });
  return { state: saved, record };
}

export function shortHash(value) {
  return String(value || '').slice(0, 12);
}

export async function planFileHashes(planDir) {
  const names = ['stages.json', 'budgets.json', 'work-packages.json', 'life-os.contract.json', 'life-os.contract.md'];
  const out = {};
  for (const name of names) {
    const file = path.join(planDir, name);
    if (!exists(file)) {
      throw new CliError('PLAN_MISSING', `运行快照缺少 ${name}`, '新建运行或从备份恢复 plan/ 快照。');
    }
    out[name] = sha256FileSync(file);
  }
  return out;
}

export async function verifyPlanSnapshot(runDir, state) {
  const planDir = path.join(runDir, 'plan');
  if (!isInside(runDir, planDir)) {
    throw new CliError('BAD_PATH', 'plan 目录逃出运行目录');
  }
  const actual = await planFileHashes(planDir);
  for (const [name, hash] of Object.entries(state.plan_hashes || {})) {
    if (actual[name] !== hash) {
      throw new CliError(
        'PLAN_TAMPERED',
        `运行快照 ${name} 与 state.plan_hashes 不一致`,
        '不要手改 plan/ 快照；使用 replan（尚无 gate 通过时）或新建运行。',
      );
    }
  }
  for (const name of Object.keys(actual)) {
    if (!(name in (state.plan_hashes || {}))) {
      throw new CliError('PLAN_TAMPERED', `运行快照 ${name} 未记录哈希`, '从备份恢复或新建运行。');
    }
  }
  return actual;
}

export function stateSummary(state, plan) {
  const stages = plan?.stages || plan?.stagesConfig?.stages || [];
  const currentIndex = stages.findIndex((s) => s.id === state.current_stage);
  const current = currentIndex >= 0 ? stages[currentIndex] : null;
  let nextAction = '';
  if (state.status === 'active' && current) nextAction = `next --run ${state.run_dir || '<run>'}`;
  else if (state.status === 'blocked') nextAction = `unblock --run ${state.run_dir || '<run>'} --reason "<原因>"`;
  else if (state.status === 'done') nextAction = '本次运行已完成；查看 workspace 与 release 产物';
  else if (state.status === 'stopped') nextAction = '本次运行已终止；需要继续请新建运行';
  return {
    schema_version: state.schema_version,
    run_id: state.run_id,
    run_dir: state.run_dir,
    builder_version: state.builder_version,
    status: state.status,
    current_stage: state.current_stage,
    stage_title: current ? current.title : null,
    stage_attempts: state.stage_attempts,
    failure: state.failure,
    verification: state.verifier
      ? { status: state.verifier.status, result: state.verifier.result || null }
      : null,
    next_action: nextAction,
    updated_at: state.updated_at,
  };
}

export async function writeStateMarkdown(runDir, state, plan) {
  const lines = [
    '# state',
    '',
    `- run_id: ${state.run_id}`,
    `- builder_version: ${state.builder_version}`,
    `- schema_version: ${state.schema_version}`,
    `- status: ${state.status}`,
    `- current_stage: ${state.current_stage}`,
    `- workspace: ${state.workspace}`,
    `- created_at: ${state.created_at}`,
    `- updated_at: ${state.updated_at}`,
    '',
    '## 阶段尝试',
    '',
  ];
  const attempts = state.stage_attempts || {};
  if (Object.keys(attempts).length === 0) lines.push('- 无失败记录');
  for (const [stage, count] of Object.entries(attempts)) lines.push(`- ${stage}: ${count}`);
  lines.push('', '## 最近失败', '');
  if (state.failure) {
    lines.push(`- code: ${state.failure.code}`);
    lines.push(`- stage: ${state.failure.stage}`);
    lines.push(`- reason: ${state.failure.reason}`);
    lines.push(`- hint: ${state.failure.hint || ''}`);
    lines.push(`- at: ${state.failure.at}`);
  } else {
    lines.push('- 无');
  }
  lines.push('', '## 计划阶段', '');
  const markdownStages = plan?.stages || plan?.stagesConfig?.stages || [];
  for (const stage of markdownStages) {
    lines.push(`- ${stage.id === state.current_stage ? '**' : ''}${stage.id}${stage.id === state.current_stage ? '**' : ''}: ${stage.title}`);
  }
  lines.push('');
  await atomicWriteFile(path.join(runDir, 'state.md'), lines.join('\n'));
}
