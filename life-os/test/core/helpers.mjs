// 测试共用工具：临时数据目录与清理。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function tmpDir(prefix = 'lifeos-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function tmpHome(t, prefix = 'lifeos-test-') {
  const dir = tmpDir(prefix);
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ } });
  return dir;
}

export function copyDirFiles(from, to, names) {
  fs.mkdirSync(to, { recursive: true });
  for (const n of names) fs.copyFileSync(path.join(from, n), path.join(to, n));
}
