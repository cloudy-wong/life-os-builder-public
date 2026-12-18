// features-c 文件/文件夹：根目录配置、路径安全（遍历/绝对路径/符号链接）、CRUD、编码识别、只读限制与可恢复删除。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  fileTypeInfo, validateEntryName, normalizeRel, resolveSafePath, listDirectory, listRoots, addRoot, removeRoot,
  createFile, createDirectory, renamePath, movePath, deletePath, restoreFilesTrash, purgeFilesTrash, emptyFilesTrash,
  readTextFile, previewFile, decodeTextBuffer, getFileSettings, searchFiles, formatBytes,
} from '../../services/files.mjs';
import { listTrash } from '../../core/storage/trash.mjs';
import { tmpDir, withRoot } from './_helpers.mjs';

test('文件名与相对路径校验：拒绝 ..、绝对路径、盘符与非法名称', () => {
  assert.equal(normalizeRel('a\\b//c.txt'), 'a/b/c.txt');
  assert.equal(normalizeRel(''), '');
  assert.equal(normalizeRel(null), '');
  for (const bad of ['../x', 'a/../../b', 'a/..', '..']) {
    assert.throws(() => normalizeRel(bad), (e) => e.code === 'PATH_ESCAPE', `应拒绝 ${bad}`);
  }
  for (const bad of ['/etc/passwd', 'C:\\Windows\\win.ini', 'c:foo', '\\\\server\\share', 'a\u0000b']) {
    assert.throws(() => normalizeRel(bad), (e) => e.code === 'PATH_ESCAPE', `应拒绝 ${bad}`);
  }
  for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'x:y', 'x*y', 'x?y', 'x"y', 'x<y', 'x>y', 'x|y', 'CON', 'nul.txt', ' lead', 'trail ', 'a\u0001b', 'x'.repeat(201)]) {
    assert.throws(() => validateEntryName(bad), (e) => e.code === 'VALIDATION', `应拒绝名称 ${JSON.stringify(bad)}`);
  }
  assert.equal(validateEntryName('正常名称.txt'), '正常名称.txt');
  assert.equal(fileTypeInfo('README.MD').kind, 'markdown');
  assert.equal(fileTypeInfo('photo.png').previewable, 'none');
  assert.equal(formatBytes(2048), '2.0 KB');
});

test('根目录配置：拒绝文件、重复目录、磁盘根与用户主目录，只改配置不删磁盘文件', (t) => {
  const base = tmpDir(t);
  const { store, root, rootDir } = withRoot(t, base);
  assert.deepEqual(listRoots(store).map((r) => r.id), [root.id]);
  assert.equal(fs.existsSync(rootDir), true);
  assert.throws(() => addRoot(store, rootDir), (e) => e.code === 'CONFLICT');
  assert.throws(() => addRoot(store, path.join(rootDir, 'nope')), (e) => e.code === 'VALIDATION');
  fs.writeFileSync(path.join(rootDir, 'a.txt'), 'x');
  assert.throws(() => addRoot(store, path.join(rootDir, 'a.txt')), (e) => e.code === 'VALIDATION');
  assert.throws(() => addRoot(store, os.homedir()), (e) => e.code === 'VALIDATION');
  assert.throws(() => addRoot(store, path.parse(rootDir).root), (e) => e.code === 'VALIDATION');
  assert.throws(() => addRoot(store, '   '), (e) => e.code === 'VALIDATION');
  const removed = removeRoot(store, root.id);
  assert.equal(removed.removed, root.id);
  assert.equal(fs.existsSync(path.join(rootDir, 'a.txt')), true, '移除根目录配置不能删除磁盘文件');
  assert.equal(listRoots(store).length, 0);
});

test('路径解析：存在性、目录/文件区分、越界拒绝与 allowMissing', (t) => {
  const base = tmpDir(t);
  const { store, root, rootDir } = withRoot(t, base);
  fs.mkdirSync(path.join(rootDir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'docs', 'a.md'), '# hi');
  const ok = resolveSafePath(store, root.id, 'docs/a.md');
  assert.equal(ok.exists, true);
  assert.equal(ok.rel, 'docs/a.md');
  assert.equal(fs.realpathSync(ok.abs), fs.realpathSync(path.join(rootDir, 'docs', 'a.md')));
  const missing = resolveSafePath(store, root.id, 'docs/new.txt', { allowMissing: true });
  assert.equal(missing.exists, false);
  assert.throws(() => resolveSafePath(store, root.id, 'docs/new.txt'), (e) => e.code === 'NOT_FOUND');
  assert.throws(() => resolveSafePath(store, root.id, '../outside.txt'), (e) => e.code === 'PATH_ESCAPE');
  assert.throws(() => resolveSafePath(store, root.id, 'docs/../../outside.txt'), (e) => e.code === 'PATH_ESCAPE');
  assert.throws(() => resolveSafePath(store, 'root-unknown', 'a'), (e) => e.code === 'VALIDATION');
  assert.throws(() => resolveSafePath(store, root.id, 'docs/a.md/child'), (e) => e.code === 'VALIDATION');
});

test('符号链接不跟随：列表标为 symlink，读取/解析/删除拒绝，扫描计数', (t) => {
  const base = tmpDir(t);
  const { store, root, rootDir } = withRoot(t, base);
  const outside = path.join(base, 'outside.txt');
  fs.writeFileSync(outside, 'secret');
  try { fs.symlinkSync(outside, path.join(rootDir, 'link.txt')); } catch { return t.skip('当前平台无法创建文件符号链接（需要权限）'); }
  const entries = listDirectory(store, root.id, '').entries;
  const link = entries.find((e) => e.name === 'link.txt');
  assert.equal(link.kind, 'symlink');
  assert.equal(link.isSymlink, true);
  assert.throws(() => resolveSafePath(store, root.id, 'link.txt'), (e) => e.code === 'PATH_ESCAPE');
  assert.throws(() => readTextFile(store, root.id, 'link.txt'), (e) => e.code === 'PATH_ESCAPE');
  assert.throws(() => deletePath(store, root.id, 'link.txt'), (e) => e.code === 'PATH_ESCAPE');
  assert.equal(fs.existsSync(outside), true);
});

test('文件/文件夹 CRUD：新建、冲突、重命名、移动、空目录与目录自身移动', (t) => {
  const base = tmpDir(t);
  const { store, root, rootDir } = withRoot(t, base);
  const a = createFile(store, root.id, '', 'a.txt', 'hello');
  assert.equal(a.rel, 'a.txt');
  assert.equal(fs.readFileSync(path.join(rootDir, 'a.txt'), 'utf8'), 'hello');
  assert.throws(() => createFile(store, root.id, '', 'a.txt'), (e) => e.code === 'CONFLICT');
  assert.throws(() => createFile(store, root.id, '', 'bad/name.txt'), (e) => e.code === 'VALIDATION');
  const empty = createDirectory(store, root.id, '', 'empty');
  assert.equal(empty.rel, 'empty');
  assert.equal(fs.statSync(path.join(rootDir, 'empty')).isDirectory(), true);
  assert.throws(() => createDirectory(store, root.id, '', 'empty'), (e) => e.code === 'CONFLICT');
  const sub = createDirectory(store, root.id, '', 'sub');
  const nested = createFile(store, root.id, sub.rel, 'note.md', 'nested');
  assert.equal(nested.rel, 'sub/note.md');
  // 重命名
  const renamed = renamePath(store, root.id, 'a.txt', 'b.txt');
  assert.equal(renamed.rel, 'b.txt');
  assert.equal(fs.existsSync(path.join(rootDir, 'a.txt')), false);
  fs.writeFileSync(path.join(rootDir, 'exists.txt'), 'x');
  assert.throws(() => renamePath(store, root.id, 'b.txt', 'exists.txt'), (e) => e.code === 'CONFLICT');
  assert.throws(() => renamePath(store, root.id, 'b.txt', '../escape.txt'), (e) => e.code === 'VALIDATION');
  // 移动
  const moved = movePath(store, root.id, 'b.txt', 'sub');
  assert.equal(moved.rel, 'sub/b.txt');
  assert.equal(fs.existsSync(path.join(rootDir, 'sub', 'b.txt')), true);
  assert.throws(() => movePath(store, root.id, 'sub', 'sub'), (e) => e.code === 'VALIDATION');
  assert.throws(() => movePath(store, root.id, 'sub', 'sub/note.md'), (e) => e.code === 'VALIDATION');
  const deep = createDirectory(store, root.id, 'sub', 'deep');
  assert.throws(() => movePath(store, root.id, 'sub', 'sub/deep'), (e) => e.code === 'VALIDATION');
  assert.throws(() => movePath(store, root.id, 'sub', 'missing-dir'), (e) => e.code === 'NOT_FOUND');
  // 列表排序：目录在前
  const list = listDirectory(store, root.id, '').entries;
  assert.equal(list[0].kind, 'dir');
  assert.ok(list.some((e) => e.name === 'sub' && e.kind === 'dir'));
  // 不能打开目录为文本
  assert.throws(() => readTextFile(store, root.id, 'sub'), (e) => e.code === 'VALIDATION');
  assert.equal(path.basename(deep.rel), 'deep');
});

test('编码识别与回退：UTF-8 BOM、UTF-16、GB18030、纯 ASCII、二进制', (t) => {
  const base = tmpDir(t);
  const { store, root, rootDir } = withRoot(t, base);
  fs.writeFileSync(path.join(rootDir, 'bom.txt'), Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('你好BOM', 'utf8')]));
  fs.writeFileSync(path.join(rootDir, 'u16.txt'), Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('UTF16文本', 'utf16le')]));
  fs.writeFileSync(path.join(rootDir, 'gb.txt'), Buffer.from([0xC4, 0xE3, 0xBA, 0xC3, 0xCA, 0xC0, 0xBD, 0xE7])); // 你好世界（GBK）
  fs.writeFileSync(path.join(rootDir, 'plain.txt'), 'plain ascii');
  fs.writeFileSync(path.join(rootDir, 'bin.dat'), Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x00, 0x01, 0x02]));
  const bom = readTextFile(store, root.id, 'bom.txt');
  assert.equal(bom.encoding, 'utf-8-bom');
  assert.equal(bom.text, '你好BOM');
  const u16 = readTextFile(store, root.id, 'u16.txt');
  assert.equal(u16.encoding, 'utf-16le');
  assert.equal(u16.text, 'UTF16文本');
  const gb = readTextFile(store, root.id, 'gb.txt');
  assert.equal(gb.encoding, 'gb18030');
  assert.equal(gb.text, '你好世界');
  assert.equal(readTextFile(store, root.id, 'plain.txt').encoding, 'utf-8');
  assert.equal(decodeTextBuffer(Buffer.from([0, 1, 2, 3])).binary, true);
  assert.equal(decodeTextBuffer(Buffer.alloc(0)).text, '');
  assert.throws(() => readTextFile(store, root.id, 'bin.dat'), /二进制/);
});

test('只读限制与预览降级：超大文件拒绝打开、非文本类型给出明确说明', (t) => {
  const base = tmpDir(t);
  const { store, root, rootDir } = withRoot(t, base);
  fs.writeFileSync(path.join(rootDir, 'big.txt'), 'x'.repeat(500));
  fs.writeFileSync(path.join(rootDir, 'pic.png'), Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x00, 0x00]));
  fs.writeFileSync(path.join(rootDir, 'small.md'), '# 标题\n正文');
  assert.throws(() => readTextFile(store, root.id, 'big.txt', { maxBytes: 100 }), (e) => e.code === 'VALIDATION' && /过大/.test(e.message));
  // 调整根目录设置中的预览上限，让 fast preview 降级为 too-large
  const cur = store.settings().files || {};
  store.updateSettings({ files: { ...cur, maxPreviewBytes: 100 } });
  assert.equal(getFileSettings(store).maxPreviewBytes, 100);
  const bigPrev = previewFile(store, root.id, 'big.txt');
  assert.equal(bigPrev.kind, 'too-large');
  assert.match(bigPrev.message, /超过快速预览上限/);
  const pic = previewFile(store, root.id, 'pic.png');
  assert.equal(pic.kind, 'image');
  assert.match(pic.message, /不支持在终端内预览/);
  const dirPrev = previewFile(store, root.id, '');
  assert.equal(dirPrev.kind, 'directory');
  store.updateSettings({ files: { ...cur, maxPreviewBytes: 512 * 1024 } });
  const md = previewFile(store, root.id, 'small.md');
  assert.equal(md.kind, 'text');
  assert.match(md.content, /# 标题/);
});

test('删除可恢复：文件与目录移入应用内回收站，支持恢复、冲突拒绝、彻底清除与清空', (t) => {
  const base = tmpDir(t);
  const { store, root, rootDir } = withRoot(t, base);
  fs.writeFileSync(path.join(rootDir, 'keep.txt'), 'keep');
  fs.writeFileSync(path.join(rootDir, 'del.txt'), 'to-delete');
  const d1 = deletePath(store, root.id, 'del.txt');
  assert.equal(d1.recoverable, true);
  assert.equal(fs.existsSync(path.join(rootDir, 'del.txt')), false);
  assert.equal(listTrash(store).length, 1);
  assert.equal(listTrash(store)[0].collection, 'files');
  assert.throws(() => deletePath(store, root.id, ''), (e) => e.code === 'VALIDATION');
  // 恢复
  restoreFilesTrash(store, d1.trashId);
  assert.equal(fs.readFileSync(path.join(rootDir, 'del.txt'), 'utf8'), 'to-delete');
  assert.equal(listTrash(store).length, 0);
  // 冲突：删除后原位又被占用时拒绝恢复
  const d2 = deletePath(store, root.id, 'del.txt');
  fs.writeFileSync(path.join(rootDir, 'del.txt'), 'new-content');
  assert.throws(() => restoreFilesTrash(store, d2.trashId), (e) => e.code === 'CONFLICT');
  fs.mkdirSync(path.join(rootDir, 'empty'), { recursive: true });
  assert.equal(deletePath(store, root.id, 'empty').entryCount, 0, '空目录也可以安全删除');
  // 目录递归删除与恢复
  fs.mkdirSync(path.join(rootDir, 'tree', 'inner'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'tree', 'a.txt'), 'A');
  fs.writeFileSync(path.join(rootDir, 'tree', 'inner', 'b.txt'), 'B');
  const dt = deletePath(store, root.id, 'tree');
  assert.equal(dt.kind, 'dir');
  assert.equal(dt.entryCount, 3);
  assert.equal(fs.existsSync(path.join(rootDir, 'tree')), false);
  restoreFilesTrash(store, dt.trashId);
  assert.equal(fs.readFileSync(path.join(rootDir, 'tree', 'inner', 'b.txt'), 'utf8'), 'B');
  // 彻底清除
  purgeFilesTrash(store, d2.trashId);
  assert.equal(listTrash(store).some((x) => x.id === d2.trashId), false);
  // 清空
  fs.writeFileSync(path.join(rootDir, 'x1.txt'), '1');
  fs.writeFileSync(path.join(rootDir, 'x2.txt'), '2');
  deletePath(store, root.id, 'x1.txt');
  deletePath(store, root.id, 'x2.txt');
  const beforeEmpty = listTrash(store).filter((x) => x.collection === 'files').length;
  assert.ok(beforeEmpty >= 2);
  const emptied = emptyFilesTrash(store);
  assert.equal(emptied.purged, beforeEmpty);
  assert.equal(listTrash(store).length, 0);
  assert.equal(fs.existsSync(path.join(rootDir, 'tree', 'a.txt')), true, '清空回收站不影响未删除文件');
  // 文件名搜索
  fs.writeFileSync(path.join(rootDir, 'find-me.txt'), 'x');
  assert.equal(searchFiles(store, 'find-me').length, 1);
  assert.equal(searchFiles(store, '   ').length, 0);
});
