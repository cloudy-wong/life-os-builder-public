// 文件系统工具：原子写、fsync、路径 containment、校验和、时间戳安全文件名。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AppError, ErrorCodes } from './errors.mjs';

export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function fsyncDirSafe(dir) {
  // Windows 上目录句柄不支持 fsync，失败时静默忽略；POSIX 上尽力 fsync。
  let fd;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch {
    /* ignore */
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

export function fsyncFileSafe(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r+');
    fs.fsyncSync(fd);
  } catch {
    /* ignore */
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

export function uniqueSuffix() {
  return `${process.pid}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

/** 写临时文件 → fsync → rename 覆盖目标；不在原文件上就地写。 */
export function atomicWriteFile(file, data) {
  const dir = path.dirname(file);
  ensureDir(dir);
  const tmp = `${file}.tmp-${uniqueSuffix()}`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeFileSync(fd, typeof data === 'string' ? data : Buffer.from(data));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
    fsyncDirSafe(dir);
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw new AppError(ErrorCodes.IO, `写入文件失败：${file}：${err.message}`, { path: file, cause: err.code });
  }
}

/** 原子写并保留上一版本为 .bak（先写快照再覆盖）。 */
export function atomicWriteWithBackup(file, data) {
  const dir = path.dirname(file);
  ensureDir(dir);
  const tmp = `${file}.tmp-${uniqueSuffix()}`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeFileSync(fd, typeof data === 'string' ? data : Buffer.from(data));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    if (fs.existsSync(file)) {
      const bakTmp = `${file}.bak.tmp-${uniqueSuffix()}`;
      fs.copyFileSync(file, bakTmp);
      fsyncFileSafe(bakTmp);
      fs.renameSync(bakTmp, `${file}.bak`);
    }
    fs.renameSync(tmp, file);
    fsyncDirSafe(dir);
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw new AppError(ErrorCodes.IO, `写入文件失败：${file}：${err.message}`, { path: file, cause: err.code });
  }
}

export function readTextIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new AppError(ErrorCodes.IO, `读取文件失败：${file}：${err.message}`, { path: file, cause: err.code });
  }
}

/** 规范化后校验 target 位于 root 内（不允许逃逸，root 自身是否允许由 allowRoot 控制）。 */
export function resolveContained(root, target, { allowRoot = false } = {}) {
  if (typeof target !== 'string' || target.length === 0) {
    throw new AppError(ErrorCodes.VALIDATION, '路径不能为空');
  }
  if (target.includes('\u0000')) {
    throw new AppError(ErrorCodes.PATH_ESCAPE, '路径包含非法字符', { target });
  }
  const absRoot = path.resolve(root);
  const absTarget = path.resolve(absRoot, target);
  const rel = path.relative(absRoot, absTarget);
  const escapes = rel === '' ? !allowRoot : rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  if (escapes) {
    throw new AppError(ErrorCodes.PATH_ESCAPE, `路径越出允许的根目录：${target}`, { root: absRoot, target });
  }
  return absTarget;
}

export function isContained(root, target) {
  try {
    resolveContained(root, target, { allowRoot: true });
    return true;
  } catch {
    return false;
  }
}

/** 进程是否存活（用于陈旧锁回收）。 */
export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err.code === 'EPERM') return true;
    if (err.code === 'ESRCH') return false;
    return false;
  }
}

/** 把任意标题转成安全的文件名（不含分隔符/控制字符/保留名）。 */
export function safeFileName(name, fallback = 'untitled', maxLen = 80) {
  let base = String(name ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!base || base === '.' || base === '..') base = fallback;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)) base = `_${base}`;
  if (base.length > maxLen) base = base.slice(0, maxLen);
  return base;
}

export function timestampSlug(date = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}-${p(date.getMilliseconds(), 3)}`;
}
