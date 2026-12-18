// 文件与文件夹服务：只在用户显式配置的根目录内工作，拒绝路径逃逸与符号链接越权。
// 所有"删除"都是移入应用内回收站（可恢复）；彻底清除必须显式调用 purge/empty。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { AppError, ErrorCodes, validationError, notFound } from '../core/storage/errors.mjs';
import { isContained } from '../core/storage/fsutil.mjs';
import { DEFAULT_SETTINGS } from '../core/storage/schema.mjs';

const RESERVED_WIN = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

const TYPE_MAP = {
  text: { exts: ['txt', 'log', 'csv', 'tsv', 'env', 'gitignore', 'conf', 'cfg', 'properties', 'rst'], label: '文本', preview: 'text' },
  markdown: { exts: ['md', 'markdown', 'mdx'], label: 'Markdown', preview: 'text' },
  code: { exts: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'xml', 'html', 'htm', 'css', 'scss', 'less', 'py', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd', 'c', 'h', 'cc', 'cpp', 'hpp', 'java', 'kt', 'rs', 'go', 'rb', 'php', 'sql', 'lua', 'vue', 'svelte', 'dockerfile', 'makefile'], label: '代码/配置', preview: 'text' },
  image: { exts: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'ico', 'svg'], label: '图片', preview: 'none' },
  pdf: { exts: ['pdf'], label: 'PDF 文档', preview: 'none' },
  archive: { exts: ['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar'], label: '压缩包', preview: 'none' },
  audio: { exts: ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac'], label: '音频', preview: 'none' },
  video: { exts: ['mp4', 'mkv', 'avi', 'mov', 'webm'], label: '视频', preview: 'none' },
  binary: { exts: ['exe', 'dll', 'so', 'dylib', 'bin', 'dat', 'db', 'sqlite', 'class', 'jar', 'o', 'obj', 'wasm', 'ttf', 'woff', 'woff2'], label: '二进制/程序', preview: 'none' },
};

/** 根据文件名识别类型（不读内容）。 */
export function fileTypeInfo(name) {
  const base = path.basename(String(name || ''));
  const lower = base.toLowerCase();
  if (lower === 'dockerfile' || lower === 'makefile') return { kind: 'code', label: '代码/配置', previewable: 'text', ext: '' };
  const ext = path.extname(lower).startsWith('.') ? path.extname(lower).slice(1) : '';
  for (const [kind, info] of Object.entries(TYPE_MAP)) {
    if (info.exts.includes(ext)) return { kind, label: info.label, previewable: info.preview, ext };
  }
  return { kind: 'binary', label: '未知/二进制', previewable: 'none', ext };
}

export function formatBytes(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num < 0) return '0 B';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function iso(d) {
  try { return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null; } catch { return null; }
}

function nowOf(store) {
  try { return new Date(store.now()); } catch { return new Date(); }
}

function wrapFsError(err, rel) {
  if (err instanceof AppError) return err;
  const code = err && err.code ? err.code : 'UNKNOWN';
  if (code === 'EEXIST') return new AppError(ErrorCodes.CONFLICT, `目标已存在：${rel}`, { rel, code });
  if (code === 'ENOENT') return notFound('文件或目录', rel);
  if (code === 'EACCES' || code === 'EPERM') return new AppError(ErrorCodes.IO, `没有权限访问：${rel}（${code}）`, { rel, code });
  if (code === 'ENOTEMPTY') return new AppError(ErrorCodes.CONFLICT, `目录非空：${rel}`, { rel, code });
  if (code === 'ENOSPC') return new AppError(ErrorCodes.IO, '磁盘空间不足，操作未完成', { rel, code });
  if (code === 'EROFS') return new AppError(ErrorCodes.IO, `只读文件系统，无法写入：${rel}`, { rel, code });
  return new AppError(ErrorCodes.IO, `文件操作失败：${rel}（${code}）`, { rel, code });
}

/** 校验单个文件名/目录名（不能含分隔符或非法字符）。 */
export function validateEntryName(name) {
  if (typeof name !== 'string') throw validationError('名称必须是文本');
  if (name.includes('\u0000')) throw validationError('名称包含非法字符');
  const trimmed = name.trim();
  if (!trimmed) throw validationError('名称不能为空');
  if (trimmed !== name) throw validationError('名称首尾不能有空格');
  if (trimmed === '.' || trimmed === '..') throw validationError('名称不能是 . 或 ..');
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(trimmed)) throw validationError('名称包含非法字符（\\ / : * ? " < > |）');
  if (RESERVED_WIN.test(trimmed)) throw validationError(`名称是系统保留名：${trimmed}`);
  if (trimmed.length > 200) throw validationError('名称过长（最多 200 个字符）');
  return trimmed;
}

/** 归一化相对路径；任何 ..、绝对路径、盘符都视为越权。 */
export function normalizeRel(rel) {
  if (rel === null || rel === undefined) return '';
  if (typeof rel !== 'string') throw validationError('路径必须是文本');
  if (rel === '') return '';
  if (rel.includes('\u0000')) throw new AppError(ErrorCodes.PATH_ESCAPE, '路径包含非法字符');
  if (/^([a-zA-Z]:|[\\/])/.test(rel)) {
    throw new AppError(ErrorCodes.PATH_ESCAPE, `只允许相对于根目录的路径：${rel}`, { rel });
  }
  const parts = [];
  for (const part of rel.split(/[\\/]+/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') throw new AppError(ErrorCodes.PATH_ESCAPE, `路径不能包含 .. 或越出根目录：${rel}`, { rel });
    parts.push(part);
  }
  return parts.join('/');
}

export function joinRel(dir, name) {
  return dir ? `${dir}/${name}` : name;
}

// ---------------------------------------------------------------- roots

export function getFileSettings(store) {
  const s = store.settings() || {};
  const f = s.files || {};
  const intOr = (v, d) => (Number.isInteger(v) && v > 0 ? v : d);
  const roots = Array.isArray(f.roots)
    ? f.roots.filter((r) => r && typeof r.id === 'string' && typeof r.path === 'string').map((r) => ({ id: r.id, name: typeof r.name === 'string' && r.name ? r.name : path.basename(r.path) || r.path, path: r.path }))
    : [];
  return {
    maxOpenBytes: intOr(f.maxOpenBytes, DEFAULT_SETTINGS.files.maxOpenBytes),
    maxPreviewBytes: intOr(f.maxPreviewBytes, DEFAULT_SETTINGS.files.maxPreviewBytes),
    roots,
  };
}

export function listRoots(store) { return getFileSettings(store).roots; }

function saveRoots(store, roots) {
  const current = store.settings().files || {};
  store.updateSettings({ files: { ...current, roots } });
  return roots;
}

/** 添加一个文件根目录（必须是真实存在的目录，不能是符号链接、磁盘根或主目录本身）。 */
export function addRoot(store, dirPath, { name = null } = {}) {
  if (typeof dirPath !== 'string' || !dirPath.trim()) throw validationError('根目录路径不能为空');
  if (dirPath.includes('\u0000')) throw validationError('根目录路径包含非法字符');
  const roots = listRoots(store);
  if (roots.length >= 20) throw validationError('最多配置 20 个文件根目录');
  let abs = path.resolve(dirPath.trim());
  let lst;
  try { lst = fs.lstatSync(abs); } catch (err) {
    if (err && err.code === 'ENOENT') throw validationError(`目录不存在：${abs}`);
    throw wrapFsError(err, abs);
  }
  if (lst.isSymbolicLink()) throw new AppError(ErrorCodes.PATH_ESCAPE, '不能把符号链接目录添加为文件根目录');
  if (!lst.isDirectory()) throw validationError(`不是目录：${abs}`);
  let real;
  try { real = fs.realpathSync(abs); } catch (err) { throw wrapFsError(err, abs); }
  const rootOfFs = path.parse(real).root;
  if (real === rootOfFs || real === os.homedir()) {
    throw validationError('出于安全考虑，不能把磁盘根目录或用户主目录本身作为文件根目录，请选择其下的具体文件夹');
  }
  const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (roots.some((r) => same(r.path, real))) throw new AppError(ErrorCodes.CONFLICT, `该目录已在根目录列表中：${real}`);
  let label = name;
  if (label !== null && label !== undefined) {
    label = String(label).trim();
    if (!label) throw validationError('根目录显示名不能为空');
    if (label.length > 60) throw validationError('根目录显示名过长（最多 60 个字符）');
  } else {
    label = path.basename(real) || real;
  }
  const root = { id: `root-${randomUUID().slice(0, 8)}`, name: label, path: real };
  saveRoots(store, [...roots, root]);
  return root;
}

/** 仅从配置中移除根目录，不会删除磁盘上的任何文件。 */
export function removeRoot(store, rootId) {
  const roots = listRoots(store);
  const target = roots.find((r) => r.id === rootId);
  if (!target) throw notFound('文件根目录', rootId);
  saveRoots(store, roots.filter((r) => r.id !== rootId));
  return { removed: target.id, path: target.path };
}

// ---------------------------------------------------------------- safe resolution

/**
 * 解析根目录内相对路径为绝对路径，并校验：
 *  - 拒绝绝对路径、盘符、`..` 段；结果必须位于根目录内（路径包含校验）；
 *  - 路径上的每一段都不能是符号链接（含目标本身），防止符号链接越权；
 *  - 中间段必须是目录；目标不存在时默认抛 notFound，allowMissing=true 时返回 exists:false。
 */
export function resolveSafePath(store, rootId, rel = '', { allowMissing = false } = {}) {
  const roots = listRoots(store);
  const root = roots.find((r) => r.id === rootId);
  if (!root) throw validationError(`未配置或未知的文件根目录：${rootId}`);
  const clean = normalizeRel(rel);
  const segments = clean ? clean.split('/') : [];
  let rootStat;
  try { rootStat = fs.lstatSync(root.path); } catch (err) {
    if (err && err.code === 'ENOENT') throw new AppError(ErrorCodes.IO, `根目录不存在或已被移动：${root.name}（${root.path}）`, { rootId });
    throw wrapFsError(err, root.name);
  }
  if (!rootStat.isDirectory()) throw new AppError(ErrorCodes.IO, `根目录已不是目录：${root.name}`, { rootId });
  const abs = path.resolve(root.path, ...segments);
  if (!isContained(root.path, abs)) {
    throw new AppError(ErrorCodes.PATH_ESCAPE, `路径越出允许的根目录：${rel}`, { rel, rootId });
  }
  let cur = root.path;
  let st = rootStat;
  for (let i = 0; i < segments.length; i += 1) {
    cur = path.join(cur, segments[i]);
    let lst;
    try { lst = fs.lstatSync(cur); } catch (err) {
      if (err && err.code === 'ENOENT') {
        if (allowMissing) return { root, rel: clean, abs, exists: false, stat: null };
        throw notFound('文件或目录', clean);
      }
      throw wrapFsError(err, clean);
    }
    if (lst.isSymbolicLink()) {
      throw new AppError(ErrorCodes.PATH_ESCAPE, `出于安全考虑，不跟随符号链接：${clean}`, { rel: clean, rootId });
    }
    if (i < segments.length - 1 && !lst.isDirectory()) throw validationError(`路径中间部分不是目录：${clean}`);
    st = lst;
  }
  return { root, rel: clean, abs, exists: true, stat: st };
}

// ---------------------------------------------------------------- directory browsing

export function listDirectory(store, rootId, rel = '') {
  const info = resolveSafePath(store, rootId, rel);
  if (!info.stat.isDirectory()) throw validationError(`不是目录：${info.rel || info.root.name}`);
  let names;
  try { names = fs.readdirSync(info.abs); } catch (err) { throw wrapFsError(err, info.rel || info.root.name); }
  const entries = [];
  for (const name of names) {
    const entryRel = joinRel(info.rel, name);
    let lst;
    try { lst = fs.lstatSync(path.join(info.abs, name)); } catch (err) {
      entries.push({ name, rel: entryRel, kind: 'unreadable', size: 0, mtime: null, isSymlink: false, type: { kind: 'unreadable', label: `无法读取（${err && err.code ? err.code : '错误'}）`, previewable: 'none', ext: '' } });
      continue;
    }
    if (lst.isSymbolicLink()) {
      entries.push({ name, rel: entryRel, kind: 'symlink', size: 0, mtime: iso(lst.mtime), isSymlink: true, type: { kind: 'symlink', label: '符号链接（不跟随）', previewable: 'none', ext: '' } });
    } else if (lst.isDirectory()) {
      entries.push({ name, rel: entryRel, kind: 'dir', size: 0, mtime: iso(lst.mtime), isSymlink: false, type: { kind: 'dir', label: '文件夹', previewable: 'none', ext: '' } });
    } else if (lst.isFile()) {
      entries.push({ name, rel: entryRel, kind: 'file', size: lst.size, mtime: iso(lst.mtime), isSymlink: false, type: { ...fileTypeInfo(name), previewable: fileTypeInfo(name).previewable } });
    } else {
      entries.push({ name, rel: entryRel, kind: 'other', size: 0, mtime: iso(lst.mtime), isSymlink: false, type: { kind: 'other', label: '特殊文件', previewable: 'none', ext: '' } });
    }
  }
  const order = { dir: 0, file: 1, symlink: 2, unreadable: 3, other: 4 };
  entries.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
  return { rootId: info.root.id, rootName: info.root.name, rel: info.rel, abs: info.abs, entries };
}

// ---------------------------------------------------------------- decoding & reading

function looksBinaryText(text) {
  const sample = text.slice(0, 4096);
  if (!sample) return false;
  let bad = 0;
  for (const ch of sample) {
    const c = ch.codePointAt(0);
    if (c === 0xFFFD) bad += 1;
    else if (c < 9 || (c > 13 && c < 32 && c !== 27)) bad += 1;
  }
  return bad / sample.length > 0.05;
}

/** 解码字节为文本：BOM → UTF-8 → GB18030 → Latin-1，失败视为二进制。 */
export function decodeTextBuffer(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length === 0) return { text: '', encoding: 'utf-8', binary: false };
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    return { text: new TextDecoder('utf-8').decode(buf.subarray(3)), encoding: 'utf-8-bom', binary: false };
  }
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) {
    return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'utf-16le', binary: false };
  }
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'utf-16be', binary: false };
  }
  let zeros = 0;
  const probe = buf.subarray(0, Math.min(buf.length, 8192));
  for (let i = 0; i < probe.length; i += 1) if (probe[i] === 0) zeros += 1;
  if (zeros > 0) return { text: null, encoding: 'binary', binary: true };
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    if (!looksBinaryText(text)) return { text, encoding: 'utf-8', binary: false };
  } catch { /* 尝试其他编码 */ }
  try {
    const text = new TextDecoder('gb18030', { fatal: true }).decode(buf);
    if (!looksBinaryText(text)) return { text, encoding: 'gb18030', binary: false };
  } catch { /* 继续回退 */ }
  const latin = buf.toString('latin1');
  if (!looksBinaryText(latin)) return { text: latin, encoding: 'latin1', binary: false };
  return { text: null, encoding: 'binary', binary: true };
}

/** 只读打开文本文件。超过 maxOpenBytes 或二进制内容会给出明确错误。 */
export function readTextFile(store, rootId, rel, { maxBytes } = {}) {
  const limits = getFileSettings(store);
  const limit = Number.isInteger(maxBytes) && maxBytes > 0 ? maxBytes : limits.maxOpenBytes;
  const info = resolveSafePath(store, rootId, rel);
  if (!info.stat.isFile()) throw validationError(`只能打开文件：${info.rel || info.root.name}`);
  if (info.stat.size > limit) {
    throw new AppError(ErrorCodes.VALIDATION, `文件过大（${formatBytes(info.stat.size)}），超过文本打开上限 ${formatBytes(limit)}。为避免卡顿已拒绝打开。`, { reason: 'TOO_LARGE', size: info.stat.size, maxBytes: limit });
  }
  let buf;
  try { buf = fs.readFileSync(info.abs); } catch (err) { throw wrapFsError(err, info.rel); }
  const dec = decodeTextBuffer(buf);
  if (dec.binary) {
    throw new AppError(ErrorCodes.VALIDATION, `这是二进制文件或无法识别的编码，不能以文本方式打开：${info.rel}`, { reason: 'BINARY', rel: info.rel });
  }
  return {
    rootId: info.root.id, rel: info.rel, abs: info.abs, name: path.basename(info.rel), text: dec.text,
    encoding: dec.encoding, size: info.stat.size, mtime: iso(info.stat.mtime), type: fileTypeInfo(info.rel),
  };
}

/** 预览描述：文本返回内容，其他类型返回明确的不可预览说明。 */
export function previewFile(store, rootId, rel) {
  const limits = getFileSettings(store);
  const info = resolveSafePath(store, rootId, rel);
  const name = path.basename(info.rel) || info.root.name;
  if (info.stat.isDirectory()) return { kind: 'directory', name, rel: info.rel, rootId: info.root.id, message: '这是一个文件夹，请用"打开目录"进入。' };
  if (!info.stat.isFile()) return { kind: 'unsupported', name, rel: info.rel, rootId: info.root.id, message: '特殊文件或符号链接，不支持预览。' };
  const type = fileTypeInfo(name);
  const size = info.stat.size;
  if (type.previewable !== 'text') {
    return { kind: type.kind, name, rel: info.rel, rootId: info.root.id, type, size, message: `${type.label}（${formatBytes(size)}）不支持在终端内预览。` };
  }
  if (size > limits.maxPreviewBytes) {
    return { kind: 'too-large', name, rel: info.rel, rootId: info.root.id, type, size, maxPreviewBytes: limits.maxPreviewBytes, message: `文件较大（${formatBytes(size)}），超过快速预览上限 ${formatBytes(limits.maxPreviewBytes)}；可在「代码」视图中只读打开（上限 ${formatBytes(limits.maxOpenBytes)}）。` };
  }
  try {
    const file = readTextFile(store, rootId, rel, { maxBytes: limits.maxPreviewBytes });
    return { kind: 'text', name, rel: file.rel, rootId: file.rootId, type, size, encoding: file.encoding, mtime: file.mtime, content: file.text };
  } catch (err) {
    if (err instanceof AppError && err.details && err.details.reason === 'BINARY') {
      return { kind: 'binary', name, rel: info.rel, rootId: info.root.id, type, size, message: '文件内容看起来是二进制数据，无法以文本预览。' };
    }
    throw err;
  }
}

// ---------------------------------------------------------------- mutations

/** 新建文件（默认空内容）。目标已存在时抛 CONFLICT。 */
export function createFile(store, rootId, dirRel, name, content = '') {
  const cleanName = validateEntryName(name);
  const targetRel = joinRel(normalizeRel(dirRel), cleanName);
  const info = resolveSafePath(store, rootId, targetRel, { allowMissing: true });
  const dir = resolveSafePath(store, rootId, normalizeRel(dirRel));
  if (!dir.stat.isDirectory()) throw validationError(`不是目录：${dir.rel}`);
  if (info.exists) throw new AppError(ErrorCodes.CONFLICT, `目标已存在：${targetRel}`, { rel: targetRel });
  try {
    fs.writeFileSync(info.abs, String(content), { flag: 'wx', encoding: 'utf8' });
  } catch (err) { throw wrapFsError(err, targetRel); }
  return { rootId: info.root.id, rel: targetRel, name: cleanName, size: Buffer.byteLength(String(content), 'utf8') };
}

/** 新建目录（单层，父目录必须存在）。 */
export function createDirectory(store, rootId, dirRel, name) {
  const cleanName = validateEntryName(name);
  const targetRel = joinRel(normalizeRel(dirRel), cleanName);
  const info = resolveSafePath(store, rootId, targetRel, { allowMissing: true });
  const dir = resolveSafePath(store, rootId, normalizeRel(dirRel));
  if (!dir.stat.isDirectory()) throw validationError(`不是目录：${dir.rel}`);
  if (info.exists) throw new AppError(ErrorCodes.CONFLICT, `目标已存在：${targetRel}`, { rel: targetRel });
  try { fs.mkdirSync(info.abs); } catch (err) { throw wrapFsError(err, targetRel); }
  return { rootId: info.root.id, rel: targetRel, name: cleanName };
}

/** 在同一目录内重命名。 */
export function renamePath(store, rootId, rel, newName) {
  const cleanName = validateEntryName(newName);
  const info = resolveSafePath(store, rootId, rel);
  if (!info.rel) throw validationError('不能重命名根目录本身');
  const parentRel = info.rel.includes('/') ? info.rel.slice(0, info.rel.lastIndexOf('/')) : '';
  if (cleanName === path.posix.basename(info.rel)) return { rootId: info.root.id, rel: info.rel, name: cleanName };
  const targetRel = joinRel(parentRel, cleanName);
  const target = resolveSafePath(store, rootId, targetRel, { allowMissing: true });
  if (target.exists) throw new AppError(ErrorCodes.CONFLICT, `目标已存在：${targetRel}`, { rel: targetRel });
  try { fs.renameSync(info.abs, target.abs); } catch (err) { throw wrapFsError(err, info.rel); }
  return { rootId: info.root.id, rel: targetRel, name: cleanName };
}

/** 在同一根目录内移动文件/目录到另一个目录。拒绝移动到自身或子目录，拒绝覆盖。 */
export function movePath(store, rootId, rel, destDirRel) {
  const src = resolveSafePath(store, rootId, rel);
  if (!src.rel) throw validationError('不能移动根目录本身');
  const destDir = resolveSafePath(store, rootId, normalizeRel(destDirRel));
  if (!destDir.stat.isDirectory()) throw validationError(`目标不是目录：${destDir.rel}`);
  if (src.rel === destDir.rel) throw validationError('源与目标位置相同');
  if (destDir.rel.startsWith(`${src.rel}/`)) throw validationError('不能把目录移动到它自己的子目录中');
  const name = path.posix.basename(src.rel);
  const newRel = joinRel(destDir.rel, name);
  if (newRel === src.rel) throw validationError('源与目标位置相同');
  const target = resolveSafePath(store, rootId, newRel, { allowMissing: true });
  if (target.exists) throw new AppError(ErrorCodes.CONFLICT, `目标位置已存在同名项：${newRel}`, { rel: newRel });
  try { fs.renameSync(src.abs, target.abs); } catch (err) {
    if (err && err.code === 'EXDEV') throw new AppError(ErrorCodes.IO, '不支持跨磁盘移动，请改用同一根目录内的位置', { rel: src.rel });
    throw wrapFsError(err, src.rel);
  }
  return { rootId: src.root.id, rel: newRel, name };
}

// ---------------------------------------------------------------- recoverable delete (file trash)

export function fileTrashDir(store) {
  return path.join(store.home, 'files-trash');
}

function listFileTrashRecords(store) {
  return store.list('trash').filter((r) => r && r.collection === 'files' && r.record && typeof r.record.storedPath === 'string');
}

/**
 * 删除文件/目录：移动到应用内回收站（可恢复），不直接抹除。
 * - 拒绝删除根目录本身；拒绝删除符号链接；
 * - 目录递归移入回收站，并在回收记录里记录条目数；UI 层负责二次确认。
 */
export function deletePath(store, rootId, rel) {
  const info = resolveSafePath(store, rootId, rel);
  if (!info.rel) throw validationError('不能删除根目录本身');
  const name = path.posix.basename(info.rel);
  const kind = info.stat.isDirectory() ? 'dir' : info.stat.isFile() ? 'file' : 'other';
  if (kind === 'other') throw validationError('不支持删除特殊文件');
  let entryCount = 0;
  if (kind === 'dir') {
    const countEntries = (dir, depth) => {
      if (depth > 8) return;
      let names = [];
      try { names = fs.readdirSync(dir); } catch { return; }
      for (const n of names) {
        entryCount += 1;
        try { if (fs.lstatSync(path.join(dir, n)).isDirectory()) countEntries(path.join(dir, n), depth + 1); } catch { /* skip */ }
      }
    };
    countEntries(info.abs, 0);
  }
  const trashDir = fileTrashDir(store);
  try { fs.mkdirSync(trashDir, { recursive: true }); } catch (err) { throw wrapFsError(err, '回收站目录'); }
  const now = nowOf(store);
  const trashId = `file-${now.getTime().toString(36)}-${randomUUID().slice(0, 8)}`;
  const storedPath = path.join(trashDir, trashId);
  try {
    if (kind === 'file') fs.renameSync(info.abs, storedPath);
    else {
      try { fs.renameSync(info.abs, storedPath); } catch (err) {
        if (err && err.code === 'EXDEV') { fs.cpSync(info.abs, storedPath, { recursive: true, dereference: false, force: false }); fs.rmSync(info.abs, { recursive: true, force: false }); }
        else throw err;
      }
    }
  } catch (err) { throw wrapFsError(err, info.rel); }
  store.transaction((tx) => tx.put('trash', {
    id: trashId, collection: 'files', originalId: info.rel, title: name,
    record: { kind, rootId: info.root.id, rootPath: info.root.path, rel: info.rel, name, storedPath, size: info.stat.size, entryCount },
    deletedAt: now.toISOString(), createdAt: now.toISOString(), updatedAt: now.toISOString(),
  }));
  return { trashId, name, rel: info.rel, kind, entryCount, recoverable: true };
}

/** 从回收站恢复文件/目录到原位置。原位置已有同名项时拒绝覆盖。 */
export function restoreFilesTrash(store, trashId) {
  const rec = store.find('trash', trashId);
  if (!rec || rec.collection !== 'files' || !rec.record) throw notFound('回收站项目', trashId);
  const meta = rec.record;
  const root = listRoots(store).find((r) => r.id === meta.rootId);
  if (!root) throw validationError(`原根目录已从配置中移除，无法恢复：${rec.title || meta.name}`);
  if (!meta.storedPath || !isContained(fileTrashDir(store), meta.storedPath)) throw validationError('回收站记录损坏：存储位置非法');
  if (!fs.existsSync(meta.storedPath)) throw new AppError(ErrorCodes.IO, `回收站中的文件已丢失：${rec.title || meta.name}`);
  const target = resolveSafePath(store, root.id, meta.rel, { allowMissing: true });
  if (target.exists) throw new AppError(ErrorCodes.CONFLICT, `原位置已存在同名项，无法恢复：${meta.rel}`, { rel: meta.rel });
  const parentRel = meta.rel.includes('/') ? meta.rel.slice(0, meta.rel.lastIndexOf('/')) : '';
  const parent = resolveSafePath(store, root.id, parentRel, { allowMissing: true });
  if (!parent.exists) {
    try { fs.mkdirSync(parent.abs, { recursive: true }); } catch (err) { throw wrapFsError(err, parentRel); }
  }
  try { fs.renameSync(meta.storedPath, target.abs); } catch (err) {
    if (err && err.code === 'EXDEV') { fs.cpSync(meta.storedPath, target.abs, { recursive: true, dereference: false, force: false }); fs.rmSync(meta.storedPath, { recursive: true, force: true }); }
    else throw wrapFsError(err, meta.rel);
  }
  store.transaction((tx) => tx.remove('trash', trashId));
  return { restored: true, rootId: root.id, rel: meta.rel, name: meta.name };
}

/** 彻底清除回收站中的一个文件/目录记录（不可恢复）。 */
export function purgeFilesTrash(store, trashId) {
  const rec = store.find('trash', trashId);
  if (!rec || rec.collection !== 'files' || !rec.record) throw notFound('回收站项目', trashId);
  const stored = rec.record.storedPath;
  if (typeof stored !== 'string' || !isContained(fileTrashDir(store), stored)) throw new AppError(ErrorCodes.PATH_ESCAPE, '回收站记录损坏：存储位置非法');
  try { if (fs.existsSync(stored)) fs.rmSync(stored, { recursive: true, force: true }); } catch (err) { throw wrapFsError(err, rec.title || stored); }
  store.transaction((tx) => tx.remove('trash', trashId));
  return { purged: true, id: trashId };
}

/** 清空回收站中所有文件类记录（不触碰业务数据回收项）。 */
export function emptyFilesTrash(store) {
  const records = listFileTrashRecords(store);
  let purged = 0;
  for (const r of records) { try { purgeFilesTrash(store, r.id); purged += 1; } catch { /* 继续清空其余项 */ } }
  return { purged, remaining: listFileTrashRecords(store).length };
}

// ---------------------------------------------------------------- file search

export function searchFiles(store, query, { limit = 100 } = {}) {
  const q = String(query === null || query === undefined ? '' : query).trim().toLowerCase();
  if (!q) return [];
  const tokens = q.split(/\s+/).filter(Boolean);
  const results = [];
  const roots = listRoots(store);
  let scanned = 0;
  const MAX_SCAN = 20000;
  for (const root of roots) {
    if (results.length >= limit || scanned >= MAX_SCAN) break;
    const stack = [''];
    try {
      while (stack.length && results.length < limit && scanned < MAX_SCAN) {
        const rel = stack.shift();
        let info;
        try { info = resolveSafePath(store, root.id, rel); } catch { continue; }
        let entries;
        try { entries = listDirectory(store, root.id, rel).entries; } catch { continue; }
        for (const e of entries) {
          scanned += 1;
          if (e.kind === 'dir') stack.push(e.rel);
          const hay = e.name.toLowerCase();
          if (tokens.every((t) => hay.includes(t))) {
            results.push({ rootId: root.id, rootName: root.name, rel: e.rel, name: e.name, kind: e.kind, size: e.size, type: e.type });
            if (results.length >= limit) break;
          }
        }
      }
    } catch { /* 单个根目录失败不影响其他根目录 */ }
  }
  return results;
}
