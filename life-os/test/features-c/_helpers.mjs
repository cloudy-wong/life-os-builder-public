// features-c 测试共用工具：临时目录、真实时钟 Store 与文件根准备。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../../core/storage/store.mjs';
import { addRoot } from '../../services/files.mjs';

/** 创建在测试结束后自动清理的临时目录。 */
export function tmpDir(t, prefix = 'lifeos-c-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ } });
  return dir;
}

/** 打开真实时钟的 Store（可传 now 覆盖）。 */
export function openStore(t, home, opts = {}) {
  const store = Store.open({ home, ...opts });
  t.after(() => { try { store.close(); } catch { /* 已关闭 */ } });
  return store;
}

/** 在 base 下建一个目录并添加为文件根。返回 {root, rootDir, store}。 */
export function withRoot(t, base, name = 'root', extra = {}) {
  const home = path.join(base, 'home');
  fs.mkdirSync(home, { recursive: true });
  const rootDir = path.join(base, name);
  fs.mkdirSync(rootDir, { recursive: true });
  const store = openStore(t, home, extra);
  const root = addRoot(store, rootDir);
  return { store, root, rootDir, home };
}
