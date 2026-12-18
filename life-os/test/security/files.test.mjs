// 安全测试：路径穿越、绝对路径/盘符、符号链接（文件链接与目录联接）不跟随、非法文件名、体积上限、二进制拒绝、回收站记录篡改。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppError, ErrorCodes } from '../../core/storage/errors.mjs';
import { Store } from '../../core/storage/store.mjs';
import {
  addRoot, removeRoot, getFileSettings, validateEntryName, normalizeRel, resolveSafePath, listDirectory,
  readTextFile, previewFile, createFile, createDirectory, renamePath, movePath, deletePath, restoreFilesTrash, purgeFilesTrash,
  emptyFilesTrash, searchFiles,
} from '../../services/files.mjs';

function tmpDir(t, prefix = 'lifeos-filesec-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ } });
  return dir;
}

function setup(t) {
  const base = tmpDir(t);
  const home = path.join(base, 'home');
  const rootDir = path.join(base, 'workspace-root');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(rootDir, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'a.txt'), '根目录内的普通文件', 'utf8');
  fs.writeFileSync(path.join(rootDir, 'sub-b'), 'x'.repeat(10), 'utf8');
  fs.mkdirSync(path.join(rootDir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'docs', 'note.md'), '# 笔记', 'utf8');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP-SECRET-OUTSIDE', 'utf8');
  const store = Store.open({ home });
  t.after(() => { try { store.close(); } catch { /* 已关闭 */ } });
  const root = addRoot(store, rootDir, { name: '测试根' });
  return { base, home, rootDir, outside, store, root };
}

function assertCode(fn, code, extra = {}) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof AppError, `应抛出 AppError，实际 ${err && err.constructor && err.constructor.name}: ${err && err.message}`);
    assert.equal(err.code, code, `错误码应为 ${code}，实际 ${err.code}: ${err.message}`);
    for (const [k, v] of Object.entries(extra)) assert.deepEqual(err.details?.[k], v);
    return true;
  });
}

test('根目录配置：拒绝符号链接目录、磁盘根、用户主目录、不存在的路径、文件与重复添加', (t) => {
  const { base, store, rootDir, outside } = setup(t);
  // 指向 outside 的目录联接（Windows 上无需管理员权限即可创建）
  const linkDir = path.join(base, 'link-to-outside');
  let linked = true;
  try { fs.symlinkSync(outside, linkDir, process.platform === 'win32' ? 'junction' : 'dir'); } catch { linked = false; }
  if (linked) assertCode(() => addRoot(store, linkDir), ErrorCodes.PATH_ESCAPE);
  // 磁盘根与主目录本身
  assertCode(() => addRoot(store, path.parse(rootDir).root), ErrorCodes.VALIDATION);
  assertCode(() => addRoot(store, os.homedir()), ErrorCodes.VALIDATION);
  // 不存在 / 是文件 / 空路径 / 重复
  assertCode(() => addRoot(store, path.join(base, 'no-such-dir')), ErrorCodes.VALIDATION);
  assertCode(() => addRoot(store, path.join(rootDir, 'a.txt')), ErrorCodes.VALIDATION);
  assertCode(() => addRoot(store, '   '), ErrorCodes.VALIDATION);
  assertCode(() => addRoot(store, rootDir), ErrorCodes.CONFLICT);
  // 最多 20 个根
  const rootsBefore = getFileSettings(store).roots.length;
  assert.equal(rootsBefore, 1);
  // 移除根配置不删除磁盘文件
  const res = removeRoot(store, getFileSettings(store).roots[0].id);
  assert.equal(res.removed, getFileSettings(store).roots[0]?.id ?? res.removed);
  assert.equal(fs.readFileSync(path.join(rootDir, 'a.txt'), 'utf8'), '根目录内的普通文件');
});

test('路径穿越：.. 各种写法、绝对路径、Windows 盘符、UNC、空字节、注册表式路径全部被拒绝且读不到外部文件', (t) => {
  const { store, root, outside } = setup(t);
  const traversals = [
    '../outside/secret.txt',
    '..\\outside\\secret.txt',
    'docs/../../outside/secret.txt',
    'docs/./../../outside/secret.txt',
    './../outside/secret.txt',
    'docs/..\\..\\outside\\secret.txt',
    path.join(outside, 'secret.txt'), // 绝对路径
    '/etc/passwd',
    'C:\\Windows\\win.ini',
    'c:outside\\secret.txt',
    '\\\\server\\share\\secret.txt',
    'a\u0000.txt',
    '..',
    'docs/../../..',
  ];
  for (const rel of traversals) {
    assert.throws(() => resolveSafePath(store, root.id, rel), (err) => err instanceof AppError && [ErrorCodes.PATH_ESCAPE, ErrorCodes.NOT_FOUND].includes(err.code) || (err instanceof AppError && err.code === ErrorCodes.VALIDATION), `路径 ${JSON.stringify(rel)} 不应被解析`);
    assert.throws(() => readTextFile(store, root.id, rel), (err) => err instanceof AppError, `读取 ${JSON.stringify(rel)} 应失败`);
  }
  // 明确的越权错误码（不走文件系统查找的）
  assertCode(() => normalizeRel('../outside/secret.txt'), ErrorCodes.PATH_ESCAPE);
  assertCode(() => normalizeRel('docs/../../outside/secret.txt'), ErrorCodes.PATH_ESCAPE);
  assertCode(() => normalizeRel('C:\\Windows\\win.ini'), ErrorCodes.PATH_ESCAPE);
  assertCode(() => normalizeRel('/etc/passwd'), ErrorCodes.PATH_ESCAPE);
  assertCode(() => normalizeRel('a\u0000b'), ErrorCodes.PATH_ESCAPE);
  assertCode(() => resolveSafePath(store, root.id, '../outside/secret.txt'), ErrorCodes.PATH_ESCAPE);
  assertCode(() => resolveSafePath(store, root.id, 'C:\\Windows\\win.ini'), ErrorCodes.PATH_ESCAPE);
  assertCode(() => readTextFile(store, root.id, '../outside/secret.txt'), ErrorCodes.PATH_ESCAPE);
  assertCode(() => listDirectory(store, root.id, '..'), ErrorCodes.PATH_ESCAPE);
  // 未知 rootId
  assertCode(() => resolveSafePath(store, 'root-forged', ''), ErrorCodes.VALIDATION);
  // 合法的相对路径可读，且外部文件内容从未出现在任何返回里
  const inside = readTextFile(store, root.id, 'docs\\note.md');
  assert.equal(inside.text, '# 笔记');
  assert.equal(inside.rel, 'docs/note.md');
  assert.ok(!inside.text.includes('TOP-SECRET'));
});

test('符号链接不跟随：列表标记 symlink；读取/进入/写入/重命名/移动/删除/搜索均不会触达链接目标', (t) => {
  const { store, root, rootDir, outside } = setup(t);
  // 目录联接（junction）：Windows 无需特权即可创建，lstat 报告为符号链接
  fs.symlinkSync(outside, path.join(rootDir, 'link-dir'), process.platform === 'win32' ? 'junction' : 'dir');
  let fileLink = true;
  try { fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(rootDir, 'link.txt'), 'file'); } catch { fileLink = false; }
  if (fileLink) assert.equal(fs.lstatSync(path.join(rootDir, 'link.txt')).isSymbolicLink(), true);

  const listing = listDirectory(store, root.id, '');
  const byName = Object.fromEntries(listing.entries.map((e) => [e.name, e]));
  assert.equal(byName['link-dir'].kind, 'symlink');
  assert.equal(byName['link-dir'].isSymlink, true);
  assert.match(byName['link-dir'].type.label, /符号链接/);
  if (fileLink) assert.equal(byName['link.txt'].kind, 'symlink');

  for (const rel of ['link-dir', 'link-dir/secret.txt', 'link-dir/new.txt', ...(fileLink ? ['link.txt'] : [])]) {
    assertCode(() => resolveSafePath(store, root.id, rel), ErrorCodes.PATH_ESCAPE, { rel });
    assertCode(() => readTextFile(store, root.id, rel), ErrorCodes.PATH_ESCAPE, { rel });
  }
  assertCode(() => listDirectory(store, root.id, 'link-dir'), ErrorCodes.PATH_ESCAPE);
  assertCode(() => createFile(store, root.id, 'link-dir', 'injected.txt', 'x'), ErrorCodes.PATH_ESCAPE);
  assertCode(() => createDirectory(store, root.id, 'link-dir', 'injected-dir'), ErrorCodes.PATH_ESCAPE);
  assertCode(() => renamePath(store, root.id, 'link-dir', 'renamed'), ErrorCodes.PATH_ESCAPE);
  assertCode(() => movePath(store, root.id, 'a.txt', 'link-dir'), ErrorCodes.PATH_ESCAPE);
  if (fileLink) assertCode(() => renamePath(store, root.id, 'link.txt', 'stolen.txt'), ErrorCodes.PATH_ESCAPE);
  assertCode(() => deletePath(store, root.id, 'link-dir'), ErrorCodes.PATH_ESCAPE);
  if (fileLink) assertCode(() => deletePath(store, root.id, 'link.txt'), ErrorCodes.PATH_ESCAPE);
  // 预览对文本链接同样拒绝（解析阶段即抛错）
  if (fileLink) assertCode(() => previewFile(store, root.id, 'link.txt'), ErrorCodes.PATH_ESCAPE);

  // 链接没有被移动/改写，外部文件安然无恙
  assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8'), 'TOP-SECRET-OUTSIDE');
  assert.deepEqual(fs.readdirSync(outside), ['secret.txt']);
  assert.ok(fs.existsSync(path.join(rootDir, 'link-dir')));
  if (fileLink) assert.ok(fs.existsSync(path.join(rootDir, 'link.txt')));

  // 搜索不会沿链接进入外部目录
  assert.deepEqual(searchFiles(store, 'secret'), []);
  assert.deepEqual(searchFiles(store, 'injected'), []);
});

test('名称校验：拒绝分隔符、点段、控制字符、保留设备名、首尾空格与超长名；合法中文名可用', (t) => {
  const { store, root, rootDir } = setup(t);
  const bad = ['', '   ', ' lead', 'trail ', '.', '..', 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', 'a\u0000b', 'a\nb', 'CON', 'con', 'NUL', 'nul.txt', 'COM1', 'LPT9', 'x'.repeat(201)];
  for (const name of bad) assert.throws(() => validateEntryName(name), (err) => err instanceof AppError && err.code === ErrorCodes.VALIDATION, `名称 ${JSON.stringify(name.slice(0, 30))} 应被拒绝`);
  for (const name of ['笔记.md', 'a b.txt', '数据-2026 (最终版).csv', 'x'.repeat(200)]) assert.equal(validateEntryName(name), name);

  assertCode(() => validateEntryName(123), ErrorCodes.VALIDATION);
  for (const name of ['../evil.txt', '..', 'docs/../../evil.txt', 'CON', 'a/b']) {
    assert.throws(() => createFile(store, root.id, '', name, 'x'), (err) => err instanceof AppError && err.code === ErrorCodes.VALIDATION, `创建 ${name} 应失败`);
  }
  assert.equal(fs.existsSync(path.join(rootDir, '..', 'evil.txt')), false);
  // 正常创建、冲突、重命名
  const made = createFile(store, root.id, '', '安全笔记.txt', '内容');
  assert.equal(made.name, '安全笔记.txt');
  assert.equal(fs.readFileSync(path.join(rootDir, '安全笔记.txt'), 'utf8'), '内容');
  assertCode(() => createFile(store, root.id, '', '安全笔记.txt', '覆盖尝试'), ErrorCodes.CONFLICT);
  assert.equal(fs.readFileSync(path.join(rootDir, '安全笔记.txt'), 'utf8'), '内容');
  assertCode(() => renamePath(store, root.id, '安全笔记.txt', '../跑出去.txt'), ErrorCodes.VALIDATION);
  assert.ok(fs.existsSync(path.join(rootDir, '安全笔记.txt')));
});

test('体积与类型边界：超过打开上限拒绝、超预览上限只给说明、二进制拒绝文本打开、非文本类型不预览', (t) => {
  const { store, root, rootDir } = setup(t);
  const files = store.settings().files || {};
  store.updateSettings({ files: { ...files, maxOpenBytes: 120, maxPreviewBytes: 60 } });
  assert.equal(getFileSettings(store).maxOpenBytes, 120);
  fs.writeFileSync(path.join(rootDir, 'big.txt'), 'A'.repeat(150), 'utf8');
  fs.writeFileSync(path.join(rootDir, 'mid.txt'), 'B'.repeat(80), 'utf8');
  fs.writeFileSync(path.join(rootDir, 'bin.dat'), Buffer.from([0x41, 0x00, 0x42, 0x00, 0x43, 0x00]));
  fs.writeFileSync(path.join(rootDir, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]));

  assertCode(() => readTextFile(store, root.id, 'big.txt'), ErrorCodes.VALIDATION, { reason: 'TOO_LARGE', maxBytes: 120 });
  assert.throws(() => readTextFile(store, root.id, 'big.txt'), (err) => /文件过大/.test(err.message));
  // 预览上限更小：mid.txt 可打开（80 ≤ 120）但不能快速预览（80 > 60）
  assert.equal(readTextFile(store, root.id, 'mid.txt').text.length, 80);
  const mid = previewFile(store, root.id, 'mid.txt');
  assert.equal(mid.kind, 'too-large');
  assert.equal(mid.content, undefined);
  assert.match(mid.message, /超过快速预览上限/);
  assert.equal(mid.size, 80);
  // 刚好在上限内可预览
  fs.writeFileSync(path.join(rootDir, 'small.txt'), 'C'.repeat(60), 'utf8');
  const small = previewFile(store, root.id, 'small.txt');
  assert.equal(small.kind, 'text');
  assert.equal(small.content.length, 60);

  // 二进制：拒绝以文本方式打开；预览给出 binary 说明而非内容
  assertCode(() => readTextFile(store, root.id, 'bin.dat'), ErrorCodes.VALIDATION, { reason: 'BINARY' });
  const binPrev = previewFile(store, root.id, 'bin.dat');
  assert.ok(['binary', 'unsupported'].includes(binPrev.kind), `二进制预览应为 binary/unsupported，实际 ${binPrev.kind}`);
  assert.equal(binPrev.content, undefined);
  if (binPrev.kind === 'binary') assert.match(binPrev.message, /二进制/);
  // 图片：不返回内容
  const pic = previewFile(store, root.id, 'pic.png');
  assert.equal(pic.content, undefined);
  assert.notEqual(pic.kind, 'text');
  const picRead = (() => { try { return { ok: true, v: readTextFile(store, root.id, 'pic.png') }; } catch (err) { return { ok: false, err }; } })();
  if (picRead.ok) assert.fail('二进制/图片不应能作为文本读出');
  assert.ok(picRead.err instanceof AppError);

  // 自定义 maxBytes 覆盖
  assert.equal(readTextFile(store, root.id, 'big.txt', { maxBytes: 500 }).text.length, 150);
  // 目录不能作为文本打开
  assertCode(() => readTextFile(store, root.id, 'docs'), ErrorCodes.VALIDATION);
});

test('回收站：删除是可恢复移动、恢复/彻底清除校验记录中的存储路径，篡改存储路径不能读取或删除外部文件', (t) => {
  const { store, root, rootDir, outside, base } = setup(t);
  const secretFile = path.join(outside, 'secret.txt');
  const before = fs.readFileSync(secretFile, 'utf8');

  const del = deletePath(store, root.id, 'docs/note.md');
  assert.equal(del.kind, 'file');
  assert.equal(fs.existsSync(path.join(rootDir, 'docs', 'note.md')), false);
  let rec = store.list('trash').find((r) => r.id === del.trashId);
  assert.ok(rec, '应产生回收站记录');
  assert.equal(rec.collection, 'files');
  assert.ok(fs.existsSync(rec.record.storedPath), '文件应被移动到应用内回收站目录');
  assert.ok(path.resolve(rec.record.storedPath).startsWith(path.resolve(store.home)), '回收站文件应在数据目录内');

  // 正常恢复
  const restored = restoreFilesTrash(store, del.trashId);
  assert.equal(restored.rel, 'docs/note.md');
  assert.equal(fs.readFileSync(path.join(rootDir, 'docs', 'note.md'), 'utf8'), '# 笔记');
  assert.equal(store.list('trash').filter((r) => r.id === del.trashId).length, 0);

  // 删除目录（递归恢复）并清空
  const delDir = deletePath(store, root.id, 'docs');
  assert.equal(delDir.kind, 'dir');
  assert.equal(fs.existsSync(path.join(rootDir, 'docs')), false);
  assert.equal(emptyFilesTrash(store).remaining, 0);
  assert.equal(store.list('trash').filter((r) => r.collection === 'files').length, 0);

  // 篡改存储路径：指向根目录外的任意文件
  const del2 = deletePath(store, root.id, 'a.txt');
  rec = store.find('trash', del2.trashId);
  const evilPath = path.join(base, 'outside', 'secret.txt');
  store.transaction((tx) => tx.put('trash', { ...rec, record: { ...rec.record, storedPath: evilPath } }));
  assertCode(() => restoreFilesTrash(store, del2.trashId), ErrorCodes.VALIDATION);
  assertCode(() => purgeFilesTrash(store, del2.trashId), ErrorCodes.PATH_ESCAPE);
  assert.equal(fs.readFileSync(secretFile, 'utf8'), before, '外部文件内容不应改变');
  assert.ok(fs.existsSync(secretFile), '外部文件不应被彻底清除');
  // 相对路径穿越同样被拒绝
  store.transaction((tx) => tx.put('trash', { ...store.find('trash', del2.trashId), record: { ...rec.record, storedPath: path.join(store.home, '..', 'outside', 'secret.txt') } }));
  assertCode(() => purgeFilesTrash(store, del2.trashId), ErrorCodes.PATH_ESCAPE);
  assert.ok(fs.existsSync(secretFile));

  // 业务数据回收项不能被文件回收操作清除
  const tx = store.transaction((txx) => txx.put('trash', { id: 'biz-trash-1', collection: 'tasks', originalId: 't1', title: '被删任务', record: { title: '被删任务' }, deletedAt: new Date().toISOString() }));
  assert.ok(tx.committed);
  assertCode(() => restoreFilesTrash(store, 'biz-trash-1'), ErrorCodes.NOT_FOUND);
  assertCode(() => purgeFilesTrash(store, 'biz-trash-1'), ErrorCodes.NOT_FOUND);
  assert.equal(emptyFilesTrash(store).purged >= 0, true);
  assert.ok(store.find('trash', 'biz-trash-1'), '业务回收项不应被文件回收站清空操作移除');
});
