// 备份/恢复/导出/导入：校验和、恢复前安全备份、篡改拒绝、merge/replace 语义、Markdown 导出、旧版本导入。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../../core/storage/store.mjs';
import { ErrorCodes } from '../../core/storage/errors.mjs';
import {
  BACKUP_FORMAT, BACKUP_VERSION, makeBackupPayload, verifyBackupPayload, readBackupFile,
  createBackup, listBackups, restoreBackup, exportJson, importJson, exportMarkdown, countCollections,
} from '../../core/storage/backup.mjs';
import { CURRENT_SCHEMA_VERSION } from '../../core/storage/schema.mjs';
import { tmpHome, tmpDir } from './helpers.mjs';

test('createBackup：生成带格式/版本/校验和的完整快照，文件名唯一，listBackups 识别有效备份', (t) => {
  const home = tmpHome(t);
  const fixed = () => new Date('2026-12-17T08:30:00.250Z');
  const store = Store.open({ home, now: fixed });
  t.after(() => store.close());
  store.transaction((tx) => tx.put('tasks', { title: '备份我' }));
  const b1 = createBackup(store, { label: '手动 备份' });
  assert.match(b1.name, /^backup-20261217-163000-250-手动 备份\.json$/);
  assert.equal(b1.revision, 1);
  const payload = JSON.parse(fs.readFileSync(b1.path, 'utf8'));
  assert.equal(payload.format, BACKUP_FORMAT);
  assert.equal(payload.version, BACKUP_VERSION);
  assert.equal(payload.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(payload.document.collections.tasks[0].title, '备份我');
  assert.equal(verifyBackupPayload(payload), payload);
  assert.equal(b1.checksum, payload.checksum);
  // 同一毫秒内再次创建：自动加序号，不覆盖前一份。
  const b2 = createBackup(store, { label: '手动 备份' });
  assert.notEqual(b2.name, b1.name);
  assert.ok(fs.existsSync(b1.path) && fs.existsSync(b2.path));
  // 不带标签。
  const b3 = createBackup(store);
  assert.match(b3.name, /^backup-\d{8}-\d{6}-\d{3}\.json$/);
  const listed = listBackups(store);
  assert.equal(listed.length, 3);
  assert.ok(listed.every((b) => b.valid === true && b.revision === 1 && b.kind === 'backup'));
  assert.deepEqual(countCollections(payload.document).tasks, 1);
});

test('restoreBackup：恢复到备份时状态，恢复前自动为当前状态创建 pre-restore 安全备份', (t) => {
  const store = Store.open({ home: tmpHome(t) });
  t.after(() => store.close());
  const a = store.transaction((tx) => tx.put('tasks', { title: '备份时已有' })).result;
  const backup = createBackup(store, { label: '检查点' });
  const b = store.transaction((tx) => tx.put('tasks', { title: '备份之后新增' })).result;
  store.transaction((tx) => tx.remove('tasks', a.id));
  assert.deepEqual(store.list('tasks').map((x) => x.title), ['备份之后新增']);
  const res = restoreBackup(store, backup.name);
  assert.match(res.backupCreated, /pre-restore/);
  assert.equal(res.revision, backup.revision);
  assert.deepEqual(store.list('tasks').map((x) => x.title), ['备份时已有']);
  assert.equal(store.find('tasks', a.id).title, '备份时已有');
  assert.equal(store.find('tasks', b.id), undefined);
  // 安全备份保存了恢复前的状态。
  const safety = JSON.parse(fs.readFileSync(path.join(store.paths.backups, res.backupCreated), 'utf8'));
  assert.deepEqual(safety.document.collections.tasks.map((x) => x.title), ['备份之后新增']);
  // 磁盘快照与内存一致，重开仍为恢复后的状态。
  const onDisk = JSON.parse(fs.readFileSync(store.paths.snapshot, 'utf8'));
  assert.equal(onDisk.collections.tasks.length, 1);
  assert.equal(onDisk.collections.tasks[0].title, '备份时已有');
});

test('verifyBackupPayload/restoreBackup：篡改内容、错误格式、缺失文件都被拒绝，当前数据不受影响', (t) => {
  const store = Store.open({ home: tmpHome(t) });
  t.after(() => store.close());
  store.transaction((tx) => tx.put('tasks', { title: '当前状态' }));
  const backup = createBackup(store);
  const raw = JSON.parse(fs.readFileSync(backup.path, 'utf8'));
  raw.document.collections.tasks[0].title = '被篡改的标题';
  assert.throws(() => verifyBackupPayload(raw), (err) => err.code === ErrorCodes.VALIDATION && /校验和不匹配/.test(err.message));
  assert.throws(() => verifyBackupPayload({ ...raw, format: 'other' }), (err) => /不是 life-os 备份文件/.test(err.message));
  assert.throws(() => verifyBackupPayload({ ...raw, version: 99 }), (err) => /不支持的备份格式版本/.test(err.message));
  const tamperedFile = path.join(tmpDir(), 'tampered.json');
  fs.writeFileSync(tamperedFile, JSON.stringify(raw));
  assert.throws(() => readBackupFile(tamperedFile), (err) => err.code === ErrorCodes.VALIDATION);
  const before = JSON.stringify(store.exportDocument());
  assert.throws(() => restoreBackup(store, tamperedFile), (err) => err.code === ErrorCodes.VALIDATION);
  assert.equal(JSON.stringify(store.exportDocument()), before, '失败恢复不得改变当前状态');
  assert.throws(() => readBackupFile(path.join(tmpDir(), 'missing.json')), (err) => /备份文件不存在/.test(err.message));
  assert.throws(() => readBackupFile(path.join(tmpHome(t), 'bad.json')), /备份文件不存在/);
  // 不是 JSON 的文件。
  const badJson = path.join(tmpDir(), 'bad.json');
  fs.writeFileSync(badJson, '{oops');
  assert.throws(() => readBackupFile(badJson), /不是合法 JSON/);
  // 路径/名称为空。
  assert.throws(() => restoreBackup(store, ''), (err) => err.code === ErrorCodes.VALIDATION);
});

test('exportJson + importJson(merge)：新增不冲突记录、跳过同 id 冲突、保留回收站以外的集合', (t) => {
  const a = Store.open({ home: tmpHome(t) });
  const b = Store.open({ home: tmpHome(t) });
  t.after(() => { a.close(); b.close(); });
  a.transaction((tx) => { tx.put('tasks', { id: 'shared-task', title: 'A 的版本' }); tx.put('tasks', { id: 'only-a', title: '只在 A' }); tx.put('notes', { title: 'A 笔记', content: 'a' }); });
  b.transaction((tx) => { tx.put('tasks', { id: 'shared-task', title: 'B 的版本' }); tx.put('tasks', { id: 'only-b', title: '只在 B' }); tx.put('notes', { title: 'B 笔记', content: 'b' }); });
  const exportFile = path.join(tmpDir(), 'export-b.json');
  const info = exportJson(b, exportFile);
  assert.equal(info.path, exportFile);
  assert.ok(fs.existsSync(exportFile));
  const res = importJson(a, exportFile, { mode: 'merge' });
  assert.equal(res.mode, 'merge');
  assert.equal(res.imported, true);
  assert.equal(res.added.tasks, 1);
  assert.equal(res.skipped.tasks, 1);
  assert.equal(res.added.notes, 1);
  assert.equal(a.find('tasks', 'shared-task').title, 'A 的版本', '冲突时保留现有记录');
  assert.equal(a.find('tasks', 'only-b').title, '只在 B');
  assert.equal(a.list('notes').length, 2);
  // 再次导入同一文件：幂等（全部跳过）。
  const again = importJson(a, exportFile, { mode: 'merge' });
  assert.equal(again.added.tasks, 0);
  assert.equal(again.skipped.tasks, 2);
  assert.equal(a.list('tasks').length, 3);
  // 非法 mode。
  assert.throws(() => importJson(a, exportFile, { mode: 'bogus' }), (err) => err.code === ErrorCodes.VALIDATION);
});

test('importJson(replace)：替换当前状态并先创建 pre-import 安全备份；旧 schema 备份可迁移导入', (t) => {
  const a = Store.open({ home: tmpHome(t) });
  t.after(() => a.close());
  a.transaction((tx) => tx.put('tasks', { id: 'keep', title: '将被替换' }));
  const v1 = { schemaVersion: 1, revision: 2, updatedAt: '2026-01-01T00:00:00.000Z', tasks: [{ id: 'old1', title: '旧版任务', status: 'done', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }], settings: { theme: 'high-contrast' } };
  const payload = makeBackupPayload(v1, { now: new Date('2026-12-17T00:00:00.000Z') });
  const file = path.join(tmpDir(), 'v1.json');
  fs.writeFileSync(file, JSON.stringify(payload));
  // merge 模式拒绝旧版本（避免半规范化合并），并保持现有数据不变。
  assert.throws(() => importJson(a, file, { mode: 'merge' }), (err) => err.code === ErrorCodes.VALIDATION && /合并导入仅支持/.test(err.message));
  assert.equal(a.list('tasks')[0].title, '将被替换');
  // replace 模式会迁移并替换。
  const res = importJson(a, file, { mode: 'replace' });
  assert.equal(res.mode, 'replace');
  assert.match(res.backupCreated, /pre-import/);
  assert.equal(res.counts.tasks, 1);
  assert.equal(a.list('tasks')[0].title, '旧版任务');
  assert.equal(a.list('tasks')[0].status, 'done');
  assert.equal(a.settings().theme, 'high-contrast');
  assert.equal(a.find('tasks', 'keep'), undefined);
  // 安全备份保留了替换前数据。
  const safety = JSON.parse(fs.readFileSync(path.join(a.paths.backups, res.backupCreated), 'utf8'));
  assert.equal(safety.document.collections.tasks[0].title, '将被替换');
  // 被篡改的导入文件不会破坏当前数据。
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.document.tasks[0].title = '篡改';
  fs.writeFileSync(file, JSON.stringify(raw));
  assert.throws(() => importJson(a, file, { mode: 'replace' }), (err) => err.code === ErrorCodes.VALIDATION);
  assert.equal(a.list('tasks')[0].title, '旧版任务');
});

test('exportMarkdown：生成 tasks.md、notes/*.md 与按日期合并的 journal/*.md，标记状态与元数据', (t) => {
  const store = Store.open({ home: tmpHome(t) });
  t.after(() => store.close());
  store.transaction((tx) => {
    tx.put('tasks', { title: '待办任务', status: 'open', priority: 'high', dueDate: '2026-12-20', tags: ['工作', '重要'], notes: '第一行\n第二行', subtasks: [{ title: '子任务一', done: true }, { title: '子任务二', done: false }] });
    tx.put('tasks', { title: '完成的任务', status: 'done' });
    tx.put('tasks', { title: '取消的任务', status: 'cancelled' });
    tx.put('notes', { title: '会议纪要', content: '# 决定\n继续推进', type: 'note', tags: ['会议'], date: '2026-12-17' });
    tx.put('notes', { title: '今天的日记', content: '今天完成了迁移测试。', type: 'journal', date: '2026-12-17' });
    tx.put('notes', { title: '同名/笔记', content: '文件名需净化' });
  });
  const out = path.join(tmpDir(), 'md-export');
  const res = exportMarkdown(store, out, { now: new Date('2026-12-17T09:00:00.000Z') });
  assert.ok(fs.existsSync(out));
  assert.ok(res.files.includes('tasks.md'));
  assert.ok(res.files.includes('journal/2026-12-17.md'));
  assert.ok(res.files.includes('notes/会议纪要.md'));
  const tasksMd = fs.readFileSync(path.join(out, 'tasks.md'), 'utf8');
  assert.ok(tasksMd.includes('- [ ] 待办任务 — 优先级:high 截止:2026-12-20 标签:#工作 #重要'));
  assert.ok(tasksMd.includes('  - [x] 子任务一'));
  assert.ok(tasksMd.includes('  - [ ] 子任务二'));
  assert.ok(tasksMd.includes('  - 备注：第一行 / 第二行'));
  assert.ok(tasksMd.includes('- [x] 完成的任务'));
  assert.ok(tasksMd.includes('- [-] 取消的任务'));
  const noteMd = fs.readFileSync(path.join(out, 'notes', '会议纪要.md'), 'utf8');
  assert.ok(noteMd.includes('# 会议纪要'));
  assert.ok(noteMd.includes('- 标签：会议'));
  assert.ok(noteMd.includes('# 决定\n继续推进'));
  const journalMd = fs.readFileSync(path.join(out, 'journal', '2026-12-17.md'), 'utf8');
  assert.ok(journalMd.includes('# 2026-12-17 日记'));
  assert.ok(journalMd.includes('今天完成了迁移测试。'));
  // 含路径分隔符的标题被净化成文件名，不会逃出导出目录。
  assert.ok(res.files.some((f) => f.startsWith('notes/同名_笔记')));
  assert.ok(!res.files.some((f) => f.includes('..')));
});

test('listBackups：忽略临时文件，能标记出被损坏的备份', (t) => {
  const store = Store.open({ home: tmpHome(t) });
  t.after(() => store.close());
  const good = createBackup(store);
  fs.writeFileSync(path.join(store.paths.backups, 'ignored.json.tmp-123'), 'x');
  const broken = path.join(store.paths.backups, 'backup-broken.json');
  fs.writeFileSync(broken, '{"format":"life-os-backup","version":1,"checksum":"bad","document":{"schemaVersion":2}}');
  const listed = listBackups(store);
  const names = listed.map((b) => b.name);
  assert.ok(names.includes(good.name));
  assert.ok(!names.some((n) => n.includes('.tmp-')));
  const bad = listed.find((b) => b.name === 'backup-broken.json');
  assert.equal(bad.valid, false);
  assert.ok(bad.error);
});
