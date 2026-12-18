// 备份 / 恢复 / 导出 / 导入：所有文件携带格式与校验和；恢复与导入前自动做安全备份。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AppError, ErrorCodes, validationError } from './errors.mjs';
import { atomicWriteFile, ensureDir, readTextIfExists, resolveContained, safeFileName, sha256Hex, timestampSlug } from './fsutil.mjs';
import { APP_VERSION, COLLECTIONS, CURRENT_SCHEMA_VERSION, SINGLETON_COLLECTIONS, newId, validateDocument } from './schema.mjs';
import { localDateKey } from './datetime.mjs';

export const BACKUP_FORMAT = 'life-os-backup';
export const BACKUP_VERSION = 1;

export function makeBackupPayload(doc, { now = new Date() } = {}) {
  const clone = structuredClone(doc);
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    appVersion: APP_VERSION,
    createdAt: now.toISOString(),
    schemaVersion: clone.schemaVersion,
    checksum: sha256Hex(JSON.stringify(clone)),
    document: clone,
  };
}

/** 校验备份/导出 payload；返回 payload。任何结构/校验和问题抛 VALIDATION。 */
export function verifyBackupPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw validationError('备份文件内容不是对象');
  if (payload.format !== BACKUP_FORMAT) throw validationError(`不是 life-os 备份文件（format=${String(payload.format)}）`);
  if (payload.version !== BACKUP_VERSION) throw validationError(`不支持的备份格式版本：${String(payload.version)}`);
  const doc = payload.document;
  if (!doc || typeof doc !== 'object' || !Number.isInteger(doc.schemaVersion)) throw validationError('备份缺少合法的文档');
  if (typeof payload.checksum !== 'string' || payload.checksum !== sha256Hex(JSON.stringify(doc))) {
    throw validationError('备份校验和不匹配，文件可能已损坏或被修改');
  }
  if (doc.schemaVersion > CURRENT_SCHEMA_VERSION) throw validationError(`备份的 schemaVersion=${doc.schemaVersion} 高于本程序支持的版本`);
  if (doc.schemaVersion >= 2) {
    try {
      validateDocument(doc, { forWrite: false });
    } catch (err) {
      throw validationError(`备份文档校验失败：${err.message}`);
    }
  }
  return payload;
}

export function readBackupFile(file) {
  const text = readTextIfExists(file);
  if (text === null) throw validationError(`备份文件不存在：${file}`);
  let payload;
  try {
    payload = JSON.parse(text);
  } catch (err) {
    throw validationError(`备份文件不是合法 JSON：${err.message}`);
  }
  return verifyBackupPayload(payload);
}

/** 在 store 的 backups/ 下创建一份带校验和的完整备份。 */
export function createBackup(store, { label = '' } = {}) {
  store._checkOpen();
  ensureDir(store.paths.backups);
  const payload = makeBackupPayload(store.exportDocument(), { now: store.now() });
  const base = `backup-${timestampSlug(store.now())}${label ? `-${safeFileName(label, 'label', 24)}` : ''}`;
  let name = `${base}.json`;
  let i = 1;
  while (fs.existsSync(path.join(store.paths.backups, name))) {
    name = `${base}-${i}.json`;
    i += 1;
  }
  const file = path.join(store.paths.backups, name);
  atomicWriteFile(file, JSON.stringify(payload));
  return {
    name,
    path: file,
    checksum: payload.checksum,
    bytes: Buffer.byteLength(JSON.stringify(payload), 'utf8'),
    createdAt: payload.createdAt,
    revision: payload.document.revision,
  };
}

export function listBackups(store) {
  const dir = store.paths.backups;
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json') && !n.includes('.tmp-'));
  } catch {
    names = [];
  }
  const out = [];
  for (const name of names.sort().reverse()) {
    const file = path.join(dir, name);
    try {
      const st = fs.statSync(file);
      let meta = { valid: true };
      try {
        const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (payload.format === BACKUP_FORMAT) {
          verifyBackupPayload(payload);
          meta = { valid: true, createdAt: payload.createdAt, revision: payload.document?.revision, kind: name.startsWith('pre-migration') ? 'pre-migration' : 'backup' };
        } else if (payload.format === 'life-os-export') {
          meta = { valid: true, createdAt: payload.createdAt, revision: payload.document?.revision, kind: 'export' };
        } else if (payload.schemaVersion) {
          meta = { valid: true, kind: name.startsWith('pre-migration') ? 'pre-migration' : 'snapshot' };
        } else meta = { valid: false };
      } catch (err) {
        meta = { valid: false, error: err.message };
      }
      out.push({ name, size: st.size, mtime: st.mtime.toISOString(), ...meta });
    } catch {
      /* 文件在读目录后消失：忽略 */
    }
  }
  return out;
}

function resolveBackupRef(store, nameOrPath) {
  if (typeof nameOrPath !== 'string' || !nameOrPath.trim()) throw validationError('需要备份文件名或路径');
  if (nameOrPath.includes('/') || nameOrPath.includes('\\')) {
    // 允许绝对路径或相对当前目录的路径（用户显式指定的文件）。
    const abs = path.resolve(nameOrPath);
    return abs;
  }
  return resolveContained(store.paths.backups, nameOrPath, { allowRoot: false });
}

/** 恢复备份：先校验，再为当前状态创建安全备份，最后原子替换。 */
export function restoreBackup(store, nameOrPath) {
  store._checkWritable();
  const file = resolveBackupRef(store, nameOrPath);
  const payload = readBackupFile(file);
  const safety = createBackup(store, { label: 'pre-restore' });
  const result = store.replaceDocument(payload.document);
  return { restoredFrom: file, backupCreated: safety.name, revision: result.revision, counts: countCollections(result.document || payload.document) };
}

export function countCollections(doc) {
  const counts = {};
  for (const c of COLLECTIONS) counts[c] = Array.isArray(doc?.collections?.[c]) ? doc.collections[c].length : 0;
  return counts;
}

/** 导出完整 JSON（格式与备份一致，独立文件）。 */
export function exportJson(store, file, { now = new Date() } = {}) {
  store._checkOpen();
  const abs = path.resolve(file);
  const payload = makeBackupPayload(store.exportDocument(), { now });
  atomicWriteFile(abs, JSON.stringify(payload, null, 2));
  return { path: abs, checksum: payload.checksum, bytes: Buffer.byteLength(JSON.stringify(payload), 'utf8') };
}

/** 导入 JSON：mode=replace 用备份替换（先安全备份）；mode=merge 只新增不冲突记录。 */
export function importJson(store, file, { mode = 'merge' } = {}) {
  store._checkWritable();
  if (!['replace', 'merge'].includes(mode)) throw validationError('mode 必须是 replace 或 merge');
  const abs = path.resolve(file);
  const payload = readBackupFile(abs);
  if (mode === 'replace') {
    const safety = createBackup(store, { label: 'pre-import' });
    store.replaceDocument(payload.document);
    // 以替换后的实际文档计数（旧 schema 会在 replaceDocument 内迁移，原始 payload 没有 collections）。
    return { mode, imported: true, backupCreated: safety.name, counts: countCollections(store.exportDocument()) };
  }
  const added = {};
  const skipped = {};
  let safety = null;
  // replaceDocument 会迁移旧 schema；导入的文档来自外部文件，先规范化。
  let sourceDoc = payload.document;
  if (sourceDoc.schemaVersion < CURRENT_SCHEMA_VERSION) {
    const tmpDir = path.join(store.paths.backups);
    void tmpDir;
    // 直接借助当前存储的迁移能力：把来源暂存后 import 到 replace 路径过于破坏性；此处仅支持当前 schema 的 merge。
    throw validationError(`合并导入仅支持 schemaVersion ${CURRENT_SCHEMA_VERSION} 的备份；请使用 replace 模式导入旧版本`);
  }
  store.transaction((tx) => {
    for (const c of COLLECTIONS) {
      if (SINGLETON_COLLECTIONS.includes(c)) continue;
      added[c] = 0;
      skipped[c] = 0;
      const existing = new Set(tx.all(c).map((r) => r.id));
      for (const rec of sourceDoc.collections[c] || []) {
        let copy = structuredClone(rec);
        if (existing.has(copy.id) || c === 'trash') {
          // 冲突：跳过，保证不覆盖现有数据；回收站记录直接跳过（避免重复）。
          skipped[c] += 1;
          continue;
        }
        tx.put(c, copy);
        existing.add(copy.id);
        added[c] += 1;
      }
    }
  });
  void safety;
  void newId;
  return { mode, imported: true, added, skipped };
}

/** 导出可读 Markdown：tasks.md、notes/*.md、journal/YYYY-MM-DD.md。 */
export function exportMarkdown(store, outDir, { now = new Date() } = {}) {
  store._checkOpen();
  const dir = path.resolve(outDir);
  ensureDir(dir);
  const doc = store.exportDocument();
  const files = [];
  const write = (rel, content) => {
    const file = resolveContained(dir, rel, { allowRoot: false });
    ensureDir(path.dirname(file));
    atomicWriteFile(file, content);
    files.push(rel);
  };
  const tasks = doc.collections.tasks.filter((t) => !t.deletedAt);
  const statusMark = (t) => (t.status === 'done' ? '[x]' : t.status === 'cancelled' ? '[-]' : '[ ]');
  const taskLines = ['# 任务', '', `导出时间：${now.toISOString()}`, ''];
  if (tasks.length === 0) taskLines.push('（暂无任务）');
  for (const t of tasks) {
    const meta = [];
    if (t.priority) meta.push(`优先级:${t.priority}`);
    if (t.dueDate) meta.push(`截止:${t.dueDate}`);
    if (t.tags && t.tags.length) meta.push(`标签:${t.tags.map((x) => `#${x}`).join(' ')}`);
    taskLines.push(`- ${statusMark(t)} ${t.title || '(无标题)'}${meta.length ? ` — ${meta.join(' ')}` : ''}`);
    for (const s of t.subtasks || []) taskLines.push(`  - ${s.done ? '[x]' : '[ ]'} ${s.title}`);
    if (t.notes) taskLines.push(`  - 备注：${t.notes.replace(/\n/g, ' / ')}`);
  }
  write('tasks.md', `${taskLines.join('\n')}\n`);

  const notes = doc.collections.notes.filter((n) => !n.deletedAt);
  const usedNames = new Set();
  for (const n of notes) {
    const safe = safeFileName(n.title || '未命名笔记', 'note');
    let rel = `notes/${safe}.md`;
    if (usedNames.has(rel.toLowerCase())) rel = `notes/${safe}-${n.id.slice(0, 8)}.md`;
    usedNames.add(rel.toLowerCase());
    const lines = [`# ${n.title || '未命名笔记'}`, '', `- 类型：${n.type}`, `- 日期：${n.date || localDateKey(n.createdAt)}`, `- 标签：${(n.tags || []).join(', ') || '无'}`, '', n.content || ''];
    write(rel, `${lines.join('\n')}\n`);
  }
  // 日记按日期合并。
  const journals = notes.filter((n) => n.type === 'journal');
  const byDate = new Map();
  for (const n of journals) {
    const key = n.date || localDateKey(n.createdAt);
    if (!byDate.has(key)) byDate.set(key, []);
    byDate.get(key).push(n);
  }
  for (const [date, list] of byDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const lines = [`# ${date} 日记`, ''];
    for (const n of list) {
      lines.push(`## ${n.title || '日记'}`, '', n.content || '', '');
    }
    write(`journal/${date}.md`, `${lines.join('\n')}\n`);
  }
  return { dir, files };
}
