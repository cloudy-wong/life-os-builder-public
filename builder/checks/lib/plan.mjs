import path from 'node:path';
import fs from 'node:fs';
import { readJson, exists, isInside, looksLikeTrivialCommand, toPosix } from './util.mjs';
import {
  CONFIG_SCHEMA_VERSION,
  REQUIRED_STAGE_IDS,
  REQUIRED_PACKAGE_IDS,
  PLATFORM_IDS,
} from './constants.mjs';

const SPECIAL_VALUES = [null, 'architecture', 'platforms', 'quality', 'verify', 'release'];

export async function loadConfigSet(packageRoot) {
  const [stagesConfig, budgets, workPackages, contract] = await Promise.all([
    readJson(path.join(packageRoot, 'config', 'stages.json'), 'config/stages.json'),
    readJson(path.join(packageRoot, 'config', 'budgets.json'), 'config/budgets.json'),
    readJson(path.join(packageRoot, 'config', 'work-packages.json'), 'config/work-packages.json'),
    readJson(path.join(packageRoot, 'seed', 'life-os.contract.json'), 'seed/life-os.contract.json'),
  ]);
  return { stagesConfig, budgets, workPackages, contract };
}

function nonEmptyStringArray(value) {
  return Array.isArray(value) && value.length > 0 && value.every((x) => typeof x === 'string' && x.trim().length > 0);
}

function stringArray(value) {
  return Array.isArray(value) && value.every((x) => typeof x === 'string' && x.trim().length > 0);
}

export function validateBudgets(budgets) {
  const errors = [];
  if (!budgets || typeof budgets !== 'object') return ['budgets.json 必须是对象'];
  if (budgets.schema_version !== CONFIG_SCHEMA_VERSION) errors.push(`budgets.schema_version 应为 ${CONFIG_SCHEMA_VERSION}`);
  for (const key of ['maxPromptChars', 'maxHandoffChars', 'maxCommandOutputSummaryChars', 'maxStageAttempts', 'maxTotalStageAttempts', 'defaultCommandTimeoutSec', 'maxEvidenceLogBytes']) {
    if (!Number.isInteger(budgets[key]) || budgets[key] <= 0) errors.push(`budgets.${key} 必须是正整数`);
  }
  if (Number.isInteger(budgets.maxPromptChars) && budgets.maxPromptChars < 5000) errors.push('budgets.maxPromptChars 过小（至少 5000）');
  if (Number.isInteger(budgets.maxHandoffChars) && budgets.maxHandoffChars < 2000) errors.push('budgets.maxHandoffChars 过小（至少 2000）');
  if (budgets.estimatedCharsPerToken && (!Number.isFinite(budgets.estimatedCharsPerToken) || budgets.estimatedCharsPerToken <= 0)) {
    errors.push('budgets.estimatedCharsPerToken 必须为正数');
  }
  return errors;
}

export function effectiveBudget(stage, budgets) {
  const perStage = (budgets.stages && budgets.stages[stage.id]) || {};
  return { ...budgets, ...perStage };
}

export async function validateStaticConfigs({ stagesConfig, budgets, workPackages, contract, packageRoot }) {
  const errors = [];
  errors.push(...validateBudgets(budgets));
  if (!stagesConfig || stagesConfig.schema_version !== CONFIG_SCHEMA_VERSION) errors.push('stages.json schema_version 无效');
  if (!Array.isArray(stagesConfig?.stages) || stagesConfig.stages.length === 0) {
    return [...errors, 'stages.json 需要非空 stages 数组'];
  }
  if (!workPackages || workPackages.schema_version !== CONFIG_SCHEMA_VERSION) errors.push('work-packages.json schema_version 无效');
  if (!Array.isArray(workPackages?.packages) || workPackages.packages.length === 0) {
    return [...errors, 'work-packages.json 需要非空 packages 数组'];
  }
  if (!contract || contract.schema_version !== CONFIG_SCHEMA_VERSION) errors.push('life-os.contract.json schema_version 无效');
  const commandIds = Array.isArray(contract?.test_command_ids) ? contract.test_command_ids : [];
  if (!nonEmptyStringArray(commandIds)) errors.push('目标契约 test_command_ids 必须是非空字符串数组');
  if (!Array.isArray(contract?.features) || contract.features.length === 0) errors.push('目标契约 features 不能为空');
  if (!Array.isArray(contract?.platforms) || contract.platforms.length === 0) errors.push('目标契约 platforms 不能为空');

  // Stage chain and fields: first collect ids, then validate references.
  const stages = stagesConfig.stages;
  const byId = new Map();
  for (const stage of stages) {
    if (!stage || typeof stage !== 'object') {
      errors.push('stages 中存在非对象阶段');
      continue;
    }
    if (typeof stage.id !== 'string' || !stage.id) {
      errors.push('阶段缺少 id');
      continue;
    }
    if (byId.has(stage.id)) errors.push(`阶段 id 重复：${stage.id}`);
    else byId.set(stage.id, stage);
  }
  for (const stage of stages) {
    if (!stage || !stage.id) continue;
    for (const key of ['title', 'module', 'goal']) {
      if (typeof stage[key] !== 'string' || !stage[key].trim()) errors.push(`阶段 ${stage.id} 缺少 ${key}`);
    }
    if (!stringArray(stage.requiredArtifacts || [])) errors.push(`阶段 ${stage.id} requiredArtifacts 必须是字符串数组`);
    if (!stringArray(stage.requiredCommands || [])) errors.push(`阶段 ${stage.id} requiredCommands 必须是字符串数组`);
    if (!stringArray(stage.requireVerificationIds || [])) errors.push(`阶段 ${stage.id} requireVerificationIds 必须是字符串数组`);
    if (!SPECIAL_VALUES.includes(stage.special ?? null)) errors.push(`阶段 ${stage.id} special 非法：${stage.special}`);
    if (typeof stage.next !== 'string' || (stage.next !== 'done' && !byId.has(stage.next))) errors.push(`阶段 ${stage.id} next 引用未知阶段：${stage.next}`);
    if (stage.module && packageRoot) {
      const modPath = path.resolve(packageRoot, stage.module);
      if (!isInside(packageRoot, modPath)) errors.push(`阶段 ${stage.id} 模块路径越出包根目录`);
      else if (!exists(modPath)) errors.push(`阶段 ${stage.id} 模块不存在：${stage.module}`);
    }
    for (const cmd of [...(stage.requiredCommands || []), ...(stage.requireVerificationIds || [])]) {
      if (!commandIds.includes(cmd)) errors.push(`阶段 ${stage.id} 引用了目标契约未声明的命令：${cmd}`);
    }
  }
  for (const id of REQUIRED_STAGE_IDS) {
    if (!byId.has(id)) errors.push(`缺少必需阶段：${id}`);
  }
  if (stages[0]?.id !== 'architecture') errors.push('阶段链必须从 architecture 开始');
  if (byId.has('architecture')) {
    const seen = new Set();
    let cur = stages[0];
    for (let guard = 0; cur && guard < stages.length + 2; guard += 1) {
      if (!cur || !cur.id) break;
      if (seen.has(cur.id)) {
        errors.push(`阶段 next 链存在环：${cur.id}`);
        break;
      }
      seen.add(cur.id);
      if (cur.next === 'done') break;
      const next = byId.get(cur.next);
      if (!next) break;
      cur = next;
    }
    for (const stage of stages) {
      if (stage && stage.id && !seen.has(stage.id)) errors.push(`阶段 ${stage.id} 不在从 architecture 出发的 next 链上`);
    }
  }
  const requiredCommandSet = new Set();
  for (const stage of stages) {
    for (const cmd of stage.requiredCommands || []) requiredCommandSet.add(cmd);
  }
  for (const cmd of commandIds) {
    if (!requiredCommandSet.has(cmd)) errors.push(`目标契约命令 ${cmd} 必须在某个阶段的 requiredCommands 中实际执行（仅 requireVerificationIds 声明不够）`);
  }
  if (!Array.isArray(contract?.features)) return errors;
  const featureIds = contract.features.map((f) => f?.id).filter(Boolean);
  const platformIds = contract.platforms.map((p) => p?.id).filter(Boolean);
  if (new Set(featureIds).size !== featureIds.length) errors.push('目标契约功能 id 重复');
  if (new Set(platformIds).size !== platformIds.length) errors.push('目标契约平台 id 重复');
  if (platformIds.length !== PLATFORM_IDS.length || PLATFORM_IDS.some((id) => !platformIds.includes(id))) {
    errors.push(`目标契约平台必须恰好包含：${PLATFORM_IDS.join('、')}`);
  }
  for (const f of contract.features) {
    if (!nonEmptyStringArray(f.acceptance || [])) errors.push(`功能 ${f?.id} 缺少 acceptance`);
    if (!nonEmptyStringArray(f.capabilities || [])) errors.push(`功能 ${f?.id} 缺少 capabilities`);
    if (!f.work_package) errors.push(`功能 ${f?.id} 缺少 work_package`);
    if (!stringArray(f.verification || [])) errors.push(`功能 ${f?.id} 缺少 verification`);
  }
  for (const p of contract.platforms) {
    if (!nonEmptyStringArray(p.acceptance || [])) errors.push(`平台 ${p?.id} 缺少 acceptance`);
    if (!commandIds.includes(p.verification_command)) errors.push(`平台 ${p?.id} verification_command 未在 test_command_ids 中声明的`);
  }

  // Work packages
  const packages = workPackages.packages;
  const pkgById = new Map();
  for (const pkg of packages) {
    if (!pkg || typeof pkg !== 'object') {
      errors.push('work-packages 中存在非对象包');
      continue;
    }
    if (typeof pkg.id !== 'string' || !pkg.id) {
      errors.push('工作包缺少 id');
      continue;
    }
    if (pkgById.has(pkg.id)) errors.push(`工作包 id 重复：${pkg.id}`);
    pkgById.set(pkg.id, pkg);
    for (const key of ['title', 'stage', 'acceptance']) {
      if (typeof pkg[key] !== 'string' || !pkg[key].trim()) errors.push(`工作包 ${pkg.id} 缺少 ${key}`);
    }
    if (!Array.isArray(pkg.covers)) errors.push(`工作包 ${pkg.id} covers 必须是数组`);
    if (!stringArray(pkg.dependencies || [])) errors.push(`工作包 ${pkg.id} dependencies 必须是字符串数组`);
    if (!nonEmptyStringArray(pkg.writeScopes || [])) errors.push(`工作包 ${pkg.id} writeScopes 不能为空`);
    if (!pkg.budget || typeof pkg.budget !== 'object') errors.push(`工作包 ${pkg.id} 缺少 budget`);
    if (pkg.stage && !byId.has(pkg.stage)) errors.push(`工作包 ${pkg.id} 的阶段不存在：${pkg.stage}`);
    if (pkg.parallelGroup != null && typeof pkg.parallelGroup !== 'string') errors.push(`工作包 ${pkg.id} parallelGroup 必须是字符串或 null`);
  }
  for (const id of REQUIRED_PACKAGE_IDS) {
    if (!pkgById.has(id)) errors.push(`缺少必需工作包：${id}`);
  }
  const knownCovers = new Set([...featureIds, ...platformIds]);
  for (const pkg of packages) {
    for (const cover of pkg.covers || []) {
      if (!knownCovers.has(cover)) errors.push(`工作包 ${pkg.id} covers 引用了未知功能/平台：${cover}`);
    }
    for (const dep of pkg.dependencies || []) {
      if (!pkgById.has(dep)) errors.push(`工作包 ${pkg.id} 依赖未知包：${dep}`);
    }
    if (pkg.parallelGroup) {
      for (const other of packages) {
        if (other.id <= pkg.id || other.parallelGroup !== pkg.parallelGroup) continue;
        for (const a of pkg.writeScopes || []) {
          for (const b of other.writeScopes || []) {
            if (pathsOverlap(a, b)) errors.push(`并行组 ${pkg.parallelGroup} 内写范围冲突：${pkg.id}(${a}) 与 ${other.id}(${b})`);
          }
        }
      }
    }
  }
  // acyclic dependencies
  const visiting = new Set();
  const visited = new Set();
  const dfs = (id) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) {
      errors.push(`工作包依赖存在环：${id}`);
      return;
    }
    visiting.add(id);
    const pkg = pkgById.get(id);
    for (const dep of pkg?.dependencies || []) {
      if (!pkgById.has(dep)) errors.push(`工作包 ${id} 依赖未知包：${dep}`);
      else dfs(dep);
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of pkgById.keys()) dfs(id);
  // coverage
  for (const fid of featureIds) {
    const feature = contract.features.find((f) => f.id === fid);
    const pkg = pkgById.get(feature.work_package);
    if (!pkg) errors.push(`功能 ${fid} 的 work_package 不存在：${feature.work_package}`);
    else if (!pkg.covers.includes(fid)) errors.push(`功能 ${fid} 的 work_package ${pkg.id} 未在 covers 中声明该功能`);
    if (!packages.some((p) => (p.covers || []).includes(fid))) errors.push(`功能 ${fid} 未被任何工作包覆盖`);
  }
  for (const pid of platformIds) {
    if (!packages.some((p) => (p.covers || []).includes(pid))) errors.push(`平台 ${pid} 未被任何工作包覆盖`);
  }
  return errors;
}

export function normalizeScope(scope) {
  return toPosix(String(scope || '').trim()).replace(/^\.\//, '').replace(/\/+$/, '');
}

export function pathsOverlap(a, b) {
  const x = normalizeScope(a).replace(/\/\*\*$/, '').replace(/\/\*$/, '');
  const y = normalizeScope(b).replace(/\/\*\*$/, '').replace(/\/\*$/, '');
  if (!x || !y) return false;
  if (x === y) return true;
  return x.startsWith(y + '/') || y.startsWith(x + '/');
}

export function validateReplanMonotonic(oldStagesConfig, newStagesConfig) {
  const errors = [];
  const oldStages = oldStagesConfig?.stages || [];
  const newStages = newStagesConfig?.stages || [];
  const newById = new Map(newStages.map((s) => [s.id, s]));
  for (const oldStage of oldStages) {
    const newStage = newById.get(oldStage.id);
    if (!newStage) {
      errors.push(`replan 不能删除阶段：${oldStage.id}`);
      continue;
    }
    if ((newStage.special ?? null) !== (oldStage.special ?? null)) {
      errors.push(`replan 不能修改/移除阶段 ${oldStage.id} 的特殊门：${String(oldStage.special)} -> ${String(newStage.special)}`);
    }
    if (newStage.module !== oldStage.module) {
      errors.push(`replan 不能修改阶段 ${oldStage.id} 的模块：${oldStage.module} -> ${String(newStage.module)}`);
    }
    for (const key of ['requiredArtifacts', 'requiredCommands', 'requireVerificationIds']) {
      const newSet = new Set(newStage[key] || []);
      for (const value of oldStage[key] || []) {
        if (!newSet.has(value)) errors.push(`replan 不能从阶段 ${oldStage.id} 的 ${key} 移除：${value}`);
      }
    }
  }
  for (const requiredId of REQUIRED_STAGE_IDS) {
    if (!newById.has(requiredId)) errors.push(`replan 不能缺少必需阶段：${requiredId}`);
  }
  return errors;
}

export function validateVerificationCommands(commandsObj, requiredIds, budgets) {
  const errors = [];
  if (!commandsObj || typeof commandsObj !== 'object' || Array.isArray(commandsObj)) {
    return ['verification.json.commands 必须是对象'];
  }
  const seen = new Set();
  for (const id of Object.keys(commandsObj)) {
    const cmd = commandsObj[id];
    if (requiredIds.includes(id)) seen.add(id);
    if (!cmd || typeof cmd !== 'object') {
      errors.push(`命令 ${id} 必须是对象`);
      continue;
    }
    if (!nonEmptyStringArray(cmd.argv) || cmd.argv.length === 0) errors.push(`命令 ${id} argv 必须是非空字符串数组`);
    else if (looksLikeTrivialCommand(cmd.argv)) errors.push(`命令 ${id} 看起来是恒真/存在性检查，不允许`);
    if (typeof cmd.cwd !== 'string' || cmd.cwd.trim() === '') errors.push(`命令 ${id} 缺少 cwd`);
    if (cmd.cwd && (path.isAbsolute(cmd.cwd) || cmd.cwd.split(/[\\/]/).includes('..'))) errors.push(`命令 ${id} cwd 必须是不含 .. 的相对路径`);
    const timeout = cmd.timeoutSec ?? budgets.defaultCommandTimeoutSec;
    if (!Number.isInteger(timeout) || timeout <= 0 || timeout > (budgets.maxStageTimeoutSec || 7200)) errors.push(`命令 ${id} timeoutSec 非法`);
    if ((cmd.expectExitCode ?? 0) !== 0) errors.push(`命令 ${id} expectExitCode 必须为 0（负向测试应由脚本内部断言并以 0 退出）`);
    if (typeof cmd.description !== 'string' || !cmd.description.trim()) errors.push(`命令 ${id} 缺少 description`);
    if (!nonEmptyStringArray(cmd.acceptance || [])) errors.push(`命令 ${id} 缺少 acceptance 引用`);
    const joined = (cmd.argv || []).map((x) => String(x)).join(' ').toLowerCase();
    if ((cmd.argv?.[0] === 'test' || cmd.argv?.[0] === '[') && /-[fd]\b/.test(joined) && !joined.includes('&&') && !joined.includes('||')) {
      errors.push(`命令 ${id} 不能只做文件存在检查`);
    }
  }
  for (const id of requiredIds) {
    if (!seen.has(id)) errors.push(`verification.json 缺少必需命令：${id}`);
  }
  return errors;
}

export function validateArchitecturePlan(plan, packagesConfig, commandIds) {
  const errors = [];
  if (!plan || plan.schema_version !== CONFIG_SCHEMA_VERSION) errors.push('plan.json schema_version 无效');
  if (!Array.isArray(plan?.packages) || plan.packages.length === 0) errors.push('plan.json.packages 必须非空');
  if (!Array.isArray(plan?.integrationOrder) || plan.integrationOrder.length === 0) errors.push('plan.json.integrationOrder 必须非空');
  if (errors.length) return errors;
  const configById = new Map(packagesConfig.map((p) => [p.id, p]));
  const planById = new Map();
  for (const item of plan.packages) {
    if (!item || typeof item !== 'object') {
      errors.push('plan.packages 存在非对象');
      continue;
    }
    if (!item.id || !configById.has(item.id)) {
      errors.push(`plan 引用了未知工作包：${String(item.id)}`);
      continue;
    }
    if (planById.has(item.id)) errors.push(`plan 工作包重复：${item.id}`);
    planById.set(item.id, item);
    if (!nonEmptyStringArray(item.paths || [])) errors.push(`plan 包 ${item.id} 缺少 paths`);
    for (const p of item.paths || []) {
      if (path.isAbsolute(p) || String(p).split(/[\\/]/).includes('..') || !String(p).trim()) errors.push(`plan 包 ${item.id} 的路径不安全：${String(p)}`);
    }
    if (!nonEmptyStringArray(item.verification || [])) errors.push(`plan 包 ${item.id} 缺少 verification`);
    for (const v of item.verification || []) {
      if (!commandIds.includes(v)) errors.push(`plan 包 ${item.id} 引用了未知验证命令：${v}`);
    }
    if (typeof item.owner !== 'string' || !item.owner.trim()) errors.push(`plan 包 ${item.id} 缺少单写者 owner`);
  }
  for (const id of configById.keys()) {
    if (!planById.has(id)) errors.push(`plan 缺少工作包：${id}`);
  }
  const order = plan.integrationOrder;
  if (!Array.isArray(order) || order.some((id) => !configById.has(id))) errors.push('integrationOrder 含未知包');
  if (new Set(order).size !== order.length) errors.push('integrationOrder 存在重复');
  for (const id of configById.keys()) if (!order.includes(id)) errors.push(`integrationOrder 缺少 ${id}`);
  const indexOf = new Map(order.map((id, i) => [id, i]));
  for (const pkg of packagesConfig) {
    for (const dep of pkg.dependencies || []) {
      if (indexOf.has(pkg.id) && indexOf.has(dep) && indexOf.get(dep) > indexOf.get(pkg.id)) {
        errors.push(`integrationOrder 中依赖 ${dep} 必须在 ${pkg.id} 之前`);
      }
    }
  }
  const byGroup = new Map();
  for (const [id, item] of planById) {
    const cfg = configById.get(id);
    if (!cfg.parallelGroup) continue;
    if (!byGroup.has(cfg.parallelGroup)) byGroup.set(cfg.parallelGroup, []);
    byGroup.get(cfg.parallelGroup).push(item);
  }
  for (const [group, items] of byGroup) {
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        for (const a of items[i].paths || []) {
          for (const b of items[j].paths || []) {
            if (pathsOverlap(a, b)) errors.push(`并行组 ${group} 的实际路径重叠：${items[i].id}(${a}) 与 ${items[j].id}(${b})`);
          }
        }
      }
    }
  }
  return errors;
}

export function validateArchitectureDecisions(decisions) {
  const errors = [];
  if (!decisions || typeof decisions !== 'object') return ['decisions.json 必须是对象'];
  if (!Array.isArray(decisions.candidates) || decisions.candidates.length < 2) errors.push('decisions.candidates 至少需要 2 个真实候选');
  for (const c of decisions.candidates || []) {
    if (!c || typeof c.id !== 'string' || typeof c.title !== 'string' || typeof c.summary !== 'string') {
      errors.push('decisions.candidates 每项需要 id/title/summary');
    }
  }
  if (!decisions.chosen || typeof decisions.chosen !== 'object' || typeof decisions.chosen.stack !== 'string' || !decisions.chosen.stack.trim()) {
    errors.push('decisions.chosen.stack 不能为空（需选定技术栈）');
  }
  if (typeof decisions.decision !== 'string' || !decisions.decision.trim()) errors.push('decisions.decision 不能为空');
  if (!decisions.platformStrategy || typeof decisions.platformStrategy !== 'object') errors.push('decisions.platformStrategy 缺失');
  if (!decisions.dataModel || typeof decisions.dataModel !== 'object') errors.push('decisions.dataModel 缺失');
  if (!decisions.testing || typeof decisions.testing !== 'object') errors.push('decisions.testing 缺失');
  if (!Array.isArray(decisions.risks) || decisions.risks.length === 0) errors.push('decisions.risks 至少需要一项');
  return errors;
}

export async function loadRunPlan(runDir) {
  const planDir = path.join(runDir, 'plan');
  const stagesConfig = await readJson(path.join(planDir, 'stages.json'), 'run/plan/stages.json');
  const budgets = await readJson(path.join(planDir, 'budgets.json'), 'run/plan/budgets.json');
  const workPackages = await readJson(path.join(planDir, 'work-packages.json'), 'run/plan/work-packages.json');
  const contract = await readJson(path.join(planDir, 'life-os.contract.json'), 'run/plan/life-os.contract.json');
  return { stagesConfig, budgets, workPackages, contract };
}

export function stageById(stagesConfig, id) {
  return stagesConfig.stages.find((s) => s.id === id) || null;
}

export function nextStageId(stagesConfig, id) {
  const stage = stageById(stagesConfig, id);
  if (!stage) return null;
  return stage.next;
}

export function allStageRequiredCommands(stagesConfig) {
  const set = new Set();
  for (const s of stagesConfig.stages) {
    for (const c of s.requiredCommands || []) set.add(c);
    for (const c of s.requireVerificationIds || []) set.add(c);
  }
  return [...set];
}
