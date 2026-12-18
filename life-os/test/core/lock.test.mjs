// 单写者锁：进程内重入、跨进程互斥、陈旧锁回收与只读并发。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Store } from '../../core/storage/store.mjs';
import { ErrorCodes } from '../../core/storage/errors.mjs';
import { isProcessAlive } from '../../core/storage/fsutil.mjs';
import { CURRENT_SCHEMA_VERSION } from '../../core/storage/schema.mjs';
import { tmpHome } from './helpers.mjs';

function readLock(home) {
  return JSON.parse(fs.readFileSync(path.join(home, 'lock'), 'utf8'));
}

function spawnSleeper(ms) {
  return spawn(process.execPath, ['-e', `setTimeout(() => {}, ${ms})`], { stdio: 'ignore', windowsHide: true });
}

function waitExit(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
    child.once('exit', () => resolve());
  });
}

test('同一进程重复打开同一数据目录：第二次抛 LOCKED，不破坏首个实例', (t) => {
  const home = tmpHome(t);
  const first = Store.open({ home });
  t.after(() => { try { first.close(); } catch { /* 已关闭 */ } });
  assert.ok(fs.existsSync(path.join(home, 'lock')));
  assert.equal(readLock(home).pid, process.pid);
  assert.throws(() => Store.open({ home }), (err) => err.code === ErrorCodes.LOCKED);
  // 首个实例仍可正常读写，且关闭后锁被释放、下一次可打开。
  first.transaction((tx) => tx.put('tasks', { title: '仍可用' }));
  first.close();
  assert.equal(fs.existsSync(path.join(home, 'lock')), false);
  const again = Store.open({ home });
  t.after(() => again.close());
  assert.equal(again.list('tasks').length, 1);
});

test('跨进程互斥：另一个存活进程持有锁时拒绝打开；进程退出后接管并清理陈旧锁', async (t) => {
  const home = tmpHome(t);
  const initial = Store.open({ home });
  initial.transaction((tx) => tx.put('tasks', { title: '初始数据' }));
  initial.close();
  const other = spawnSleeper(20000);
  t.after(() => { if (other.exitCode === null) other.kill(); });
  // 等子进程真正运行（Windows 上 spawn 返回时 pid 已分配，进程启动很快）。
  assert.ok(Number.isInteger(other.pid) && other.pid > 0);
  assert.ok(isProcessAlive(other.pid));
  fs.writeFileSync(path.join(home, 'lock'), JSON.stringify({ pid: other.pid, startedAt: new Date().toISOString(), host: 'other', version: '1.0.0' }));
  assert.throws(() => Store.open({ home }), (err) => err.code === ErrorCodes.LOCKED && err.details && err.details.pid === other.pid);
  // 锁文件属于另一个存活进程，失败的打开不得删除它。
  assert.equal(readLock(home).pid, other.pid);
  // 只读模式不抢锁、不写盘，可与写实例并发。
  const ro = Store.open({ home, readOnly: true });
  assert.equal(ro.list('tasks')[0].title, '初始数据');
  assert.throws(() => ro.transaction((tx) => tx.put('tasks', { title: 'x' })), (err) => err.code === ErrorCodes.READ_ONLY);
  ro.close();
  assert.equal(readLock(home).pid, other.pid);
  // 终止持有者 → 锁变成陈旧锁，下一次打开回收并接管。
  other.kill();
  await waitExit(other);
  const second = Store.open({ home });
  t.after(() => second.close());
  assert.equal(readLock(home).pid, process.pid);
  assert.equal(second.list('tasks')[0].title, '初始数据');
});

test('陈旧锁（持有进程已不存在）与无法解析的锁文件可被安全回收', async (t) => {
  const home = tmpHome(t);
  const temp = spawnSleeper(1000);
  await waitExit(temp);
  fs.writeFileSync(path.join(home, 'lock'), JSON.stringify({ pid: temp.pid, startedAt: new Date().toISOString(), host: 'dead', version: '1.0.0' }));
  const s = Store.open({ home });
  assert.equal(readLock(home).pid, process.pid);
  s.close();
  assert.equal(fs.existsSync(path.join(home, 'lock')), false);
  // 空/损坏的锁文件视为陈旧锁（例如上次写入中途断电）。
  fs.writeFileSync(path.join(home, 'lock'), '');
  const s2 = Store.open({ home });
  t.after(() => s2.close());
  assert.equal(readLock(home).pid, process.pid);
});

test('只读模式：不创建锁文件，不写快照/日志/状态目录，写入被拒绝', (t) => {
  const home = tmpHome(t);
  const writer = Store.open({ home });
  writer.transaction((tx) => tx.put('tasks', { title: '只读可见' }));
  writer.close();
  fs.rmSync(path.join(home, 'lock'), { force: true });
  const before = fs.readFileSync(path.join(home, 'data.json'), 'utf8');
  const ro = Store.open({ home, readOnly: true });
  t.after(() => ro.close());
  assert.equal(fs.existsSync(path.join(home, 'lock')), false);
  assert.equal(ro.list('tasks')[0].title, '只读可见');
  assert.throws(() => ro.transaction((tx) => tx.put('tasks', { title: '不应写入' })), (err) => err.code === ErrorCodes.READ_ONLY);
  assert.equal(fs.readFileSync(path.join(home, 'data.json'), 'utf8'), before);
  assert.equal(fs.readFileSync(ro.paths.journal, 'utf8'), '', '只读模式不得改写日志');
});

test('打开失败（快照损坏）时释放已获得的锁，允许修复后重开', (t) => {
  const home = tmpHome(t);
  fs.writeFileSync(path.join(home, 'data.json'), '{"schemaVersion": 2, "broken": ');
  assert.throws(() => Store.open({ home }), (err) => err.code === ErrorCodes.CORRUPT_SNAPSHOT);
  assert.equal(fs.existsSync(path.join(home, 'lock')), false);
  fs.rmSync(path.join(home, 'data.json'));
  const s = Store.open({ home });
  t.after(() => s.close());
  assert.equal(s.schemaVersion, CURRENT_SCHEMA_VERSION);
});
