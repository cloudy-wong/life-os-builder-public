// 配置读写：JSON 配置文件 + 默认值合并；损坏配置回退默认并告警，不阻塞启动。
import path from 'node:path';
import { atomicWriteFile, readTextIfExists } from './fsutil.mjs';
import { validationError } from './errors.mjs';

export const DEFAULT_CONFIG = Object.freeze({
  theme: 'cyberpunk',
  unicode: true,
  color: true,
  extensions: { enabled: [], loadSample: false },
  alarms: { sound: false, snoozeMinutes: 5 },
  editor: 'internal',
  logging: { level: 'info', file: true },
  firstRun: true,
});

export function configFilePath(configDir) {
  return path.join(path.resolve(configDir), 'config.json');
}

export function mergeConfig(base, patch) {
  const out = {};
  // 以 base 的键为准：顶层是允许的配置项，嵌套对象只允许已声明的子键；同时复制嵌套对象避免共享引用。
  for (const key of Object.keys(base)) {
    const bv = base[key];
    out[key] = bv && typeof bv === 'object' && !Array.isArray(bv) ? { ...bv } : bv;
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return out;
  for (const key of Object.keys(base)) {
    if (!(key in patch)) continue;
    const v = patch[key];
    if (v && typeof v === 'object' && !Array.isArray(v) && base[key] && typeof base[key] === 'object' && !Array.isArray(base[key])) {
      out[key] = mergeConfig(base[key], v);
    } else if (v !== undefined) {
      out[key] = v;
    }
  }
  return out;
}

function defaultConfig() {
  return mergeConfig(DEFAULT_CONFIG, null);
}

export function validateConfig(cfg) {
  const problems = [];
  if (!['cyberpunk', 'book', 'fashion', 'high-contrast', 'default'].includes(cfg.theme)) problems.push('theme 必须是 cyberpunk、book、fashion、high-contrast 或 default');
  if (typeof cfg.unicode !== 'boolean') problems.push('unicode 必须是布尔值');
  if (typeof cfg.color !== 'boolean') problems.push('color 必须是布尔值');
  if (!cfg.extensions || !Array.isArray(cfg.extensions.enabled)) problems.push('extensions.enabled 必须是数组');
  if (!cfg.logging || !['debug', 'info', 'warn', 'error', 'silent'].includes(cfg.logging.level)) problems.push('logging.level 非法');
  if (problems.length) throw validationError(`配置非法：${problems.join('；')}`, { problems });
  return cfg;
}

/** 读取配置；文件缺失返回默认；JSON 损坏时回退默认并通过 warnings 报告。 */
export function loadConfig(configDir, { warnings } = {}) {
  const file = configFilePath(configDir);
  let raw;
  try {
    raw = readTextIfExists(file);
  } catch {
    raw = null;
  }
  if (raw === null) return defaultConfig();
  try {
    const parsed = JSON.parse(raw);
    const cfg = mergeConfig(DEFAULT_CONFIG, parsed);
    validateConfig(cfg);
    return cfg;
  } catch (err) {
    if (warnings) warnings.push(`配置文件损坏，已使用默认配置：${file}（${err.message}）`);
    return defaultConfig();
  }
}

export function saveConfig(configDir, cfg) {
  validateConfig(cfg);
  atomicWriteFile(configFilePath(configDir), `${JSON.stringify(cfg, null, 2)}\n`);
  return cfg;
}

export function setConfigValue(cfg, dottedKey, rawValue) {
  const parts = String(dottedKey).split('.');
  let value = rawValue;
  if (rawValue === 'true') value = true;
  else if (rawValue === 'false') value = false;
  else if (/^\d+$/.test(String(rawValue))) value = Number(rawValue);
  const next = structuredClone(cfg);
  let cursor = next;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const p = parts[i];
    if (typeof cursor[p] !== 'object' || cursor[p] === null) cursor[p] = {};
    cursor = cursor[p];
  }
  cursor[parts[parts.length - 1]] = value;
  validateConfig(next);
  return next;
}
