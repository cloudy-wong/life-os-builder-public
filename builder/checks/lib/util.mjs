import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

export class CliError extends Error {
  constructor(code, message, hint = '', exitCode = 1) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.hint = hint;
    this.exitCode = exitCode;
  }
}

export class GateFailure extends Error {
  constructor(code, message, details = {}, hint = '') {
    super(message);
    this.name = 'GateFailure';
    this.code = code;
    this.details = details;
    this.hint = hint;
  }
}

export function nowIso() {
  return new Date().toISOString();
}

export function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

export function ensureDirSync(p) {
  fs.mkdirSync(p, { recursive: true });
}

export async function ensureDir(p) {
  try {
    await fsp.mkdir(p, { recursive: true });
  } catch (err) {
    throw new CliError('WRITE_FAILED', `无法创建目录 ${p}：${err.message}`, '检查父目录的写权限与磁盘空间，或换一个可写的运行目录。');
  }
}

export function readTextSync(p, label = p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch (err) {
    throw new CliError('READ_FAILED', `无法读取 ${label}：${err.message}`, '检查路径是否存在且有读取权限。');
  }
}

export async function readText(p, label = p) {
  try {
    return await fsp.readFile(p, 'utf8');
  } catch (err) {
    throw new CliError('READ_FAILED', `无法读取 ${label}：${err.message}`, '检查路径是否存在且有读取权限。');
  }
}

export function readJsonSync(p, label = p) {
  const text = readTextSync(p, label);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new CliError('BAD_JSON', `${label} 不是合法 JSON：${err.message}`, '修复该 JSON 或重新生成。');
  }
}

export async function readJson(p, label = p) {
  const text = await readText(p, label);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new CliError('BAD_JSON', `${label} 不是合法 JSON：${err.message}`, '修复该 JSON 或重新生成。');
  }
}

export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function sha256Text(value) {
  return sha256(Buffer.from(String(value), 'utf8'));
}

export function sha256FileSync(p) {
  return sha256(fs.readFileSync(p));
}

export function hashObject(value) {
  return sha256Text(canonical(value));
}

export function randomId(bytes = 8) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function estimateTokens(chars, charsPerToken = 4) {
  return Math.ceil(Number(chars) / Math.max(1, Number(charsPerToken) || 4));
}

export async function atomicWriteFile(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomId(4)}`;
  await fsp.writeFile(tmp, data);
  try {
    await fsp.rename(tmp, file);
  } catch (err) {
    // Windows may refuse rename over an existing file under some share modes.
    if (err.code === 'EEXIST' || err.code === 'EPERM') {
      try {
        await fsp.rm(file, { force: true });
        await fsp.rename(tmp, file);
      } catch (err2) {
        await fsp.rm(tmp, { force: true });
        throw new CliError('WRITE_FAILED', `无法原子写入 ${file}：${err2.message}`, '检查文件是否被占用以及目录写权限。');
      }
    } else {
      await fsp.rm(tmp, { force: true });
      throw new CliError('WRITE_FAILED', `无法原子写入 ${file}：${err.message}`, '检查目录写权限与磁盘空间。');
    }
  }
}

export async function writeJsonAtomic(file, value, indent = 2) {
  await atomicWriteFile(file, JSON.stringify(value, null, indent) + '\n');
}

export async function writeTextAtomic(file, value) {
  await atomicWriteFile(file, value);
}

export function toPosix(p) {
  return p.split(path.sep).join('/');
}

export function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function resolveUnder(root, rel, label = rel) {
  if (typeof rel !== 'string' || rel.length === 0) {
    throw new CliError('BAD_PATH', `${label} 必须是非空相对路径`);
  }
  if (path.isAbsolute(rel)) {
    throw new CliError('BAD_PATH', `${label} 必须是相对路径，收到 ${rel}`);
  }
  const abs = path.resolve(root, rel);
  if (!isInside(root, abs)) {
    throw new CliError('BAD_PATH', `${label} 逃出允许根目录：${rel}`, '使用相对根目录内部的路径。');
  }
  return abs;
}

export function countLines(text) {
  return text.length === 0 ? 0 : text.split(/\r?\n/).length;
}

export function truncate(text, maxChars, marker = '\n...[已截断]...\n') {
  const s = String(text ?? '');
  if (s.length <= maxChars) return s;
  const keep = Math.max(0, maxChars - marker.length);
  return s.slice(0, keep) + marker;
}

const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]'],
  [/(?<![A-Za-z0-9])(sk-[A-Za-z0-9_-]{16,})/g, '[REDACTED_KEY]'],
  [/(?<![A-Za-z0-9])(gh[pousr]_[A-Za-z0-9]{20,})/g, '[REDACTED_TOKEN]'],
  [/(?<![A-Za-z0-9])(AKIA[0-9A-Z]{16})/g, '[REDACTED_AWS_KEY]'],
  [/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/gi, '$1[REDACTED]'],
  [/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd)\s*[:=]\s*["']?)([^\s"',}{]{6,})/gi, '$1[REDACTED]'],
];

export function redactSecrets(text) {
  let s = String(text ?? '');
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    s = s.replace(pattern, replacement);
  }
  return s;
}

export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      let key;
      let value;
      if (eq > 0) {
        key = arg.slice(2, eq);
        value = arg.slice(eq + 1);
      } else {
        key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          value = next;
          i += 1;
        } else {
          value = true;
        }
      }
      if (!key) throw new CliError('BAD_ARGS', '存在空的选项名');
      flags[key] = value;
    } else if (arg.startsWith('-') && arg !== '-') {
      throw new CliError('BAD_ARGS', `未知短选项：${arg}`, '使用 --key value 或 --key=value。');
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

export function requireStringFlag(flags, key, hint = '') {
  const v = flags[key];
  if (typeof v !== 'string' || v.length === 0) {
    throw new CliError('BAD_ARGS', `缺少必需选项 --${key}`, hint || `传入 --${key} <值>。`);
  }
  return v;
}

export function optionalStringFlag(flags, key) {
  const v = flags[key];
  if (v === undefined || v === true) return '';
  return String(v);
}

export function assertKnownFlags(flags, allowed) {
  for (const key of Object.keys(flags)) {
    if (!allowed.includes(key)) {
      throw new CliError('BAD_ARGS', `未知选项：--${key}`, `允许的选项：${allowed.map((x) => '--' + x).join('、') || '无'}。`);
    }
  }
}

function commandBase(value) {
  return path.basename(String(value).trim()).toLowerCase().replace(/\.exe$/, '');
}

const WRAPPER_OPTION_VALUES = {
  env: ['-u', '--unset', '-C', '--chdir', '-S', '--split-string'],
  exec: ['-a'],
  timeout: ['-s', '--signal', '-k', '--kill-after'],
  nice: ['-n', '--adjustment'],
  stdbuf: ['-i', '--input', '-o', '--output', '-e', '--error'],
  ionice: ['-c', '--class', '-n', '--classdata', '-p', '--pid', '-P', '--pgid', '-u', '--uid'],
  chrt: ['-p', '--pid', '-T', '--sched-runtime', '-P', '--sched-period', '-D', '--sched-deadline'],
  taskset: ['-c', '--cpu-list', '-p', '--pid'],
  time: ['-f', '--format', '-o', '--output'],
  strace: ['-e', '--expr', '-o', '--output', '-s', '--string-limit', '-p', '--attach', '-u', '--user', '-E', '--env', '-b', '--buffer-size', '-I', '--interruptible', '-S', '--summary-sort-by', '-X', '--const-print-style'],
  ltrace: ['-e', '--expr', '-o', '--output', '-s', '--string-limit', '-p', '--attach', '-u', '--user'],
};

function optionTakesValue(wrapper, token) {
  const opts = WRAPPER_OPTION_VALUES[wrapper] || [];
  if (token.startsWith('--')) {
    const eq = token.indexOf('=');
    const name = eq >= 0 ? token.slice(0, eq) : token;
    return opts.includes(name) && eq < 0;
  }
  return token.length === 2 && opts.includes(token);
}

function looksLikeTrivialScript(script) {
  let s = String(script ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1);
  s = s.replace(/^exec\s+/i, '').trim();
  if (!s) return true;
  const segments = s.split(/&&|\|\||;|\n/).map((x) => x.trim()).filter(Boolean);
  if (segments.length === 0) return true;
  const simpleTrivial = (segment) => {
    const tokens = segment.split(/\s+/).filter(Boolean).map((t) => t.replace(/^["']|["']$/g, ''));
    if (tokens.length === 0) return true;
    const base = commandBase(tokens[0]);
    if (['true', ':', 'false', 'echo'].includes(base)) return true;
    if (base === 'exit') return true;
    return looksLikeTrivialCommand(tokens);
  };
  return segments.every(simpleTrivial);
}

export function looksLikeTrivialCommand(argv) {
  if (!Array.isArray(argv) || argv.length === 0) return true;
  let parts = argv.map((x) => String(x).trim());
  // Peel common wrappers so `env true`, `timeout 5 true`, `nice -n 10 true`, etc. are still detected.
  const wrappers = new Set(['env', 'exec', 'nohup', 'timeout', 'nice', 'stdbuf', 'setsid', 'command', 'builtin', 'ionice', 'chrt', 'taskset', 'time', 'strace', 'ltrace']);
  const numericish = /^[+-]?\d+(?:\.\d+)?[smhd]?$/i;
  for (let guard = 0; guard < 12; guard += 1) {
    if (parts.length === 0) return true;
    const base = commandBase(parts[0]);
    if (wrappers.has(base) && parts.length > 1) {
      parts = parts.slice(1);
      while (parts.length > 0) {
        const token = parts[0];
        if (token === '--') { parts = parts.slice(1); break; }
        if (token.startsWith('-')) {
          parts = parts.slice(1);
          if (optionTakesValue(base, token) && parts.length > 0) parts = parts.slice(1);
          continue;
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token) || numericish.test(token)) {
          parts = parts.slice(1);
          continue;
        }
        break;
      }
      continue;
    }
    break;
  }
  if (parts.length === 0) return true;
  const base = commandBase(parts[0]);
  const args = parts.slice(1);
  const joined = parts.join(' ').toLowerCase();
  if (['true', ':', 'false', 'exit', 'echo'].includes(base)) return true;
  if (base === 'cmd') {
    const ci = args.findIndex((a) => /^\/c$/i.test(a) || /^\/k$/i.test(a));
    if (ci >= 0 && args[ci + 1]) return looksLikeTrivialScript(args.slice(ci + 1).join(' '));
    return false;
  }
  if (['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish'].includes(base)) {
    const ci = args.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a));
    if (ci >= 0 && args[ci + 1]) return looksLikeTrivialScript(args[ci + 1]);
    return false;
  }
  if (base === 'node' || base === 'nodejs') {
    // Inline code in a verification command is not auditable as a real test.
    if (args.some((a) => a === '-e' || a === '--eval' || a.startsWith('--eval=') || a === '-p' || a === '--print' || a.startsWith('--print=') || a === '-pe')) return true;
    return false;
  }
  if (['python', 'python3', 'py', 'ruby', 'perl', 'php'].includes(base)) {
    if (args.some((a) => a === '-c' || a === '-e' || a === '-r' || a === '--eval' || a.startsWith('--eval='))) return true;
    return false;
  }
  if ((base === 'test' || base === '[') && /\s-[fd]\b/.test(joined) && !joined.includes('&&') && !joined.includes('||')) return true;
  return false;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function tempDir(parent = os.tmpdir(), prefix = 'life-os-test-') {
  return fs.mkdtempSync(path.join(parent, prefix));
}

export function safeJoin(base, parts) {
  return path.join(base, ...parts);
}

export function chmodWritable(p) {
  try {
    fs.chmodSync(p, 0o755);
  } catch {
    // best effort
  }
}

export function parseJsonClean(text, label) {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new CliError('BAD_JSON', `${label} 不是合法 JSON：${err.message}`);
  }
}

export function structureHeader(obj) {
  return Object.keys(obj || {}).join(', ');
}
