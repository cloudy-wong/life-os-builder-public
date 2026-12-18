// 代码阅读服务（只读）：语言识别、逐行语法着色、大纲、查找、跳行、项目扫描与统计。
// 不写入任何文件；对符号链接、二进制、超大文件、无权限路径采取跳过/明确报错策略。
import fs from 'node:fs';
import path from 'node:path';
import { validationError } from '../core/storage/errors.mjs';
import { decodeTextBuffer, resolveSafePath, listDirectory, formatBytes } from './files.mjs';

const LANG_DEFS = [
  { id: 'markdown', label: 'Markdown', exts: ['md', 'markdown', 'mdx'] },
  { id: 'javascript', label: 'JavaScript/TypeScript', exts: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx'] },
  { id: 'json', label: 'JSON', exts: ['json', 'jsonc'] },
  { id: 'python', label: 'Python', exts: ['py'] },
  { id: 'shell', label: 'Shell', exts: ['sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd'] },
  { id: 'yaml', label: 'YAML/TOML', exts: ['yaml', 'yml', 'toml'] },
  { id: 'css', label: 'CSS', exts: ['css', 'scss', 'less'] },
  { id: 'html', label: 'HTML/XML', exts: ['html', 'htm', 'xml', 'vue', 'svelte'] },
  { id: 'sql', label: 'SQL', exts: ['sql'] },
  { id: 'c', label: 'C/C++/Java', exts: ['c', 'h', 'cc', 'cpp', 'hpp', 'java', 'kt'] },
  { id: 'go', label: 'Go', exts: ['go'] },
  { id: 'rust', label: 'Rust', exts: ['rs'] },
  { id: 'ruby', label: 'Ruby/PHP/Lua', exts: ['rb', 'php', 'lua'] },
  { id: 'ini', label: '配置文件', exts: ['ini', 'conf', 'cfg', 'properties', 'env'] },
  { id: 'plain', label: '纯文本', exts: ['txt', 'log', 'csv', 'tsv', 'rst'] },
];

export function detectLanguage(fileName) {
  const base = path.basename(String(fileName || '')).toLowerCase();
  if (base === 'dockerfile') return { id: 'shell', label: 'Dockerfile' };
  if (base === 'makefile') return { id: 'shell', label: 'Makefile' };
  const ext = path.extname(base).startsWith('.') ? path.extname(base).slice(1) : '';
  const def = LANG_DEFS.find((d) => d.exts.includes(ext));
  if (def) return { id: def.id, label: def.label };
  return { id: 'plain', label: '纯文本' };
}

const KEYWORDS = {
  javascript: 'const let var function return if else for while do switch case break continue new class extends super this import export default from async await try catch finally throw typeof instanceof null undefined true false in of void delete yield static get set',
  python: 'def class return if elif else for while in import from as with try except finally raise pass break continue lambda True False None and or not is async await yield assert global nonlocal del',
  shell: 'if then else elif fi for do done while case esac function in return exit export local echo cd set unset source alias read shift',
  go: 'package import func return if else for range switch case default type struct interface map chan go defer var const nil true false select',
  rust: 'fn let mut pub use mod struct enum impl trait for in if else match return self Self as const static async await where loop while break continue true false Some None Ok Err',
  c: 'int char void return if else for while do switch case break continue struct union enum typedef static const unsigned signed long short float double sizeof goto extern class public private protected new delete namespace using template virtual override final nullptr true false this import package extends implements interface',
  sql: 'select from where insert into update delete create table drop alter index join left right inner outer on group order by having limit offset values set as and or not null distinct union all case when then else end primary key default',
  ruby: 'def end class module if elsif else unless while until for in do return yield begin rescue ensure raise require include extend attr_accessor true false nil self new',
  css: '',
  json: 'true false null',
  yaml: 'true false null yes no on off',
  html: '',
  markdown: '',
  ini: '',
  plain: '',
};
const KEYWORD_SETS = {};
for (const [k, v] of Object.entries(KEYWORDS)) KEYWORD_SETS[k] = new Set(v.split(/\s+/).filter(Boolean));

const ID_RE = /[A-Za-z_$][A-Za-z0-9_$]*/y;
const NUM_RE = /(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/y;

function push(tokens, text, style) { if (text) tokens.push({ text, style: style || null }); }

function highlightMarkdownLine(line, state) {
  const tokens = [];
  if (/^\s*(```|~~~)/.test(line)) { state.inFence = !state.inFence; push(tokens, line, 'codeString'); return tokens; }
  if (state.inFence) { push(tokens, line, 'codeString'); return tokens; }
  const heading = /^(#{1,6})(\s+)(.*)$/.exec(line);
  if (heading) {
    push(tokens, heading[1], 'codeKeyword'); push(tokens, heading[2], null); push(tokens, heading[3], 'codeTitle');
    return tokens;
  }
  const quote = /^(\s*>\s?)(.*)$/.exec(line);
  if (quote) { push(tokens, quote[1], 'codeKeyword'); push(tokens, quote[2], 'codeComment'); return tokens; }
  const list = /^(\s*)([-*+]|\d+\.)(\s+)(.*)$/.exec(line);
  let rest = line;
  if (list) { push(tokens, list[1] + list[2], 'codeKeyword'); push(tokens, list[3], null); rest = list[4]; } else rest = line;
  // 行内代码 `x` 与加粗 **x**
  const re = /(`[^`]*`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
  let last = 0; let m;
  while ((m = re.exec(rest))) {
    if (m.index > last) push(tokens, rest.slice(last, m.index), null);
    push(tokens, m[0], m[0].startsWith('`') ? 'codeString' : m[0].startsWith('**') ? 'codeKeyword' : 'link');
    last = m.index + m[0].length;
  }
  if (last < rest.length || rest.length === 0) push(tokens, rest.slice(last), null);
  return tokens;
}

function highlightIniLine(line) {
  const tokens = [];
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#') || trimmed.startsWith(';')) { push(tokens, line, 'codeComment'); return tokens; }
  const sec = /^(\s*)(\[[^\]]*\])(.*)$/.exec(line);
  if (sec) { push(tokens, sec[1], null); push(tokens, sec[2], 'codeKeyword'); push(tokens, sec[3], null); return tokens; }
  const kv = /^(\s*)([^=:#\s][^=:]*?)(\s*[=:])(.*)$/.exec(line);
  if (kv) { push(tokens, kv[1], null); push(tokens, kv[2], 'codeTitle'); push(tokens, kv[3], null); push(tokens, kv[4], 'codeString'); return tokens; }
  return [{ text: line, style: null }];
}

function highlightHtmlLine(line, state) {
  const tokens = [];
  let i = 0;
  if (state.inComment) {
    const end = line.indexOf('-->');
    if (end === -1) { push(tokens, line, 'codeComment'); return tokens; }
    push(tokens, line.slice(0, end + 3), 'codeComment'); state.inComment = false; i = end + 3;
  }
  while (i < line.length) {
    const lt = line.indexOf('<', i);
    if (lt === -1) { push(tokens, line.slice(i), null); break; }
    if (lt > i) push(tokens, line.slice(i, lt), null);
    if (line.startsWith('<!--', lt)) {
      const end = line.indexOf('-->', lt);
      if (end === -1) { push(tokens, line.slice(lt), 'codeComment'); state.inComment = true; return tokens; }
      push(tokens, line.slice(lt, end + 3), 'codeComment'); i = end + 3; continue;
    }
    const gt = line.indexOf('>', lt);
    if (gt === -1) { push(tokens, line.slice(lt), 'codeKeyword'); break; }
    push(tokens, line.slice(lt, gt + 1), 'codeKeyword'); i = gt + 1;
  }
  return tokens;
}

function highlightGenericLine(line, lang, state) {
  const tokens = [];
  const kw = KEYWORD_SETS[lang] || new Set();
  const lineComment = (lang === 'python' || lang === 'shell' || lang === 'yaml' || lang === 'ruby') ? '#' : (lang === 'sql' || lang === 'ruby') ? '--' : (lang === 'json') ? null : '//';
  if (lang === 'sql') {
    // SQL 用 -- 注释；ruby 用 #（前面分支已覆盖，这里保证 SQL）
  }
  const hashComment = lang === 'python' || lang === 'shell' || lang === 'yaml' || lang === 'ruby';
  const slashComment = !hashComment && lang !== 'sql' && lang !== 'json' ? '//' : null;
  const dashComment = lang === 'sql' ? '--' : null;
  const blockStart = ['javascript', 'css', 'c', 'go', 'rust'].includes(lang) ? '/*' : null;
  const quotes = lang === 'json' ? ['"'] : lang === 'sql' ? ["'"] : lang === 'python' ? ["'", '"'] : lang === 'shell' ? ["'", '"'] : ["'", '"', '`'];
  const identStart = /[A-Za-z_$]/;
  let i = 0;
  while (i < line.length) {
    if (state.inBlock) {
      const end = line.indexOf('*/', i);
      if (end === -1) { push(tokens, line.slice(i), 'codeComment'); return tokens; }
      push(tokens, line.slice(i, end + 2), 'codeComment'); state.inBlock = false; i = end + 2; continue;
    }
    const ch = line[i];
    if (ch === ' ' || ch === '\t') {
      let j = i; while (j < line.length && (line[j] === ' ' || line[j] === '\t')) j += 1;
      push(tokens, line.slice(i, j), null); i = j; continue;
    }
    if (blockStart && line.startsWith('/*', i)) {
      const end = line.indexOf('*/', i + 2);
      if (end === -1) { push(tokens, line.slice(i), 'codeComment'); state.inBlock = true; return tokens; }
      push(tokens, line.slice(i, end + 2), 'codeComment'); i = end + 2; continue;
    }
    if (slashComment && line.startsWith(slashComment, i)) { push(tokens, line.slice(i), 'codeComment'); return tokens; }
    if (hashComment && ch === '#') { push(tokens, line.slice(i), 'codeComment'); return tokens; }
    if (dashComment && line.startsWith(dashComment, i)) { push(tokens, line.slice(i), 'codeComment'); return tokens; }
    if (quotes.includes(ch)) {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') { j += 2; continue; }
        if (line[j] === ch) { j += 1; break; }
        j += 1;
      }
      push(tokens, line.slice(i, Math.min(j, line.length)), 'codeString'); i = Math.min(j, line.length); continue;
    }
    if (/[0-9]/.test(ch) && !(i > 0 && identStart.test(line[i - 1]))) {
      NUM_RE.lastIndex = i; const m = NUM_RE.exec(line);
      if (m && m.index === i) { push(tokens, m[0], 'codeNumber'); i += m[0].length; continue; }
    }
    if (identStart.test(ch)) {
      ID_RE.lastIndex = i; const m = ID_RE.exec(line);
      if (m && m.index === i) {
        const word = m[0];
        const isKw = lang === 'sql' ? kw.has(word.toLowerCase()) : kw.has(word);
        push(tokens, word, isKw ? 'codeKeyword' : null); i += word.length; continue;
      }
    }
    push(tokens, ch, null); i += 1;
  }
  return tokens;
}

/** 逐行返回 [{text, style}] 词元；所有行词元拼接后必须与原行完全一致。 */
export function highlightLines(lines, lang) {
  const langId = typeof lang === 'string' ? lang : (lang && lang.id) || 'plain';
  const state = { inBlock: false, inFence: false, inComment: false };
  return lines.map((line) => {
    const text = String(line);
    if (langId === 'markdown') return highlightMarkdownLine(text, state);
    if (langId === 'ini') return highlightIniLine(text);
    if (langId === 'html') return highlightHtmlLine(text, state);
    if (langId === 'plain') return [{ text, style: null }];
    if (langId === 'yaml') {
      const c = /^(\s*)([^:#][^:]*)(:)(.*)$/.exec(text);
      if (c && !c[2].startsWith('#') && !c[2].startsWith('-')) {
        const toks = []; push(toks, c[1], null); push(toks, c[2], 'codeTitle'); push(toks, c[3], null);
        const rest = c[4];
        if (rest.trim().startsWith('#')) push(toks, rest, 'codeComment'); else push(toks, rest, 'codeString');
        return toks;
      }
    }
    return highlightGenericLine(text, langId, state);
  });
}

const OUTLINE_MAX = 400;

/** 提取符号/大纲：[{line(0基), level, title}]。 */
export function outlineCode(lines, lang) {
  const out = [];
  const pushItem = (idx, level, title) => { if (out.length < OUTLINE_MAX && title && title.trim()) out.push({ line: idx, level, title: title.trim() }); };
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = String(lines[i]);
    if (lang === 'markdown') {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (m) pushItem(i, m[1].length, m[2]);
      continue;
    }
    if (!line.trim()) continue;
    let m;
    if (lang === 'javascript') {
      if ((m = /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(class|interface|enum|type)\s+([\w$]+)/.exec(line))) { pushItem(i, 1, `${m[1]} ${m[2]}`); continue; }
      if ((m = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)/.exec(line))) { pushItem(i, 1, `${m[1]}()`); continue; }
      if ((m = /^\s*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)/.exec(line))) { pushItem(i, 1, `${m[1]}()`); continue; }
      if ((m = /^\s*(?:(?:public|private|protected|static|async|get|set)\s+)*([\w$]+)\s*\([^)]*\)\s*\{\s*$/.exec(line)) && !['if', 'for', 'while', 'switch', 'catch'].includes(m[1])) { pushItem(i, 2, `${m[1]}()`); continue; }
    } else if (lang === 'python') {
      if ((m = /^\s*(?:async\s+)?(def|class)\s+(\w+)/.exec(line))) { pushItem(i, line.search(/\S/) > 0 ? 2 : 1, `${m[2]}${m[1] === 'def' ? '()' : ''}`); continue; }
    } else if (lang === 'shell') {
      if ((m = /^\s*(?:function\s+)?([\w.:-]+)\s*\(\)\s*\{?/.exec(line))) { pushItem(i, 1, `${m[1]}()`); continue; }
      if ((m = /^\s*function\s+([\w.:-]+)/.exec(line))) { pushItem(i, 1, `${m[1]}()`); continue; }
      if ((m = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)=/.exec(line))) { pushItem(i, 2, m[1]); continue; }
    } else if (lang === 'go') {
      if ((m = /^func\s+(?:\([^)]*\)\s*)?(\w+)/.exec(line))) { pushItem(i, 1, `${m[1]}()`); continue; }
      if ((m = /^(?:type|var|const)\s+(\w+)/.exec(line))) { pushItem(i, 1, m[1]); continue; }
    } else if (lang === 'rust') {
      if ((m = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(fn|struct|enum|trait|impl|mod|type|const|static)\s+([\w:<>]+)/.exec(line))) { pushItem(i, line.search(/\S/) > 0 ? 2 : 1, `${m[1]} ${m[2]}`); continue; }
    } else if (lang === 'c') {
      if ((m = /^\s*(?:public\s+|private\s+|protected\s+|static\s+|final\s+|abstract\s+)*(class|interface|enum|struct|namespace)\s+([\w$]+)/.exec(line))) { pushItem(i, 1, `${m[1]} ${m[2]}`); continue; }
      if ((m = /^\s*(?:[\w:*&<>\[\],]+\s+)+([\w$~]+)\s*\([^;]*\)\s*(?:const\s*)?\{?\s*$/.exec(line)) && !['if', 'for', 'while', 'switch', 'catch', 'return', 'else'].includes(m[1])) { pushItem(i, 2, `${m[1]}()`); continue; }
    } else if (lang === 'ruby') {
      if ((m = /^\s*(def|class|module)\s+([\w.?!:=]+)/.exec(line))) { pushItem(i, line.search(/\S/) > 0 ? 2 : 1, `${m[1]} ${m[2]}`); continue; }
    } else if (lang === 'css') {
      if ((m = /^([.#@]?[\w-]+[^{;]*)\{\s*$/.exec(line))) { pushItem(i, 1, m[1].trim()); continue; }
    } else if (lang === 'html') {
      if ((m = /^\s*<(?:section|article|nav|header|footer|main|h[1-6])\b[^>]*>/i.exec(line))) { pushItem(i, 1, line.trim().slice(0, 80)); continue; }
    } else if (lang === 'sql') {
      if ((m = /^\s*create\s+(?:table|view|index)\s+(?:if\s+not\s+exists\s+)?([\w."`]+)/i.exec(line))) { pushItem(i, 1, m[0].trim()); continue; }
    } else if (lang === 'ini' || lang === 'yaml') {
      if ((m = /^\s*\[([^\]]+)\]/.exec(line)) || (m = /^([\w.-]+)\s*:\s*$/.exec(line))) { pushItem(i, 1, m[1]); continue; }
    }
  }
  return out;
}

/** 在行数组中查找（默认忽略大小写）。返回 [{line(1基), col(1基), text}]。 */
export function searchInLines(lines, query, { caseSensitive = false, maxResults = 200 } = {}) {
  const q = String(query === null || query === undefined ? '' : query);
  if (!q.trim()) return [];
  const results = [];
  const needle = caseSensitive ? q : q.toLowerCase();
  for (let i = 0; i < lines.length && results.length < maxResults; i += 1) {
    const raw = String(lines[i]);
    const hay = caseSensitive ? raw : raw.toLowerCase();
    let from = 0; let perLine = 0;
    while (results.length < maxResults && perLine < 5) {
      const idx = hay.indexOf(needle, from);
      if (idx === -1) break;
      results.push({ line: i + 1, col: idx + 1, text: raw });
      perLine += 1; from = idx + Math.max(1, needle.length);
    }
  }
  return results;
}

/** 解析跳行输入（"42"、":42"、"L42"），越界抛校验错误。 */
export function parseGoToLine(input, totalLines) {
  const s = String(input === null || input === undefined ? '' : input).trim();
  const m = /^:?[lL]?(\d+)$/.exec(s);
  if (!m) throw validationError('跳行请输入行号（如 42），或 :42');
  const n = Number(m[1]);
  if (!Number.isInteger(n) || n < 1 || n > totalLines) throw validationError(`行号超出范围：1 - ${totalLines}`);
  return n;
}

// ---------------------------------------------------------------- project scanning (read-only)

export const DEFAULT_IGNORE_DIRS = ['.git', 'node_modules', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', '.cache', '__pycache__', '.venv', 'venv', '.idea', '.vscode', 'target', 'vendor', '.life-os'];
export const DEFAULT_IGNORE_FILES = ['.DS_Store', 'Thumbs.db'];

/** 简单 .gitignore 解析：支持 # 注释、! 取反、目录末尾 /、* ? ** 通配。 */
export function parseGitignore(text) {
  const rules = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let negate = false;
    if (line.startsWith('!')) { negate = true; line = line.slice(1); }
    let dirOnly = false;
    if (line.endsWith('/')) { dirOnly = true; line = line.slice(0, -1); }
    if (line.startsWith('/')) line = line.slice(1);
    if (!line) continue;
    const glob = line;
    const regex = new RegExp(`^${glob.split('**').map((part) => part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('.*')}$`);
    rules.push({ glob, regex, negate, dirOnly, hasSlash: glob.includes('/') });
  }
  return rules;
}

export function isIgnoredPath(rel, name, isDir, rules) {
  let ignored = false;
  for (const r of rules) {
    if (r.dirOnly && !isDir) continue;
    let hit;
    if (r.hasSlash) hit = r.regex.test(rel) || rel.split('/').some((_, idx) => idx > 0 && r.regex.test(rel.split('/').slice(idx).join('/')));
    else hit = r.regex.test(name);
    if (hit) ignored = !r.negate;
  }
  return ignored;
}

/**
 * 递归扫描项目目录（必须在已配置的根目录内；不跟随符号链接；应用默认忽略与根目录 .gitignore）。
 * 返回 {files, dirs, ignored, symlinkSkipped, unreadable, truncated, totalEntries}。
 */
export function scanProject(store, rootId, dirRel = '', { maxEntries = 20000, maxDepth = 12 } = {}) {
  const base = resolveSafePath(store, rootId, dirRel);
  if (!base.stat.isDirectory()) throw validationError(`不是目录：${base.rel || base.root.name}`);
  const rules = [];
  try {
    const gi = resolveSafePath(store, rootId, dirRel ? `${dirRel}/.gitignore` : '.gitignore');
    if (gi.stat.isFile() && gi.stat.size <= 256 * 1024) {
      const dec = decodeTextBuffer(fs.readFileSync(gi.abs));
      if (!dec.binary) rules.push(...parseGitignore(dec.text));
    }
  } catch { /* 没有 .gitignore 或不可读时使用默认规则 */ }
  const files = []; const dirs = [];
  let ignored = 0; let symlinkSkipped = 0; let unreadable = 0; let truncated = false; let total = 0;
  const queue = [{ rel: base.rel, depth: 0 }];
  const dirIgnoreDefaults = new Set(DEFAULT_IGNORE_DIRS);
  const fileIgnoreDefaults = new Set(DEFAULT_IGNORE_FILES);
  while (queue.length) {
    const { rel, depth } = queue.shift();
    let entries;
    try { entries = listDirectory(store, rootId, rel).entries; } catch { unreadable += 1; continue; }
    for (const e of entries) {
      total += 1;
      if (total > maxEntries) { truncated = true; break; }
      if (e.kind === 'symlink') { symlinkSkipped += 1; continue; }
      if (e.kind === 'unreadable' || e.kind === 'other') { unreadable += 1; continue; }
      const relName = rel ? `${rel}/${e.name}` : e.name;
      const relWithin = base.rel ? relName.slice(base.rel.length + 1) : relName;
      const isDir = e.kind === 'dir';
      if (isDir) {
        if (dirIgnoreDefaults.has(e.name) || isIgnoredPath(relWithin, e.name, true, rules)) { ignored += 1; continue; }
        dirs.push(relName);
        if (depth + 1 < maxDepth) queue.push({ rel: relName, depth: depth + 1 });
      } else {
        if (fileIgnoreDefaults.has(e.name) || isIgnoredPath(relWithin, e.name, false, rules)) { ignored += 1; continue; }
        files.push(relName);
      }
    }
    if (truncated) break;
  }
  files.sort(); dirs.sort();
  return { rootId: base.root.id, dirRel: base.rel, rootName: base.root.name, files, dirs, ignored, symlinkSkipped, unreadable, truncated, totalEntries: Math.min(total, maxEntries) };
}

const STAT_READ_LIMIT = 1024 * 1024;
const STAT_TOTAL_BUDGET = 16 * 1024 * 1024;

/** 项目语言/文件/行数统计（只读取文本文件，有总字节预算）。 */
export function projectStats(store, rootId, dirRel = '') {
  const scan = scanProject(store, rootId, dirRel);
  const byLang = new Map();
  let totalBytes = 0; let totalLines = 0; let textFiles = 0; let binaryFiles = 0; let skippedLarge = 0; let budgetUsed = 0;
  for (const rel of scan.files) {
    let info;
    try { info = resolveSafePath(store, rootId, rel); } catch { continue; }
    if (!info.stat.isFile()) continue;
    const size = info.stat.size;
    totalBytes += size;
    const lang = detectLanguage(rel);
    if (!byLang.has(lang.id)) byLang.set(lang.id, { id: lang.id, label: lang.label, files: 0, lines: 0, bytes: 0 });
    const bucket = byLang.get(lang.id);
    bucket.files += 1; bucket.bytes += size;
    if (size > STAT_READ_LIMIT) { skippedLarge += 1; continue; }
    if (budgetUsed + size > STAT_TOTAL_BUDGET) { skippedLarge += 1; continue; }
    let buf;
    try { buf = fs.readFileSync(info.abs); } catch { continue; }
    budgetUsed += size;
    const dec = decodeTextBuffer(buf);
    if (dec.binary) { binaryFiles += 1; continue; }
    textFiles += 1;
    const lines = dec.text === '' ? 0 : dec.text.split('\n').length - (dec.text.endsWith('\n') ? 1 : 0);
    totalLines += lines; bucket.lines += lines;
  }
  const languages = [...byLang.values()].sort((a, b) => b.lines - a.lines || b.files - a.files || a.label.localeCompare(b.label));
  return { totalFiles: scan.files.length + scan.dirs.length, files: scan.files.length, dirs: scan.dirs.length, totalBytes, totalLines, textFiles, binaryFiles, skippedLarge, languages, truncated: scan.truncated, ignored: scan.ignored, symlinkSkipped: scan.symlinkSkipped, unreadable: scan.unreadable };
}

/** 项目内容搜索：逐行匹配所有关键词（同一行必须包含全部关键词）。 */
export function searchProject(store, rootId, dirRel, query, { caseSensitive = false, maxResults = 100, maxFiles = 2000 } = {}) {
  const tokens = String(query || '').trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return { results: [], filesSearched: 0, truncated: false, skippedLarge: 0, skippedBinary: 0 };
  const scan = scanProject(store, rootId, dirRel);
  const needles = (caseSensitive ? tokens : tokens.map((t) => t.toLowerCase()));
  const results = []; let filesSearched = 0; let skippedLarge = 0; let skippedBinary = 0; let truncated = scan.truncated; let budget = 8 * 1024 * 1024;
  for (const rel of scan.files) {
    if (results.length >= maxResults || filesSearched >= maxFiles) { truncated = true; break; }
    let info;
    try { info = resolveSafePath(store, rootId, rel); } catch { continue; }
    if (info.stat.size > 512 * 1024) { skippedLarge += 1; continue; }
    if (info.stat.size > budget) { truncated = true; continue; }
    let buf;
    try { buf = fs.readFileSync(info.abs); } catch { continue; }
    budget -= buf.length;
    const dec = decodeTextBuffer(buf);
    if (dec.binary) { skippedBinary += 1; continue; }
    filesSearched += 1;
    const lines = dec.text.split(/\r?\n/);
    const lang = detectLanguage(rel);
    for (let i = 0; i < lines.length && results.length < maxResults; i += 1) {
      const raw = lines[i];
      const hay = caseSensitive ? raw : raw.toLowerCase();
      if (!needles.every((n) => hay.includes(n))) continue;
      results.push({ rel, name: path.posix.basename(rel), lang: lang.id, line: i + 1, col: hay.indexOf(needles[0]) + 1, text: raw });
    }
  }
  return { results, filesSearched, truncated, skippedLarge, skippedBinary };
}

/** 项目符号大纲汇总（最多取前 40 个代码文本文件）。 */
export function projectOutline(store, rootId, dirRel = '', { maxFiles = 40 } = {}) {
  const scan = scanProject(store, rootId, dirRel);
  const groups = []; let filesRead = 0;
  for (const rel of scan.files) {
    if (filesRead >= maxFiles) break;
    const lang = detectLanguage(rel);
    if (['plain', 'ini', 'yaml', 'json'].includes(lang.id)) continue;
    let info;
    try { info = resolveSafePath(store, rootId, rel); } catch { continue; }
    if (info.stat.size > 512 * 1024) continue;
    let buf; try { buf = fs.readFileSync(info.abs); } catch { continue; }
    const dec = decodeTextBuffer(buf); if (dec.binary) continue;
    filesRead += 1;
    const items = outlineCode(dec.text.split(/\r?\n/), lang.id);
    if (items.length) groups.push({ rel, lang: lang.id, items });
  }
  return { groups, filesRead };
}

export { formatBytes };
