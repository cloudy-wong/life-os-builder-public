// schema 迁移：从 schemaVersion 1（顶层集合数组）升级到 2（collections 容器）。
// 迁移函数必须是纯函数；失败时由 Store 保留迁移前备份并抛 MIGRATION_FAILED。
import { AppError, ErrorCodes } from './errors.mjs';
import {
  APP_VERSION,
  COLLECTIONS,
  CURRENT_SCHEMA_VERSION,
  DEFAULT_SETTINGS,
  normalizeRecord,
  validateDocument,
} from './schema.mjs';

/** v1 → v2：把顶层数组迁入 collections，并为所有记录补齐默认字段。 */
export function migrateV1toV2(doc, now = new Date().toISOString()) {
  if (!doc || typeof doc !== 'object') throw new Error('v1 文档不是对象');
  const collections = {};
  for (const c of COLLECTIONS) {
    let source = [];
    if (Array.isArray(doc[c])) source = doc[c];
    else if (doc.collections && Array.isArray(doc.collections[c])) source = doc.collections[c];
    if (c === 'settings') {
      const raw = Array.isArray(source) && source.length ? source[0] : doc.settings && typeof doc.settings === 'object' ? doc.settings : {};
      const merged = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}), id: 'settings' };
      // 旧版本可能保存了已废弃的主题名或非布尔开关：迁回默认值，避免升级后校验失败。
      if (!['cyberpunk', 'book', 'fashion', 'high-contrast', 'default'].includes(merged.theme)) merged.theme = DEFAULT_SETTINGS.theme;
      if (typeof merged.unicode !== 'boolean') merged.unicode = DEFAULT_SETTINGS.unicode;
      if (typeof merged.color !== 'boolean') merged.color = DEFAULT_SETTINGS.color;
      delete merged.web;
      source = [merged];
    } else if (c === 'meta') {
      const raw = doc.meta && typeof doc.meta === 'object' && !Array.isArray(doc.meta) ? doc.meta : {};
      source = [{ ...raw, id: 'meta', appVersion: APP_VERSION }];
    }
    collections[c] = source.map((rec) => normalizeRecord(c, rec && typeof rec === 'object' ? rec : {}, now));
  }
  return {
    schemaVersion: 2,
    revision: Number.isInteger(doc.revision) ? doc.revision : 0,
    updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : now,
    migratedAt: now,
    fromSchemaVersion: typeof doc.schemaVersion === 'number' ? doc.schemaVersion : 1,
    collections,
  };
}

export const migrations = Object.freeze({
  1: migrateV1toV2,
  2: migrateV2toV3,
  3: migrateV3toV4,
});

/** v2 → v3：目标增加 horizon（短期/长期），时间块增加 taskId（关联任务）；旧记录补默认值。 */
export function migrateV2toV3(doc, now = new Date().toISOString()) {
  if (!doc || typeof doc !== 'object') throw new Error('v2 文档不是对象');
  const collections = {};
  for (const c of COLLECTIONS) {
    const source = doc.collections && Array.isArray(doc.collections[c]) ? doc.collections[c] : [];
    collections[c] = source.map((rec) => normalizeRecord(c, rec && typeof rec === 'object' ? rec : {}, now));
  }
  return {
    schemaVersion: 3,
    revision: Number.isInteger(doc.revision) ? doc.revision : 0,
    updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : now,
    migratedAt: now,
    fromSchemaVersion: 2,
    collections,
  };
}

/** v3 → v4：笔记可关联项目（projectId）、项目可登记文件入口（filePaths），新增草稿集合 drafts。 */
export function migrateV3toV4(doc, now = new Date().toISOString()) {
  if (!doc || typeof doc !== 'object') throw new Error('v3 文档不是对象');
  const collections = {};
  for (const c of COLLECTIONS) {
    const source = doc.collections && Array.isArray(doc.collections[c]) ? doc.collections[c] : [];
    collections[c] = source.map((rec) => normalizeRecord(c, rec && typeof rec === 'object' ? rec : {}, now));
  }
  return {
    schemaVersion: 4,
    revision: Number.isInteger(doc.revision) ? doc.revision : 0,
    updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : now,
    migratedAt: now,
    fromSchemaVersion: 3,
    collections,
  };
}
/**
 * 依次应用迁移。onBeforeStep(version, doc) 在每一步前被调用（用于写迁移前备份）。
 * 任何一步抛错都会包装为 MIGRATION_FAILED，并附带失败前版本与备份路径。
 */
export function runMigrations(doc, { onBeforeStep, now = new Date().toISOString(), logger } = {}) {
  if (!doc || typeof doc !== 'object' || !Number.isInteger(doc.schemaVersion) || doc.schemaVersion < 0) {
    throw new AppError(ErrorCodes.MIGRATION_FAILED, '无法迁移：文档缺少合法的 schemaVersion', { from: doc && doc.schemaVersion });
  }
  if (doc.schemaVersion > CURRENT_SCHEMA_VERSION) {
    throw new AppError(ErrorCodes.UNSUPPORTED_SCHEMA, `schemaVersion ${doc.schemaVersion} 高于本程序支持的 ${CURRENT_SCHEMA_VERSION}`, { schemaVersion: doc.schemaVersion, supported: CURRENT_SCHEMA_VERSION });
  }
  let current = doc;
  let guard = 0;
  while (current.schemaVersion < CURRENT_SCHEMA_VERSION) {
    guard += 1;
    if (guard > 50) throw new AppError(ErrorCodes.MIGRATION_FAILED, '迁移步数超过上限，可能存在循环迁移');
    const from = current.schemaVersion;
    const fn = migrations[from];
    if (typeof fn !== 'function') {
      throw new AppError(ErrorCodes.MIGRATION_FAILED, `缺少从 schemaVersion ${from} 开始的迁移`, { from });
    }
    let backup;
    try {
      backup = onBeforeStep ? onBeforeStep(from, current) : undefined;
    } catch (err) {
      throw new AppError(ErrorCodes.MIGRATION_FAILED, `迁移前备份失败：${err.message}`, { from, backup });
    }
    try {
      const next = fn(current, now);
      next.schemaVersion = from + 1;
      // 迁移过程中逐步校验，保证结果合法。
      validateDocument(next, { forWrite: false });
      current = next;
      if (logger) logger.info('migration.step', { from, to: from + 1, backup });
    } catch (err) {
      throw new AppError(ErrorCodes.MIGRATION_FAILED, `从 schemaVersion ${from} 升级失败：${err.message}`, {
        from,
        backup,
        cause: err.code || err.name,
      });
    }
  }
  // 补齐缺失集合（旧版本可能没有 settings/meta）。
  for (const c of COLLECTIONS) {
    if (!Array.isArray(current.collections[c])) current.collections[c] = [];
  }
  return current;
}
