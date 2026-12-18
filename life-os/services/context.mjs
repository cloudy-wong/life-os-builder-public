// 服务上下文：为 TUI/CLI 打开事务型本地存储（core/storage）。数据目录来自 --home 或 DSH_LIFEOS_DATA_DIR / 平台默认。
import path from 'node:path';
import { Store } from '../core/storage/store.mjs';
import { resolveDataDir, resolveConfigDir } from '../core/storage/paths.mjs';
import { loadConfig } from '../core/storage/config.mjs';
import { createLogger } from '../core/storage/logger.mjs';

export function openServices({ home = resolveDataDir(), configDir = resolveConfigDir(), readOnly = false, logger = null } = {}) {
  const warnings = [];
  const config = loadConfig(configDir, { warnings });
  const store = Store.open({ home, readOnly, logger });
  return {
    store,
    home: store.home,
    dataDir: store.home,
    configDir,
    config,
    configWarnings: warnings,
    profileName: path.basename(store.home),
    logger,
    async close() { try { store.close(); } catch (err) { warnings.push({ message: err.message }); } },
  };
}

export { resolveDataDir, resolveConfigDir, createLogger };
