// features-b：笔记/日记/随手笔记领域服务测试（CRUD、筛选、置顶、草稿、自动保存恢复、持久化）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from '../core/helpers.mjs';
import { Store } from '../../core/storage/store.mjs';
import {
  createNote, getNote, updateNote, deleteNote, restoreNote, togglePin, listDeletedNotes, listNotes,
  listNoteTags, listNoteDates, noteCounts, saveEditorNote, saveDraft, getDraft, listDrafts,
  removeDraft, clearNoteDrafts, draftAsEditorState, buildDraftFields, parseTags, deriveTitle, cleanNoteDate,
  NOTE_TYPES, NOTE_TYPE_LABELS,
} from '../../services/notes.mjs';
import { createProject } from '../../services/projects.mjs';
import { openWithClock, at } from '../features-a/_helpers.mjs';

function open(t) {
  const home = tmpHome(t);
  const { store, clock } = openWithClock(home, '2026-03-02');
  t.after(() => { try { store.close(); } catch { /* ignore */ } });
  return { home, store, clock };
}

test('parseTags 支持逗号/全角逗号/分号/换行/数组，去重并不区分大小写', () => {
  assert.deepEqual(parseTags(undefined), []);
  assert.deepEqual(parseTags(''), []);
  assert.deepEqual(parseTags('#工作， 紧急; 紧急\n工作；Work, work'), ['工作', '紧急', 'Work']);
  assert.deepEqual(parseTags(['a,b', 'c']), ['a', 'b', 'c']);
  assert.deepEqual(parseTags(' #x, #y '), ['x', 'y']);
  assert.throws(() => parseTags(42), /标签/);
  assert.throws(() => parseTags([1]), /标签/);
  assert.throws(() => parseTags(Array.from({ length: 31 }, (_, i) => `t${i}`).join(',')), /最多/);
});

test('deriveTitle 与日期清理：显式标题、首行派生、日记默认标题、回退名', () => {
  assert.equal(deriveTitle('  标题  ', 'note', '正文', null), '标题');
  assert.equal(deriveTitle('', 'note', '## 第一章 开始\n正文', null), '第一章 开始');
  assert.equal(deriveTitle('', 'note', '- [ ] 待办事项\n正文', null), '待办事项');
  assert.equal(deriveTitle('', 'journal', '今天', '2026-03-02'), '日记 2026-03-02');
  assert.equal(deriveTitle('', 'quick', '   '), '未命名笔记');
  assert.equal(deriveTitle('', 'journal', '', null), '日记');
  assert.throws(() => deriveTitle(123, 'note', '', null), /标题/);
  assert.equal(cleanNoteDate(null), null);
  assert.equal(cleanNoteDate(' 2026-03-02 '), '2026-03-02');
  assert.throws(() => cleanNoteDate('2026-13-40'), /日期/);
  assert.throws(() => cleanNoteDate('03/02/2026'), /日期/);
});

test('createNote：默认值、类型/日期/内容校验、日记默认今天', (t) => {
  const { store, clock } = open(t);
  const n = createNote(store, { title: '  周报  ', content: '第一行\r\n第二行', tags: '工作, 周报' });
  assert.equal(n.type, 'note');
  assert.equal(n.title, '周报');
  assert.equal(n.content, '第一行\n第二行');
  assert.deepEqual(n.tags, ['工作', '周报']);
  assert.equal(n.pinned, false);
  assert.equal(n.date, null);
  assert.equal(n.projectId, null);
  assert.ok(n.id && n.createdAt && n.updatedAt);

  const j = createNote(store, { type: 'journal', content: '今天的记录' });
  assert.equal(j.type, 'journal');
  assert.equal(j.date, '2026-03-02');
  assert.equal(j.title, '日记 2026-03-02');
  clock.current = at('2026-03-05', 22, 30);
  const j2 = createNote(store, { type: 'journal', content: '补记' });
  assert.equal(j2.date, '2026-03-05');
  const j3 = createNote(store, { type: 'journal', date: '2026-02-20', content: '指定日期' });
  assert.equal(j3.date, '2026-02-20');

  const q = createNote(store, { type: 'quick', content: '随手一记' });
  assert.equal(q.type, 'quick');
  assert.equal(q.title, '随手一记');
  assert.equal(q.date, null);

  assert.throws(() => createNote(store, { type: 'diary', content: 'x' }), /类型/);
  assert.throws(() => createNote(store, { date: 'bad' }), /日期/);
  assert.throws(() => createNote(store, { content: 42 }), /正文/);
  assert.throws(() => createNote(store, { projectId: 'nope' }), /项目/);
  assert.deepEqual(NOTE_TYPES, ['note', 'journal', 'quick']);
  assert.equal(NOTE_TYPE_LABELS.journal, '日记');
});

test('updateNote 局部更新、保留未改字段、置顶与项目关联', (t) => {
  const { store } = open(t);
  const p = createProject(store, { name: '项目甲' });
  const n = createNote(store, { title: '原标题', content: '原正文', tags: ['旧'] });
  const u = updateNote(store, n.id, { content: '新正文', pinned: true, projectId: p.id });
  assert.equal(u.title, '原标题');
  assert.equal(u.content, '新正文');
  assert.equal(u.pinned, true);
  assert.equal(u.projectId, p.id);
  assert.deepEqual(u.tags, ['旧']);
  // 修改标题为空时从正文重新派生
  const u2 = updateNote(store, n.id, { title: '' });
  assert.equal(u2.title, '新正文');
  // 类型改为日记但未给日期 → 默认今天
  const u3 = updateNote(store, n.id, { type: 'journal' });
  assert.equal(u3.date, '2026-03-02');
  // 解除项目关联
  const u4 = updateNote(store, n.id, { projectId: null });
  assert.equal(u4.projectId, null);
  // togglePin 往返
  assert.equal(togglePin(store, n.id).pinned, false);
  assert.equal(togglePin(store, n.id).pinned, true);
  assert.throws(() => updateNote(store, n.id, { type: 'xx' }), /类型/);
  assert.throws(() => updateNote(store, 'nope', { title: 'x' }), /找不到|不存在/);
  assert.throws(() => updateNote(store, n.id, { projectId: 'nope' }), /项目/);
});

test('删除→回收站→恢复；已删除笔记不参与列表/计数/搜索', (t) => {
  const { store } = open(t);
  const a = createNote(store, { title: '保留', content: '内容一', tags: ['t1'], date: '2026-03-01' });
  const b = createNote(store, { title: '删除我', content: '内容二', tags: ['t2'] });
  const tr = deleteNote(store, b.id);
  assert.equal(tr.collection, 'notes');
  assert.throws(() => getNote(store, b.id), /找不到|不存在/);
  assert.throws(() => updateNote(store, b.id, { title: 'x' }), /找不到|不存在/);
  assert.deepEqual(listNotes(store).map((n) => n.id), [a.id]);
  assert.equal(noteCounts(store).all, 1);
  assert.equal(listDeletedNotes(store).length, 1);
  assert.ok(listDeletedNotes(store)[0].title.includes('删除我'));
  const restored = restoreNote(store, tr.id);
  assert.equal(restored.id, b.id);
  assert.equal(getNote(store, b.id).title, '删除我');
  assert.equal(listNotes(store).length, 2);
  assert.equal(noteCounts(store).all, 2);
});

test('listNotes 排序（置顶优先→日期倒序→更新时间倒序）与筛选（类型/日期/标签/搜索）', (t) => {
  const { store, clock } = open(t);
  const p = createProject(store, { name: '项目乙' });
  const a = createNote(store, { title: '普通旧', content: 'alpha', date: '2026-02-01', tags: ['工作'], type: 'note' });
  clock.current = at('2026-03-02', 10, 1);
  const b = createNote(store, { title: '日记新', content: 'beta 关键词', type: 'journal', tags: ['生活'], projectId: p.id });
  clock.current = at('2026-03-02', 10, 2);
  const c = createNote(store, { title: '置顶旧', content: 'gamma', date: '2025-01-01', pinned: true });
  clock.current = at('2026-03-02', 10, 3);
  const d = createNote(store, { title: '随手', content: 'alpha delta', type: 'quick', date: '2026-03-02' });

  assert.deepEqual(listNotes(store).map((n) => n.id), [c.id, d.id, b.id, a.id]);
  assert.deepEqual(listNotes(store, { type: 'journal' }).map((n) => n.id), [b.id]);
  assert.deepEqual(listNotes(store, { type: 'quick' }).map((n) => n.id), [d.id]);
  assert.deepEqual(listNotes(store, { type: 'all' }).length, 4);
  assert.deepEqual(listNotes(store, { date: '2026-03-02' }).map((n) => n.id), [d.id, b.id]);
  assert.deepEqual(listNotes(store, { tag: '工作' }).map((n) => n.id), [a.id]);
  assert.deepEqual(listNotes(store, { query: 'ALPHA' }).map((n) => n.id), [d.id, a.id]);
  assert.deepEqual(listNotes(store, { query: '关键词' }).map((n) => n.id), [b.id]);
  assert.deepEqual(listNotes(store, { query: '生活' }).map((n) => n.id), [b.id]);
  assert.deepEqual(listNotes(store, { projectId: p.id }).map((n) => n.id), [b.id]);
  assert.equal(listNotes(store, { projectId: null }).length, 3);
  assert.deepEqual(listNotes(store, { query: 'alpha', type: 'quick' }).map((n) => n.id), [d.id]);

  assert.deepEqual(listNoteTags(store), ['工作', '生活'].sort((x, y) => x.localeCompare(y, 'zh-CN')));
  assert.deepEqual(listNoteDates(store), ['2026-03-02', '2026-02-01', '2025-01-01']);
  const counts = noteCounts(store);
  assert.deepEqual(counts, { all: 4, note: 2, journal: 1, quick: 1 });
  // 返回值是副本，修改不影响存储
  const list = listNotes(store);
  list[0].title = '被篡改';
  assert.equal(getNote(store, c.id).title, '置顶旧');
});

test('saveEditorNote：无 noteId 新建、有 noteId 更新、noteId 失效则回退新建、派生标题与字段映射', (t) => {
  const { store } = open(t);
  const n = saveEditorNote(store, { type: 'note', title: '', content: '# 我的第一篇\n正文', tags: 'a, b', date: '', pinned: false });
  assert.equal(n.title, '我的第一篇');
  assert.equal(n.content, '# 我的第一篇\n正文');
  assert.deepEqual(n.tags, ['a', 'b']);
  assert.equal(n.date, null);
  const u = saveEditorNote(store, { noteId: n.id, type: 'quick', title: '改成随手', content: 'x', tags: ['c'], pinned: true, projectId: null, date: null });
  assert.equal(u.id, n.id);
  assert.equal(u.type, 'quick');
  assert.equal(u.title, '改成随手');
  assert.equal(u.pinned, true);
  assert.deepEqual(u.tags, ['c']);
  // 空内容且无标题可保存（由编辑器决定是否拦截），标题回退
  const e = saveEditorNote(store, { type: 'note', title: '', content: '' });
  assert.equal(e.title, '未命名笔记');
  // 失效 noteId → 新建
  const fresh = saveEditorNote(store, { noteId: 'missing-id', type: 'note', title: '新标题', content: '正文' });
  assert.notEqual(fresh.id, 'missing-id');
  assert.equal(fresh.title, '新标题');
  assert.equal(store.list('notes').length, 3);
});

test('草稿：saveDraft 生成/复用 ID、listDrafts 按保存时间倒序、draftAsEditorState 映射', (t) => {
  const { store, clock } = open(t);
  const d1 = saveDraft(store, { title: '草稿一', content: '未完成', type: 'note', tags: 'x, y' });
  assert.ok(d1.id.startsWith('draft-'));
  assert.equal(d1.kind, 'note');
  assert.equal(d1.title, '草稿一');
  assert.deepEqual(d1.tags, ['x', 'y']);
  assert.equal(d1.noteId, null);
  clock.current = at('2026-03-02', 10, 5);
  const d2 = saveDraft(store, { title: '草稿二', content: '另一份', type: 'journal', date: '2026-03-01' });
  const again = saveDraft(store, { id: d1.id, title: '草稿一改', content: '更新', type: 'note', tags: ['x'] });
  assert.equal(again.id, d1.id);
  assert.equal(again.createdAt, d1.createdAt);
  const list = listDrafts(store);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, d1.id, '最近保存的在前');
  assert.equal(list[0].title, '草稿一改');
  assert.equal(list[1].id, d2.id);
  const state = draftAsEditorState(list[1]);
  assert.deepEqual(state, { noteId: null, draftId: d2.id, title: '草稿二', content: '另一份', type: 'journal', date: '2026-03-01', tagsText: '', projectId: null, pinned: false });
  const bf = buildDraftFields({ type: 'bogus', date: 'bad', tags: 'k' });
  assert.equal(bf.type, 'note');
  assert.equal(bf.date, null);
  assert.deepEqual(bf.tags, ['k']);
  assert.ok(bf.savedAt);
  assert.equal(getDraft(store, 'nope'), null);
  assert.equal(getDraft(store, d2.id).content, '另一份');
});

test('草稿清理：removeDraft、clearNoteDrafts 只清目标笔记的草稿', (t) => {
  const { store } = open(t);
  const n1 = createNote(store, { title: 'N1', content: 'a' });
  const n2 = createNote(store, { title: 'N2', content: 'b' });
  const d1 = saveDraft(store, { noteId: n1.id, title: 'N1', content: 'a+' });
  const d1b = saveDraft(store, { noteId: n1.id, title: 'N1', content: 'a++' });
  const d2 = saveDraft(store, { noteId: n2.id, title: 'N2', content: 'b+' });
  const dn = saveDraft(store, { title: '新笔记草稿', content: 'c' });
  assert.equal(clearNoteDrafts(store, n1.id), 2);
  assert.equal(getDraft(store, d1.id), null);
  assert.equal(getDraft(store, d1b.id), null);
  assert.ok(getDraft(store, d2.id));
  assert.ok(getDraft(store, dn.id));
  assert.equal(removeDraft(store, d2.id), true);
  assert.equal(removeDraft(store, d2.id), false);
  assert.equal(removeDraft(store, null), false);
  assert.equal(listDrafts(store).length, 1);
  assert.equal(clearNoteDrafts(store, 'none'), 0);
});

test('重启持久化：关闭后重新打开数据目录，笔记与未完成草稿仍在', (t) => {
  const home = tmpHome(t);
  const opened = openWithClock(home, '2026-03-02');
  const n = createNote(opened.store, { title: '持久笔记', content: '# 内容\n不会丢', tags: ['持久'] });
  const d = saveDraft(opened.store, { noteId: n.id, title: '持久笔记', content: '# 内容\n不会丢，还有一句' });
  opened.store.close();
  const s2 = Store.open({ home, now: () => new Date(opened.clock.current) });
  const again = getNote(s2, n.id);
  assert.equal(again.title, '持久笔记');
  assert.equal(again.content, '# 内容\n不会丢');
  assert.deepEqual(again.tags, ['持久']);
  const drafts = listDrafts(s2);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].id, d.id);
  assert.equal(drafts[0].content, '# 内容\n不会丢，还有一句');
  // 恢复草稿后保存正文即可清草稿
  const saved = saveEditorNote(s2, { ...draftAsEditorState(drafts[0]), tags: '持久,恢复' });
  clearNoteDrafts(s2, saved.id);
  assert.equal(listDrafts(s2).length, 0);
  assert.equal(getNote(s2, n.id).content, '# 内容\n不会丢，还有一句');
  assert.deepEqual(getNote(s2, n.id).tags, ['持久', '恢复']);
  s2.close();
});
