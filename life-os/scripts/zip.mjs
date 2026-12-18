// 零依赖、确定性的 ZIP 读写（STORED 条目）：相同输入总是得到相同字节。
// 时间戳固定为 DOS 1980-01-01 00:00:00（zip 格式的下限），文件名 UTF-8（通用标志位 bit 11）。
import fs from 'node:fs';
import path from 'node:path';

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const DOS_TIME = 0;
const DOS_DATE = 0x0021; // 1980-01-01

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

/** 标准 CRC-32（IEEE 802.3，无符号 32 位）。 */
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 规范化归档路径：只用正斜杠、无前导斜杠、不允许 .. 片段。目录以 / 结尾。 */
export function normalizeArchivePath(p, dir = false) {
  const clean = String(p).replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = clean.split('/').filter((s) => s !== '' && s !== '.');
  if (parts.length === 0 || parts.some((s) => s === '..')) throw new Error(`非法的归档路径：${p}`);
  const joined = parts.join('/');
  return dir && !joined.endsWith('/') ? `${joined}/` : joined;
}

/** 按 zip 规范编码外部属性：高 16 位为 Unix 权限，目录另置 DOS 目录位。 */
function externalAttrs(mode, dir) {
  const unixMode = dir ? (0o040000 | (mode & 0o7777)) : (0o100000 | (mode & 0o7777));
  return ((((unixMode << 16) >>> 0) | (dir ? 0x10 : 0)) >>> 0);
}

/**
 * 生成 ZIP 的 Buffer。
 * entries: [{ path, data?: Buffer|string, dir?: boolean, mode?: number }]，按 path 排序后写入以保证确定性。
 */
export function createZip(entries) {
  const list = entries.map((e) => {
    const dir = Boolean(e.dir);
    const data = dir ? Buffer.alloc(0) : (Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data ?? ''), 'utf8'));
    return {
      path: normalizeArchivePath(e.path, dir), dir, data, size: data.length, crc: crc32(data),
      mode: dir ? 0o755 : (e.mode ?? 0o644),
    };
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  if (list.length > 0xffff) throw new Error('ZIP 条目数超过 65535，需要 ZIP64（本实现不支持）');
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of list) {
    const name = Buffer.from(e.path, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_SIG, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8); // STORED
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(e.crc, 14);
    local.writeUInt32LE(e.size, 18);
    local.writeUInt32LE(e.size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, e.data);
    if (offset > 0xffffffff) throw new Error('ZIP 偏移超过 4GiB（本实现不支持）');

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(CENTRAL_SIG, 0);
    cd.writeUInt16LE(0x0314, 4); // made by: Unix, spec 2.0
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(DOS_TIME, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(e.crc, 16);
    cd.writeUInt32LE(e.size, 20);
    cd.writeUInt32LE(e.size, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30); // extra
    cd.writeUInt16LE(0, 32); // comment
    cd.writeUInt16LE(0, 34); // disk
    cd.writeUInt16LE(0, 36); // internal attrs
    cd.writeUInt32LE(externalAttrs(e.mode, e.dir), 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += local.length + name.length + e.data.length;
  }
  const centralBuf = Buffer.concat(central);
  if (offset > 0xffffffff || centralBuf.length > 0xffffffff) throw new Error('ZIP 超过 4GiB（本实现不支持）');
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(list.length, 8);
  eocd.writeUInt16LE(list.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

/** 读取 ZIP（仅支持本模块写出的 STORED 条目），返回条目摘要列表。 */
export function readZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('不是有效的 ZIP 数据');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP 缺少 EOCD 结束记录');
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > buf.length) throw new Error('ZIP 中央目录越界');
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < total; i += 1) {
    if (buf.readUInt32LE(p) !== CENTRAL_SIG) throw new Error('ZIP 中央目录损坏');
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const extAttrs = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    if (buf.readUInt32LE(localOffset) !== LOCAL_SIG) throw new Error(`ZIP 本地头损坏：${name}`);
    if (method !== 0) throw new Error(`ZIP 条目 ${name} 使用了不支持的压缩方法 ${method}`);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(start, start + size);
    if (data.length !== size || compSize !== size) throw new Error(`ZIP 条目 ${name} 长度不符`);
    if (crc32(data) !== crc) throw new Error(`ZIP 条目 ${name} CRC 校验失败`);
    entries.push({ path: name, dir: name.endsWith('/'), size, crc32: crc, mode: (extAttrs >>> 16) & 0o7777, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (p !== cdOffset + cdSize) throw new Error('ZIP 中央目录长度不符');
  return entries;
}

/** 递归收集目录下的文件与子目录为归档条目（跳过符号链接，避免打包超出目录的内容）。 */
export function collectTree(rootDir, archivePrefix, { skip = () => false, mode = null } = {}) {
  const entries = [];
  const walk = (absDir, relDir) => {
    const names = fs.readdirSync(absDir).sort();
    for (const name of names) {
      const abs = path.join(absDir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      if (skip(rel, abs)) continue;
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        entries.push({ path: `${archivePrefix}/${rel}/`, dir: true, mode: 0o755 });
        walk(abs, rel);
      } else if (st.isFile()) {
        let m = mode;
        if (m === null) m = (name.endsWith('.sh') || `${archivePrefix}/${rel}`.endsWith('/bin/life-os.mjs')) ? 0o755 : 0o644;
        entries.push({ path: `${archivePrefix}/${rel}`, data: fs.readFileSync(abs), mode: m });
      }
    }
  };
  walk(rootDir, '');
  return entries;
}
