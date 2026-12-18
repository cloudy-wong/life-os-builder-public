// 平台数据/配置/状态目录解析。显式 LIFE_OS_HOME 优先；各平台规则见 docs。
import path from 'node:path';
import os from 'node:os';

export function resolveDataDir({ env = process.env, platform = process.platform } = {}) {
  if (env.LIFE_OS_HOME && env.LIFE_OS_HOME.trim()) return path.resolve(env.LIFE_OS_HOME);
  const home = env.HOME || env.USERPROFILE || os.homedir();
  if (platform === 'win32') {
    const base = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(base, 'life-os');
  }
  const base = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return path.join(base, 'life-os');
}

export function resolveConfigDir({ env = process.env, platform = process.platform } = {}) {
  if (env.LIFE_OS_CONFIG_DIR && env.LIFE_OS_CONFIG_DIR.trim()) return path.resolve(env.LIFE_OS_CONFIG_DIR);
  const home = env.HOME || env.USERPROFILE || os.homedir();
  if (platform === 'win32') {
    const base = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(base, 'life-os');
  }
  const base = env.XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(base, 'life-os');
}

export function resolveStateDir({ env = process.env, platform = process.platform } = {}) {
  if (env.LIFE_OS_STATE_DIR && env.LIFE_OS_STATE_DIR.trim()) return path.resolve(env.LIFE_OS_STATE_DIR);
  const home = env.HOME || env.USERPROFILE || os.homedir();
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || env.APPDATA || path.join(home, 'AppData', 'Local');
    return path.join(base, 'life-os');
  }
  const base = env.XDG_STATE_HOME || path.join(home, '.local', 'state');
  return path.join(base, 'life-os');
}

/** 数据目录内的相对布局。 */
export function layout(dataDir) {
  const home = path.resolve(dataDir);
  return {
    home,
    snapshot: path.join(home, 'data.json'),
    snapshotBak: path.join(home, 'data.json.bak'),
    journal: path.join(home, 'journal.ndjson'),
    lock: path.join(home, 'lock'),
    backups: path.join(home, 'backups'),
    files: path.join(home, 'files'),
    extensions: path.join(home, 'extensions'),
    exports: path.join(home, 'exports'),
  };
}
