// 结构化日志：JSON 行；按字段名脱敏（密码/令牌/密钥/Cookie 等），永不写入敏感值。
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from './fsutil.mjs';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };
const SECRET_KEY = /pass(word|phrase)?|token|secret|authorization|cookie|credential|api[-_]?key|private[-_]?key|session[-_]?id/i;
const SECRET_VALUE = /\b(Bearer\s+[A-Za-z0-9._~+/=-]{8,}|sk-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g;

export const REDACTED = '[REDACTED]';

export function redactValue(key, value) {
  if (key && SECRET_KEY.test(key)) return REDACTED;
  return value;
}

export function redactFields(fields, depth = 0) {
  if (fields === null || fields === undefined) return fields;
  if (typeof fields === 'string') return fields.replace(SECRET_VALUE, REDACTED);
  if (typeof fields !== 'object') return fields;
  if (depth > 6) return '[depth-limit]';
  if (Array.isArray(fields)) return fields.map((v) => redactFields(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    if (SECRET_KEY.test(k)) out[k] = REDACTED;
    else if (v && typeof v === 'object') out[k] = redactFields(v, depth + 1);
    else if (typeof v === 'string') out[k] = v.replace(SECRET_VALUE, REDACTED);
    else out[k] = v;
  }
  return out;
}

export class Logger {
  constructor({ level = 'info', file = null, sink = null, base = {} } = {}) {
    this.level = LEVELS[level] !== undefined ? level : 'info';
    this.file = file;
    this.sink = sink; // 可选：测试注入的额外输出函数
    this.base = base;
    this.entries = [];
    if (this.file) ensureDir(path.dirname(this.file));
  }

  enabled(level) {
    return LEVELS[level] >= LEVELS[this.level] && this.level !== 'silent';
  }

  log(level, event, fields = {}) {
    if (!this.enabled(level)) return null;
    const safe = redactFields(fields || {});
    const entry = { ts: new Date().toISOString(), level, event, ...this.base, ...(safe && typeof safe === 'object' ? safe : { value: safe }) };
    const line = JSON.stringify(entry);
    this.entries.push(entry);
    if (this.entries.length > 500) this.entries.shift();
    if (this.sink) {
      try {
        this.sink(level, line);
      } catch {
        /* ignore */
      }
    }
    if (this.file) {
      try {
        fs.appendFileSync(this.file, `${line}\n`, { encoding: 'utf8' });
      } catch {
        /* 日志文件写失败不影响业务 */
      }
    }
    return entry;
  }

  debug(event, fields) {
    return this.log('debug', event, fields);
  }
  info(event, fields) {
    return this.log('info', event, fields);
  }
  warn(event, fields) {
    return this.log('warn', event, fields);
  }
  error(event, fields) {
    return this.log('error', event, fields);
  }

  child(base) {
    const c = new Logger({ level: this.level, file: this.file, sink: this.sink, base: { ...this.base, ...base } });
    c.entries = this.entries;
    return c;
  }
}

/** 创建默认日志器：文件位于 stateDir/life-os.log（可用 config.logging 关闭）。 */
export function createLogger({ stateDir, level = 'info', file = true, sink = null, base = {} } = {}) {
  let logFile = null;
  if (file && stateDir) logFile = path.join(stateDir, 'life-os.log');
  return new Logger({ level, file: logFile, sink, base });
}

/** 脱敏文件路径展示（主目录替换为 ~）。 */
export function displayPath(p) {
  const home = process.env.HOME || process.env.USERPROFILE || '';
  if (home && p.startsWith(home)) return `~${p.slice(home.length)}`;
  return p;
}
