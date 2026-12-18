// 事务型本地文档存储：快照(data.json) + 追加式校验日志(journal.ndjson) + 单写者锁。
// 提交顺序：校验 → 追加 WAL 并 fsync → 应用到内存 → 按阈值压缩快照。任何崩溃点都可恢复。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { AppError, ErrorCodes, notFound, validationError } from './errors.mjs';
import { atomicWriteFile, atomicWriteWithBackup, ensureDir, isProcessAlive, readTextIfExists, sha256Hex, timestampSlug } from './fsutil.mjs';
import { layout, resolveDataDir } from './paths.mjs';
import {
  APP_VERSION,
  COLLECTIONS,
  CURRENT_SCHEMA_VERSION,
  DEFAULT_SETTINGS,
  SINGLETON_COLLECTIONS,
  createEmptyDocument,
  newId,
  normalizeRecord,
  validateDocument,
  validateRecord,
} from './schema.mjs';
import { runMigrations } from './migrations.mjs';

/** 同进程内尚未关闭的 Store 所占用的数据目录（防止两个实例并发写同一目录）。 */
const activeHomes = new Set();

const MAX_OP_RECORD_ERROR = 200;

function canonicalRecord(rec) {
  return { prevRev: rec.prevRev, rev: rec.rev, ts: rec.ts, ops: rec.ops };
}

export class Store {
  constructor(options = {}) {
    this.home = path.resolve(options.home || resolveDataDir(options));
    this.paths = layout(this.home);
    this.now = typeof options.now === 'function' ? options.now : () => new Date();
    this.compactThreshold = options.compactThreshold ?? 50;
    this.maxJournalBytes = options.maxJournalBytes ?? 1024 * 1024;
    this.readOnly = options.readOnly === true;
    this.logger = options.logger || null;
    this.doc = null;
    this.opened = false;
    this.closed = false;
    this.inTx = false;
    this.listeners = new Set();
    this.warnings = [];
    this.recovery = null;
    this.journalBytes = 0;
    this.committedSinceSnapshot = 0;
    this.migratedFrom = null;
    this.created = false;
    this._lockAcquired = false;
  }

  static open(options = {}) {
    const store = new Store(options);
    store.open();
    return store;
  }

  // ---------------------------------------------------------------- open

  open() {
    if (this.opened) return this;
    ensureDir(this.home);
    ensureDir(this.paths.backups);
    if (!this.readOnly) this._acquireLock();
    try {
      this._load();
      this.opened = true;
      this.closed = false;
    } catch (err) {
      if (!this.readOnly) this._releaseLock();
      throw err;
    }
    return this;
  }

  _acquireLock() {
    if (activeHomes.has(this.home)) {
      throw new AppError(ErrorCodes.LOCKED, `数据目录正在被另一个 life-os 实例使用：${this.home}`, { home: this.home });
    }
    const lockFile = this.paths.lock;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const fd = fs.openSync(lockFile, 'wx');
        try {
          fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: this.now().toISOString(), host: os.hostname(), version: APP_VERSION }));
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        activeHomes.add(this.home);
        this._lockAcquired = true;
        return;
      } catch (err) {
        if (err.code !== 'EEXIST') {
          throw new AppError(ErrorCodes.IO, `无法创建锁文件：${lockFile}：${err.message}`, { path: lockFile });
        }
        let holder = null;
        try {
          holder = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
        } catch {
          holder = null;
        }
        const pid = holder && Number.isInteger(holder.pid) ? holder.pid : null;
        const alive = pid !== null && pid !== process.pid && isProcessAlive(pid);
        if (alive) {
          throw new AppError(ErrorCodes.LOCKED, `数据目录已被进程 ${pid} 占用：${this.home}。请关闭另一实例，或运行 life-os doctor --fix-lock。`, {
            home: this.home,
            pid,
          });
        }
        // 陈旧锁（进程已退出或本进程遗留）：清理后重试一次。
        try {
          fs.rmSync(lockFile, { force: true });
        } catch {
          /* 忽略，重试时会给出明确错误 */
        }
      }
    }
    throw new AppError(ErrorCodes.LOCKED, `无法获取数据目录锁：${this.home}`, { home: this.home });
  }

  _releaseLock() {
    try {
      if (fs.existsSync(this.paths.lock)) {
        let holder = null;
        try {
          holder = JSON.parse(fs.readFileSync(this.paths.lock, 'utf8'));
        } catch {
          holder = null;
        }
        if (!holder || holder.pid === process.pid) fs.rmSync(this.paths.lock, { force: true });
      }
    } catch {
      /* 释放锁失败不覆盖主流程结果 */
    }
    activeHomes.delete(this.home);
    this._lockAcquired = false;
  }

  _load() {
    const nowIso = this.now().toISOString();
    let doc;
    let snapshotExisted = false;
    const raw = readTextIfExists(this.paths.snapshot);
    if (raw === null) {
      const bakRaw = readTextIfExists(this.paths.snapshotBak);
      if (bakRaw !== null) {
        // 快照缺失但存在上一版本 .bak：从 .bak 恢复，并提示。
        doc = this._parseSnapshot(bakRaw, this.paths.snapshotBak);
        this.warnings.push({ code: 'RECOVERED_FROM_BAK', message: 'data.json 缺失，已从 data.json.bak 恢复' });
        this.recovery = { code: 'RECOVERED_FROM_BAK', message: '已从 data.json.bak 恢复快照' };
      } else {
        doc = createEmptyDocument(nowIso);
        this.created = true;
      }
    } else {
      snapshotExisted = true;
      doc = this._parseSnapshot(raw, this.paths.snapshot);
    }

    // schema 版本检查与迁移。
    if (doc.schemaVersion > CURRENT_SCHEMA_VERSION) {
      throw new AppError(
        ErrorCodes.UNSUPPORTED_SCHEMA,
        `数据文件的 schemaVersion=${doc.schemaVersion} 高于本程序支持的 ${CURRENT_SCHEMA_VERSION}，请升级 life-os 后再打开。`,
        { schemaVersion: doc.schemaVersion, supported: CURRENT_SCHEMA_VERSION },
      );
    }
    if (doc.schemaVersion < CURRENT_SCHEMA_VERSION) {
      const from = doc.schemaVersion;
      const migrated = runMigrations(doc, {
        now: nowIso,
        logger: this.logger,
        onBeforeStep: (version, current) => {
          const name = `pre-migration-v${version}-${timestampSlug(this.now())}.json`;
          const file = path.join(this.paths.backups, name);
          atomicWriteFile(file, JSON.stringify(current));
          return `backups/${name}`;
        },
      });
      migrated.migratedFrom = from;
      doc = migrated;
      this.migratedFrom = from;
    }

    // 补齐缺失的集合/单例（旧数据容错）。
    if (!doc.collections) doc.collections = {};
    for (const c of COLLECTIONS) {
      if (!Array.isArray(doc.collections[c])) doc.collections[c] = [];
    }
    if (doc.collections.settings.length === 0) {
      doc.collections.settings.push(normalizeRecord('settings', { id: 'settings', ...DEFAULT_SETTINGS }, nowIso));
    }
    if (doc.collections.meta.length === 0) {
      doc.collections.meta.push(normalizeRecord('meta', { id: 'meta', appVersion: APP_VERSION }, nowIso));
    }
    validateDocument(doc, { forWrite: false });
    if (!Number.isInteger(doc.revision) || doc.revision < 0) doc.revision = 0;
    if (typeof doc.updatedAt !== 'string') doc.updatedAt = nowIso;

    this.doc = doc;
    this.snapshotRevision = doc.revision;

    // 新文档/迁移/从 .bak 恢复：立刻落盘一份新快照。
    const needInitialWrite = this.created || this.migratedFrom !== null || (this.recovery && this.recovery.code === 'RECOVERED_FROM_BAK');
    if (needInitialWrite && !this.readOnly) {
      const text = JSON.stringify(doc);
      if (snapshotExisted || fs.existsSync(this.paths.snapshot)) atomicWriteWithBackup(this.paths.snapshot, text);
      else atomicWriteFile(this.paths.snapshot, text);
      this.committedSinceSnapshot = 0;
    }

    this._replayJournal();
  }

  _parseSnapshot(text, file) {
    let doc;
    try {
      doc = JSON.parse(text);
    } catch (err) {
      throw new AppError(
        ErrorCodes.CORRUPT_SNAPSHOT,
        `数据快照损坏，无法解析：${file}。请从 backups/ 或 data.json.bak 恢复（life-os restore --file <备份> 或手动复制）。`,
        { path: file, cause: err.message },
      );
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !Number.isInteger(doc.schemaVersion)) {
      throw new AppError(ErrorCodes.CORRUPT_SNAPSHOT, `数据快照结构非法：${file}。请从 backups/ 恢复。`, { path: file });
    }
    if (doc.schemaVersion >= 2) {
      try {
        validateDocument(doc, { forWrite: false });
      } catch (err) {
        throw new AppError(ErrorCodes.CORRUPT_SNAPSHOT, `数据快照校验失败：${err.message}。请从 backups/ 恢复。`, { path: file });
      }
    } else if (!doc || typeof doc !== 'object') {
      throw new AppError(ErrorCodes.CORRUPT_SNAPSHOT, `数据快照结构非法：${file}`, { path: file });
    }
    return doc;
  }

  _replayJournal() {
    const journalText = readTextIfExists(this.paths.journal);
    this.journalBytes = 0;
    if (journalText === null || journalText.length === 0) return;
    const rawLines = journalText.split('\n');
    const hadTrailingNewline = rawLines.length > 0 && rawLines[rawLines.length - 1] === '';
    const lines = hadTrailingNewline ? rawLines.slice(0, -1) : rawLines;
    const validLines = [];
    let corrupt = false;
    let tornTail = false;
    let stale = false;
    let applied = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim() === '') continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        if (i === lines.length - 1) tornTail = true;
        else corrupt = true;
        break;
      }
      if (!rec || !Number.isInteger(rec.rev) || !Number.isInteger(rec.prevRev) || !Array.isArray(rec.ops) || typeof rec.ts !== 'string') {
        if (i === lines.length - 1) tornTail = true;
        else corrupt = true;
        break;
      }
      if (rec.checksum !== sha256Hex(JSON.stringify(canonicalRecord(rec)))) {
        corrupt = true;
        break;
      }
      if (rec.rev <= this.doc.revision) {
        stale = true;
        continue;
      }
      if (rec.prevRev !== this.doc.revision || rec.rev !== this.doc.revision + 1) {
        corrupt = true;
        break;
      }
      try {
        // 先在副本上应用，成功后才改变内存状态，避免半应用。
        const probe = structuredClone(this.doc);
        applyOpsToDoc(probe, rec.ops);
        probe.revision = rec.rev;
        probe.updatedAt = rec.ts;
        this.doc = probe;
      } catch {
        corrupt = true;
        break;
      }
      validLines.push(line);
      applied += 1;
    }

    const validText = validLines.length ? `${validLines.join('\n')}\n` : '';
    if (corrupt) {
      let quarantine = null;
      try {
        quarantine = path.join(this.home, `journal.corrupt-${timestampSlug(this.now())}.ndjson`);
        fs.copyFileSync(this.paths.journal, quarantine);
      } catch {
        quarantine = null;
      }
      this.recovery = {
        code: 'CORRUPT_WAL',
        message: `事务日志在有效前缀之后损坏，已保留 ${applied} 条有效提交并将损坏部分隔离。`,
        details: { quarantine, applied, validLines: validLines.length },
      };
      this.warnings.push({ code: 'CORRUPT_WAL', message: this.recovery.message, quarantine });
      if (this.logger) this.logger.warn('wal.corrupt', { quarantine, applied });
    } else if (tornTail) {
      this.warnings.push({ code: 'TORN_TAIL', message: '事务日志末尾存在未完成写入，已忽略该尾部（提交未完成，数据未损坏）。' });
      if (this.logger) this.logger.warn('wal.torn-tail', { applied });
    }

    if (!this.readOnly) {
      if (corrupt || tornTail || stale) {
        // 仅保留有效且仍然需要的记录，其他内容已隔离或忽略。
        atomicWriteFile(this.paths.journal, validText);
      }
    }
    this.journalBytes = Buffer.byteLength(validText, 'utf8');
    this.snapshotRevision = this.doc.revision - applied;
    if (this.snapshotRevision < 0) this.snapshotRevision = 0;
    this.committedSinceSnapshot = applied;
  }

  // ---------------------------------------------------------------- writes

  _checkOpen() {
    if (!this.opened || this.closed || !this.doc) throw new AppError(ErrorCodes.IO, '存储已关闭', { home: this.home });
  }

  _checkWritable() {
    this._checkOpen();
    if (this.readOnly) throw new AppError(ErrorCodes.READ_ONLY, '只读模式，禁止写入');
  }

  transaction(fn) {
    this._checkWritable();
    if (typeof fn !== 'function') throw validationError('transaction 需要一个函数');
    if (this.inTx) throw new AppError(ErrorCodes.NESTED_TX, '不支持嵌套事务');
    this.inTx = true;
    try {
      const staged = new Map(); // collection -> Map(id -> {deleted, record})
      const ops = [];
      const doc = this.doc;
      const collectionOf = (c) => {
        if (!COLLECTIONS.includes(c)) throw validationError(`未知集合：${c}`, { collection: c });
        return doc.collections[c];
      };
      const clone = (rec) => (rec === undefined ? undefined : structuredClone(rec));
      const tx = {
        get: (collection, id) => {
          collectionOf(collection);
          const m = staged.get(collection);
          if (m && m.has(id)) {
            const e = m.get(id);
            return e.deleted ? undefined : clone(e.record);
          }
          return clone(doc.collections[collection].find((r) => r.id === id));
        },
        all: (collection) => {
          const base = collectionOf(collection);
          const m = staged.get(collection);
          if (!m || m.size === 0) return base.map((r) => clone(r));
          const out = [];
          const seen = new Set();
          for (const r of base) {
            if (m.has(r.id)) {
              seen.add(r.id);
              const e = m.get(r.id);
              if (!e.deleted) out.push(clone(e.record));
            } else out.push(clone(r));
          }
          for (const [id, e] of m) {
            if (!seen.has(id) && !e.deleted) out.push(clone(e.record));
          }
          return out;
        },
        put: (collection, input) => {
          collectionOf(collection);
          if (!input || typeof input !== 'object') throw validationError('记录必须是对象');
          let id = input.id;
          if (SINGLETON_COLLECTIONS.includes(collection)) id = SINGLETON_COLLECTIONS.includes(collection) ? collection : id;
          if (!id) id = newId();
          let prev;
          const m = staged.get(collection);
          if (m && m.has(id)) {
            const e = m.get(id);
            prev = e.deleted ? undefined : e.record;
          } else {
            prev = doc.collections[collection].find((r) => r.id === id);
          }
          const nowIso = this.now().toISOString();
          // 已存在记录保留 createdAt；更新 updatedAt 由存储统一写入。
          const mergedInput = {
            ...input,
            id,
            createdAt: input.createdAt || (prev ? prev.createdAt : nowIso),
            updatedAt: nowIso,
          };
          const rec = normalizeRecord(collection, mergedInput, nowIso);
          validateRecord(collection, rec);
          if (!staged.has(collection)) staged.set(collection, new Map());
          staged.get(collection).set(id, { deleted: false, record: rec });
          ops.push({ op: 'put', collection, record: rec });
          return clone(rec);
        },
        remove: (collection, id) => {
          collectionOf(collection);
          if (SINGLETON_COLLECTIONS.includes(collection)) throw validationError(`单例集合 ${collection} 不允许删除`);
          const existing = tx.get(collection, id);
          if (!existing) throw notFound(collection, id);
          if (!staged.has(collection)) staged.set(collection, new Map());
          staged.get(collection).set(id, { deleted: true });
          ops.push({ op: 'remove', collection, id });
          return true;
        },
      };
      const result = fn(tx);
      if (ops.length === 0) {
        return { result, committed: false, revision: doc.revision };
      }
      const ts = this.now().toISOString();
      const prevRev = doc.revision;
      const rev = prevRev + 1;
      const canonical = { prevRev, rev, ts, ops };
      const checksum = sha256Hex(JSON.stringify(canonical));
      const line = `${JSON.stringify({ ...canonical, checksum })}\n`;
      this._appendJournal(line);
      // WAL 已持久化：应用到内存。
      for (const op of ops) applyOp(doc, op);
      doc.revision = rev;
      doc.updatedAt = ts;
      this.committedSinceSnapshot += 1;
      const event = { type: 'commit', revision: rev, ts, ops: ops.map((o) => (o.op === 'put' ? { op: 'put', collection: o.collection, id: o.record.id } : o)) };
      this._notify(event);
      this._maybeCompact();
      return { result, committed: true, revision: rev, ops };
    } finally {
      this.inTx = false;
    }
  }

  _appendJournal(line) {
    const bytes = Buffer.byteLength(line, 'utf8');
    let fd;
    try {
      fd = fs.openSync(this.paths.journal, 'a');
      fs.writeSync(fd, line);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
    } catch (err) {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          /* ignore */
        }
      }
      throw new AppError(ErrorCodes.IO, `写入事务日志失败：${err.message}`, { path: this.paths.journal, cause: err.code });
    }
    this.journalBytes += bytes;
  }

  _maybeCompact() {
    const overCount = this.compactThreshold > 0 && this.committedSinceSnapshot >= this.compactThreshold;
    const overBytes = this.maxJournalBytes > 0 && this.journalBytes >= this.maxJournalBytes;
    if (!overCount && !overBytes) return;
    try {
      this.compact();
    } catch (err) {
      // 提交已经持久化在 WAL 中；压缩失败只记录，不回滚事务。
      this.warnings.push({ code: 'COMPACT_FAILED', message: err.message });
      if (this.logger) this.logger.error('store.compact-failed', { message: err.message });
    }
  }

  /** 把内存文档原子写成新快照，然后清空 WAL。 */
  compact() {
    this._checkOpen();
    if (this.readOnly) return { skipped: true, revision: this.doc.revision };
    const text = JSON.stringify(this.doc);
    atomicWriteWithBackup(this.paths.snapshot, text);
    atomicWriteFile(this.paths.journal, '');
    this.journalBytes = 0;
    this.committedSinceSnapshot = 0;
    this.snapshotRevision = this.doc.revision;
    this._notify({ type: 'snapshot', revision: this.doc.revision });
    return { skipped: false, revision: this.doc.revision, bytes: Buffer.byteLength(text, 'utf8') };
  }

  flush() {
    this._checkOpen();
    if (this.readOnly) return { skipped: true, revision: this.doc.revision };
    if (this.committedSinceSnapshot === 0 && fs.existsSync(this.paths.snapshot) && this.journalBytes === 0) {
      return { skipped: true, revision: this.doc.revision };
    }
    return this.compact();
  }

  /** 用一份经过校验的完整文档替换当前状态（用于恢复备份 / 导入 replace）。 */
  replaceDocument(newDoc) {
    this._checkWritable();
    if (this.inTx) throw new AppError(ErrorCodes.NESTED_TX, '事务进行中不能替换文档');
    let doc = structuredClone(newDoc);
    if (!doc || typeof doc !== 'object' || !Number.isInteger(doc.schemaVersion)) throw validationError('文档结构非法');
    if (doc.schemaVersion > CURRENT_SCHEMA_VERSION) {
      throw new AppError(ErrorCodes.UNSUPPORTED_SCHEMA, `schemaVersion ${doc.schemaVersion} 高于本程序支持的版本`);
    }
    if (doc.schemaVersion < CURRENT_SCHEMA_VERSION) {
      doc = runMigrations(doc, {
        now: this.now().toISOString(),
        onBeforeStep: (version, current) => {
          const name = `pre-migration-v${version}-${timestampSlug(this.now())}.json`;
          atomicWriteFile(path.join(this.paths.backups, name), JSON.stringify(current));
          return `backups/${name}`;
        },
      });
    }
    for (const c of COLLECTIONS) {
      if (!Array.isArray(doc.collections[c])) doc.collections[c] = [];
    }
    if (doc.collections.settings.length === 0) doc.collections.settings.push(normalizeRecord('settings', { id: 'settings', ...DEFAULT_SETTINGS }, this.now().toISOString()));
    if (doc.collections.meta.length === 0) doc.collections.meta.push(normalizeRecord('meta', { id: 'meta' }, this.now().toISOString()));
    if (!Number.isInteger(doc.revision) || doc.revision < 0) doc.revision = 0;
    if (typeof doc.updatedAt !== 'string') doc.updatedAt = this.now().toISOString();
    validateDocument(doc, { forWrite: false });
    atomicWriteWithBackup(this.paths.snapshot, JSON.stringify(doc));
    atomicWriteFile(this.paths.journal, '');
    this.doc = doc;
    this.journalBytes = 0;
    this.committedSinceSnapshot = 0;
    this.snapshotRevision = doc.revision;
    this._notify({ type: 'replace', revision: doc.revision });
    return { revision: doc.revision };
  }

  close() {
    if (!this.opened || this.closed) return;
    let failure = null;
    try {
      if (!this.readOnly) this.flush();
    } catch (err) {
      failure = err;
    } finally {
      this.closed = true;
      if (!this.readOnly) this._releaseLock();
      this._notify({ type: 'close' });
      this.listeners.clear();
    }
    if (failure) throw failure;
  }

  // ---------------------------------------------------------------- reads & misc

  /** 返回集合数组引用（只读视图缓存用；不要修改返回值，写入必须走 transaction）。 */
  list(collection) {
    this._checkOpen();
    if (!COLLECTIONS.includes(collection)) throw validationError(`未知集合：${collection}`, { collection });
    return this.doc.collections[collection];
  }

  find(collection, id) {
    this._checkOpen();
    return this.list(collection).find((r) => r.id === id);
  }

  get revision() {
    return this.doc ? this.doc.revision : 0;
  }

  get schemaVersion() {
    return this.doc ? this.doc.schemaVersion : null;
  }

  settings() {
    this._checkOpen();
    return this.doc.collections.settings[0];
  }

  updateSettings(patch) {
    return this.transaction((tx) => tx.put('settings', { ...tx.get('settings', 'settings'), ...patch }));
  }

  exportDocument() {
    this._checkOpen();
    return structuredClone(this.doc);
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify(event) {
    for (const fn of [...this.listeners]) {
      try {
        fn(event);
      } catch (err) {
        if (this.logger) this.logger.warn('store.listener-error', { message: err.message });
      }
    }
  }

  /** 诊断信息：供 CLI doctor 使用。 */
  diagnostics() {
    this._checkOpen();
    const counts = {};
    for (const c of COLLECTIONS) counts[c] = this.doc.collections[c].length;
    return {
      home: this.home,
      paths: this.paths,
      schemaVersion: this.doc.schemaVersion,
      revision: this.doc.revision,
      snapshotRevision: this.snapshotRevision,
      journalBytes: this.journalBytes,
      committedSinceSnapshot: this.committedSinceSnapshot,
      counts,
      warnings: this.warnings,
      recovery: this.recovery,
      migratedFrom: this.migratedFrom,
      updatedAt: this.doc.updatedAt,
    };
  }
}

function applyOp(doc, op) {
  if (!op || typeof op !== 'object') throw validationError('非法操作');
  const list = doc.collections[op.collection];
  if (!Array.isArray(list)) throw validationError(`未知集合：${op.collection}`);
  if (op.op === 'put') {
    validateRecord(op.collection, op.record);
    const idx = list.findIndex((r) => r.id === op.record.id);
    if (idx >= 0) list[idx] = op.record;
    else list.push(op.record);
    return;
  }
  if (op.op === 'remove') {
    const idx = list.findIndex((r) => r.id === op.id);
    if (idx >= 0) list.splice(idx, 1);
    return;
  }
  throw validationError(`未知操作：${op.op}`);
}

function applyOpsToDoc(doc, ops) {
  for (const op of ops) {
    if (op.op === 'put' && op.record && typeof op.record.id === 'string') {
      const copy = op.record;
      if (copy.id.length > MAX_OP_RECORD_ERROR) throw validationError('id 过长');
    }
    applyOp(doc, op);
  }
}
