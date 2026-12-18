// 存储核心：事务提交/回滚、WAL 重放、撕裂尾部、损坏日志隔离、快照损坏与 .bak 恢复、压缩与原子写。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../../core/storage/store.mjs';
import { ErrorCodes } from '../../core/storage/errors.mjs';
import { validateRecord, CURRENT_SCHEMA_VERSION } from '../../core/storage/schema.mjs';
import { atomicWriteFile, atomicWriteWithBackup, safeFileName, resolveContained } from '../../core/storage/fsutil.mjs';
import { tmpHome, copyDirFiles } from './helpers.mjs';

test('新数据目录：初始化默认设置，创建任务后关闭再打开仍然存在', (t) => {
  const home = tmpHome(t);
  let store = Store.open({ home });
  assert.equal(store.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(store.settings().theme, 'cyberpunk');
  const saved = store.transaction((tx) => tx.put('tasks', { title: '买牛奶', priority: 'high' })).result;
  assert.equal(saved.title, '买牛奶');
  assert.equal(saved.status, 'open');
  assert.equal(saved.priority, 'high');
  assert.ok(saved.id);
  assert.equal(store.revision, 1);
  store.close();
  assert.equal(fs.existsSync(path.join(home, 'lock')), false);
  store = Store.open({ home });
  t.after(() => store.close());
  const list = store.list('tasks');
  assert.equal(list.length, 1);
  assert.equal(list[0].title, '买牛奶');
  assert.equal(store.revision, 1);
});

test('事务回滚：回调抛错时不写入日志、不改内存', (t) => {
  const store = Store.open({ home: tmpHome(t) });
  t.after(() => store.close());
  const before = store.revision;
  const journalBefore = fs.existsSync(store.paths.journal) ? fs.readFileSync(store.paths.journal, 'utf8') : '';
  assert.throws(() => store.transaction((tx) => {
    tx.put('tasks', { title: '短暂存在' });
    throw new Error('业务校验失败');
  }), /业务校验失败/);
  assert.equal(store.revision, before);
  assert.equal(store.list('tasks').length, 0);
  const journalAfter = fs.existsSync(store.paths.journal) ? fs.readFileSync(store.paths.journal, 'utf8') : '';
  assert.equal(journalAfter, journalBefore);
  // 失败之后仍可正常提交。
  const ok = store.transaction((tx) => tx.put('tasks', { title: '正常任务' }));
  assert.equal(ok.committed, true);
  assert.equal(store.list('tasks').length, 1);
});

test('提交前校验失败：非法输入抛 VALIDATION 且不产生提交', (t) => {
  const store = Store.open({ home: tmpHome(t) });
  t.after(() => store.close());
  assert.throws(() => store.transaction((tx) => tx.put('tasks', null)), (err) => err.code === ErrorCodes.VALIDATION);
  assert.throws(() => store.transaction((tx) => tx.put('nope', { a: 1 })), (err) => err.code === ErrorCodes.VALIDATION);
  assert.throws(() => store.transaction((tx) => tx.remove('tasks', 'missing')), (err) => err.code === ErrorCodes.NOT_FOUND);
  assert.equal(store.revision, 0);
  // 直接调用 validateRecord 能识别被破坏的字段类型。
  assert.throws(() => validateRecord('tasks', { id: 'x', title: 1, notes: '', status: 'open', priority: 'medium', dueDate: null, tags: [], subtasks: [] }), (err) => err.code === ErrorCodes.VALIDATION);
  // 规范化：非法日期归一为 null，非法状态回退默认值。
  const norm = store.transaction((tx) => tx.put('tasks', { title: '容错', status: 'weird', dueDate: '2026-13-99', priority: 'urgent' })).result;
  assert.equal(norm.status, 'open');
  assert.equal(norm.dueDate, null);
  assert.equal(norm.priority, 'urgent');
});

test('WAL 崩溃恢复：进程未压缩快照即崩溃，新进程打开时从日志重放全部提交', (t) => {
  const home = tmpHome(t);
  const store = Store.open({ home });
  const a = store.transaction((tx) => tx.put('tasks', { title: '第一条' })).result;
  const b = store.transaction((tx) => tx.put('tasks', { title: '第二条' })).result;
  store.transaction((tx) => tx.put('habits', { name: '晨跑', days: ['mon', 'wed'] }));
  // 模拟崩溃：不调用 close/flush，只复制磁盘上的快照 + WAL 到全新目录。
  const crashed = tmpHome(t, 'lifeos-crash-');
  copyDirFiles(home, crashed, ['data.json']);
  copyDirFiles(home, path.join(crashed), ['journal.ndjson']);
  const snapshotRev = JSON.parse(fs.readFileSync(path.join(crashed, 'data.json'), 'utf8')).revision;
  assert.equal(snapshotRev, 0, '快照尚未压缩');
  const replayed = Store.open({ home: crashed });
  t.after(() => replayed.close());
  assert.equal(replayed.revision, 3);
  assert.deepEqual(replayed.list('tasks').map((x) => x.title), [a.title, b.title]);
  assert.equal(replayed.list('habits')[0].name, '晨跑');
  assert.equal(replayed.list('habits')[0].days[0], 'mon');
  // 原存储仍持有锁，关闭它以便清理。
  store.close();
});

test('WAL 撕裂尾部：最后一行不完整时忽略该提交，保留之前的有效记录', (t) => {
  const home = tmpHome(t);
  const store = Store.open({ home });
  store.transaction((tx) => tx.put('tasks', { title: '已提交' }));
  store.close();
  // close 已压缩并清空 WAL；重新打开再提交一条但模拟未完成写入。
  const s2 = Store.open({ home });
  s2.transaction((tx) => tx.put('tasks', { title: '第二条' }));
  const journalFile = s2.paths.journal;
  const validLine = fs.readFileSync(journalFile, 'utf8');
  fs.appendFileSync(journalFile, '{"rev":99,"prevRev":2,"ts":"2026-01-01T00:00:00.000Z","ops":[{"op":"put","collection":"tasks","record":{"id":"x"');
  // 模拟崩溃副本。
  const crashed = tmpHome(t, 'lifeos-torn-');
  copyDirFiles(home, crashed, ['data.json']);
  fs.copyFileSync(journalFile, path.join(crashed, 'journal.ndjson'));
  s2.close();
  const r = Store.open({ home: crashed });
  t.after(() => r.close());
  assert.ok(r.warnings.some((w) => w.code === 'TORN_TAIL'));
  assert.deepEqual(r.list('tasks').map((x) => x.title), ['已提交', '第二条']);
  // 修复后的日志只剩有效行。
  const after = fs.readFileSync(r.paths.journal, 'utf8');
  assert.ok(!after.includes('{"rev":99'));
  assert.equal(after, validLine);
});

test('WAL 中段损坏：保留有效前缀、隔离损坏日志并给出可恢复警告', (t) => {
  const home = tmpHome(t);
  const store = Store.open({ home });
  store.transaction((tx) => tx.put('tasks', { title: '第一条' }));
  store.transaction((tx) => tx.put('tasks', { title: '第二条' }));
  store.transaction((tx) => tx.put('tasks', { title: '第三条' }));
  const lines = fs.readFileSync(store.paths.journal, 'utf8').trim().split('\n');
  assert.equal(lines.length, 3);
  store.close();
  const crashed = tmpHome(t, 'lifeos-corruptwal-');
  // 快照为关闭前状态（含全部 3 条）不适用于本用例；构造 revision 0 空快照副本，再放"有效+损坏+有效"。
  const snap = JSON.parse(fs.readFileSync(path.join(home, 'data.json'), 'utf8'));
  snap.revision = 0;
  snap.collections.tasks = [];
  fs.writeFileSync(path.join(crashed, 'data.json'), JSON.stringify(snap));
  const tampered = [lines[0], '{"rev":2,"prevRev":1,"broken":true}', lines[2]];
  fs.writeFileSync(path.join(crashed, 'journal.ndjson'), `${tampered.join('\n')}\n`);
  const r = Store.open({ home: crashed });
  t.after(() => r.close());
  assert.equal(r.recovery.code, 'CORRUPT_WAL');
  assert.equal(r.recovery.details.applied, 1);
  assert.deepEqual(r.list('tasks').map((x) => x.title), ['第一条']);
  assert.ok(r.recovery.details.quarantine && fs.existsSync(r.recovery.details.quarantine), '损坏日志已隔离');
  assert.ok(r.warnings.some((w) => w.code === 'CORRUPT_WAL'));
  assert.ok(!fs.readFileSync(r.paths.journal, 'utf8').includes('broken'));
  // 隔离文件保留了原始损坏内容以便人工分析。
  assert.ok(fs.readFileSync(r.recovery.details.quarantine, 'utf8').includes('broken'));
});

test('校验和篡改：日志行被改动（校验和不匹配）按损坏处理', (t) => {
  const home = tmpHome(t);
  const s = Store.open({ home });
  s.transaction((tx) => tx.put('tasks', { title: '原始' }));
  const line = fs.readFileSync(s.paths.journal, 'utf8');
  s.close();
  const dir = tmpHome(t, 'lifeos-tamper-');
  const snap = JSON.parse(fs.readFileSync(path.join(home, 'data.json'), 'utf8'));
  snap.revision = 0;
  snap.collections.tasks = [];
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(snap));
  fs.writeFileSync(path.join(dir, 'journal.ndjson'), line.replace('原始', '被改'));
  const r = Store.open({ home: dir });
  t.after(() => r.close());
  assert.ok(r.recovery, '应有恢复信息');
  assert.equal(r.list('tasks').length, 0, '被篡改的记录不得应用');
});

test('快照损坏：打开时抛出可恢复的 CORRUPT_SNAPSHOT 错误而不是崩溃', (t) => {
  const home = tmpHome(t);
  const s = Store.open({ home });
  s.close();
  fs.writeFileSync(path.join(home, 'data.json'), '{ not json');
  assert.throws(() => Store.open({ home }), (err) => err.code === ErrorCodes.CORRUPT_SNAPSHOT && /备份/.test(err.message));
  // 打开失败后锁被释放，可在修复后重新打开。
  assert.equal(fs.existsSync(path.join(home, 'lock')), false);
  fs.writeFileSync(path.join(home, 'data.json'), '{"schemaVersion":2,"revision":0}');
  assert.throws(() => Store.open({ home }), (err) => err.code === ErrorCodes.CORRUPT_SNAPSHOT);
});

test('data.json 缺失但存在 .bak：从 .bak 恢复并给出警告', (t) => {
  const home = tmpHome(t);
  const s = Store.open({ home });
  s.transaction((tx) => tx.put('tasks', { title: '第一版' }));
  s.compact();
  s.transaction((tx) => tx.put('tasks', { title: '第二版' }));
  s.compact();
  s.close();
  assert.ok(fs.existsSync(path.join(home, 'data.json.bak')));
  fs.rmSync(path.join(home, 'data.json'));
  const r = Store.open({ home });
  t.after(() => r.close());
  assert.equal(r.recovery.code, 'RECOVERED_FROM_BAK');
  assert.ok(r.warnings.some((w) => w.code === 'RECOVERED_FROM_BAK'));
  assert.ok(r.list('tasks').some((x) => x.title === '第一版'), '.bak 保留了上一版本数据');
  assert.ok(fs.existsSync(path.join(home, 'data.json')), '恢复后重新落盘快照');
});

test('更高的 schemaVersion：拒绝打开并释放锁（UNSUPPORTED_SCHEMA）', (t) => {
  const home = tmpHome(t);
  const s = Store.open({ home });
  s.close();
  const doc = JSON.parse(fs.readFileSync(path.join(home, 'data.json'), 'utf8'));
  doc.schemaVersion = 99;
  fs.writeFileSync(path.join(home, 'data.json'), JSON.stringify(doc));
  assert.throws(() => Store.open({ home }), (err) => err.code === ErrorCodes.UNSUPPORTED_SCHEMA);
  assert.equal(fs.existsSync(path.join(home, 'lock')), false);
});

test('紧凑化与阈值：达到阈值自动压缩，快照更新后日志清空', (t) => {
  const home = tmpHome(t);
  const store = Store.open({ home, compactThreshold: 3 });
  t.after(() => store.close());
  for (let i = 0; i < 3; i += 1) store.transaction((tx) => tx.put('tasks', { title: `任务 ${i}` }));
  assert.equal(store.revision, 3);
  const snap = JSON.parse(fs.readFileSync(store.paths.snapshot, 'utf8'));
  assert.equal(snap.revision, 3);
  assert.equal(snap.collections.tasks.length, 3);
  assert.equal(store.diagnostics().committedSinceSnapshot, 0);
  assert.equal(fs.readFileSync(store.paths.journal, 'utf8'), '');
});

test('原子写与 .bak：写入失败不破坏旧文件；成功写入保留上一版本', (t) => {
  const home = tmpHome(t);
  const file = path.join(home, 'sample.json');
  atomicWriteFile(file, 'A');
  assert.equal(fs.readFileSync(file, 'utf8'), 'A');
  assert.deepEqual(fs.readdirSync(home).filter((n) => n.includes('.tmp-')), []);
  atomicWriteWithBackup(file, 'B');
  assert.equal(fs.readFileSync(file, 'utf8'), 'B');
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), 'A');
  // 目标是一个目录：写入失败并抛出 AppError(IO)，不留下临时文件。
  const dirAsFile = path.join(home, 'a-directory');
  fs.mkdirSync(dirAsFile);
  assert.throws(() => atomicWriteFile(dirAsFile, 'X'), (err) => err.code === ErrorCodes.IO);
  assert.deepEqual(fs.readdirSync(home).filter((n) => n.startsWith('a-directory.tmp-')), []);
});

test('路径安全与文件名净化：拒绝越出数据根或含控制字符的路径', (t) => {
  const root = tmpHome(t);
  assert.equal(resolveContained(root, 'notes/a.md'), path.join(root, 'notes', 'a.md'));
  assert.throws(() => resolveContained(root, '../escape.md'), (err) => err.code === ErrorCodes.PATH_ESCAPE);
  assert.throws(() => resolveContained(root, 'a/../../escape.md'), (err) => err.code === ErrorCodes.PATH_ESCAPE);
  assert.throws(() => resolveContained(root, path.resolve(root, '..', 'abs.md')), (err) => err.code === ErrorCodes.PATH_ESCAPE);
  assert.throws(() => resolveContained(root, 'bad\u0000name'), (err) => err.code === ErrorCodes.PATH_ESCAPE);
  assert.throws(() => resolveContained(root, root, { allowRoot: false }), (err) => err.code === ErrorCodes.PATH_ESCAPE);
  assert.equal(safeFileName('..', 'fallback'), 'fallback');
  assert.equal(safeFileName('CON'), '_CON');
  assert.equal(safeFileName('a/b:c*d?.txt'), 'a_b_c_d_.txt');
  assert.equal(safeFileName('   '), 'untitled');
});
