// 零依赖、确定性的 tar 与 tar.gz 写入：ustar 头 + 固定属主/时间，gzip 头 mtime=0、XFL=2、OS=3。
// 相同输入与相同 zlib 版本下总是得到相同字节，便于发布产物复算审计。
import zlib from 'node:zlib';
import { crc32, normalizeArchivePath } from './zip.mjs';

function octal(value, width) {
  const max = 8 ** (width - 1) - 1;
  if (!Number.isFinite(value) || value < 0 || value > max) throw new Error(`tar 数值越界：${value}`);
  return `${Math.floor(value).toString(8).padStart(width - 1, '0')}\0`;
}

function splitName(fullPath) {
  const bytes = Buffer.byteLength(fullPath, 'utf8');
  if (bytes <= 100) return { name: fullPath, prefix: '' };
  // 在斜杠处拆出 prefix（≤155 字节）与 name（≤100 字节）
  const parts = fullPath.split('/');
  for (let i = 1; i < parts.length; i += 1) {
    const prefix = parts.slice(0, i).join('/');
    const name = parts.slice(i).join('/');
    if (Buffer.byteLength(prefix, 'utf8') <= 155 && Buffer.byteLength(name, 'utf8') <= 100) return { name, prefix };
  }
  throw new Error(`tar 路径过长，无法写入 ustar 头：${fullPath}`);
}

function headerFor(entry) {
  const dir = entry.dir;
  const pathName = normalizeArchivePath(entry.path, dir);
  const data = dir ? Buffer.alloc(0) : (Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8'));
  const { name, prefix } = splitName(pathName);
  const h = Buffer.alloc(512);
  Buffer.from(name, 'utf8').copy(h, 0);
  h.write(octal(dir ? 0o755 : (entry.mode ?? 0o644), 8), 100, 'ascii');
  h.write(octal(0, 8), 108, 'ascii'); // uid
  h.write(octal(0, 8), 116, 'ascii'); // gid
  h.write(octal(data.length, 12), 124, 'ascii');
  h.write(octal(0, 12), 136, 'ascii'); // mtime 固定为 epoch
  h.write('        ', 148, 'ascii'); // 校验和字段先填 8 个空格
  h.write(dir ? '5' : '0', 156, 'ascii');
  h.write('ustar\0', 257, 'ascii');
  h.write('00', 263, 'ascii');
  h.write('root', 265, 'ascii');
  h.write('root', 297, 'ascii');
  h.write(octal(0, 8), 329, 'ascii');
  h.write(octal(0, 8), 337, 'ascii');
  if (prefix) Buffer.from(prefix, 'utf8').copy(h, 345);
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += h[i];
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return { header: h, data };
}

/** 生成未压缩 tar。entries: [{ path, data?, dir?, mode? }]。 */
export function createTar(entries) {
  const list = entries.map((e) => ({ ...e, _path: normalizeArchivePath(e.path, Boolean(e.dir)), _dir: Boolean(e.dir) }))
    .sort((a, b) => (a._path < b._path ? -1 : a._path > b._path ? 1 : 0));
  const chunks = [];
  for (const e of list) {
    const { header, data } = headerFor({ path: e._path, data: e.data, dir: e._dir, mode: e.mode });
    chunks.push(header, data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad > 0) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024)); // 两个全零块表示归档结束
  return Buffer.concat(chunks);
}

/** 包装为确定性 gzip（RFC 1952）。 */
export function gzipDeterministic(raw) {
  const body = zlib.deflateRawSync(raw, { level: 9 });
  const head = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0x03]); // mtime=0, XFL=2, OS=Unix
  const tail = Buffer.alloc(8);
  tail.writeUInt32LE(crc32(raw), 0);
  tail.writeUInt32LE(raw.length >>> 0, 4);
  return Buffer.concat([head, body, tail]);
}

/** 生成 tar.gz。 */
export function createTarGz(entries) {
  return gzipDeterministic(createTar(entries));
}

/** 读取未压缩 tar（仅支持 ustar 常规文件/目录/前缀），返回 [{ path, dir, mode, size, data }]。 */
export function readTar(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 1024) throw new Error('不是有效的 tar 数据');
  const entries = [];
  let p = 0;
  const str = (start, len) => {
    const slice = buf.subarray(start, start + len);
    const zero = slice.indexOf(0);
    return slice.subarray(0, zero >= 0 ? zero : slice.length).toString('utf8');
  };
  while (p + 512 <= buf.length) {
    if (buf.subarray(p, p + 512).every((b) => b === 0)) break;
    const magic = str(p + 257, 6);
    if (magic !== 'ustar') throw new Error(`tar 头缺少 ustar 魔数（偏移 ${p}）`);
    const name = str(p, 100);
    const prefix = str(p + 345, 155);
    const size = parseInt(str(p + 124, 12) || '0', 8);
    const mode = parseInt(str(p + 100, 8) || '0', 8);
    const type = String.fromCharCode(buf[p + 156]);
    const full = prefix ? `${prefix}/${name}` : name;
    const isDir = type === '5' || full.endsWith('/');
    const dataStart = p + 512;
    const data = isDir ? Buffer.alloc(0) : buf.subarray(dataStart, dataStart + size);
    if (!isDir && data.length !== size) throw new Error(`tar 条目 ${full} 数据被截断`);
    entries.push({ path: full.replace(/\/$/, ''), dir: isDir, mode, size, data });
    p = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

/** 解压 gzip（校验 CRC 与长度），再解析 tar。 */
export function readTarGz(gz) {
  if (!Buffer.isBuffer(gz) || gz.length < 18 || gz[0] !== 0x1f || gz[1] !== 0x8b) throw new Error('不是有效的 gzip 数据');
  const raw = zlib.gunzipSync(gz);
  const expectedCrc = gz.readUInt32LE(gz.length - 8);
  const expectedLen = gz.readUInt32LE(gz.length - 4);
  if (crc32(raw) !== expectedCrc || (raw.length >>> 0) !== expectedLen) throw new Error('gzip 尾部 CRC/长度校验失败');
  return readTar(raw);
}
