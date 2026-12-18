// features-c 全局搜索：分词 AND、高亮片段不丢字符、跨对象/文件夹/文件内容、类型过滤、分页截断、已删除记录排除、1 万条量级性能。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { searchTokens, highlightSegments, searchAll, groupSearchResults, SEARCH_TYPE_LABELS, SEARCH_VIEWS } from '../../services/search.mjs';
import { createTask } from '../../services/tasks.mjs';
import { createHabit } from '../../services/habits.mjs';
import { createNote } from '../../services/notes.mjs';
import { createProject, addMilestone } from '../../services/projects.mjs';
import { deletePath } from '../../services/files.mjs';
import { tmpDir, withRoot, openStore } from './_helpers.mjs';

test('分词与高亮：转小写去重、多词 AND、重叠/相邻区间合并、片段拼接恒等于原文', () => {
  assert.deepEqual(searchTokens('  Hello   WORLD hello '), ['hello', 'world']);
  assert.deepEqual(searchTokens(''), []);
  assert.deepEqual(searchTokens(null), []);
  assert.deepEqual(searchTokens('   '), []);

  const hl = highlightSegments('Hello world, hello!', ['hello']);
  assert.equal(hl.map((s) => s.text).join(''), 'Hello world, hello!');
  assert.deepEqual(hl.filter((s) => s.mark).map((s) => s.text), ['Hello', 'hello']);
  const overlap = highlightSegments('abcdef', ['abc', 'bcd', 'abc']);
  assert.equal(overlap.map((s) => s.text).join(''), 'abcdef');
  assert.deepEqual(overlap.filter((s) => s.mark).map((s) => s.text), ['abcd'], '重叠命中合并为一段');
  const adj = highlightSegments('foobar', ['foo', 'bar']);
  assert.deepEqual(adj.filter((s) => s.mark).map((s) => s.text), ['foobar'], '相邻命中合并');
  assert.deepEqual(highlightSegments('abc', ['ABC']).filter((s) => s.mark).map((s) => s.text), ['abc'], '高亮不区分大小写');
  assert.deepEqual(highlightSegments('', ['a']), [{ text: '', mark: false }]);
  assert.deepEqual(highlightSegments('abc', []), [{ text: 'abc', mark: false }]);
  assert.deepEqual(highlightSegments('abc', ['zzz']), [{ text: 'abc', mark: false }]);
});

test('全局搜索：跨任务/习惯/笔记/项目/里程碑/文件与文件内容命中，多词必须同时出现，计数与分组正确，已删除不出现', (t) => {
  const base = tmpDir(t);
  const { store, root, rootDir } = withRoot(t, base);
  const put = (rel, content) => { const abs = path.join(rootDir, ...rel.split('/')); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, content); };
  put('季度预算-plan.md', '# 计划\n季度预算评审会议记录\n');
  put('notes/readme.txt', '这里包含 季度预算 两个词但不同顺序\n预算 review 不匹配那个词\n');
  put('archive/old.txt', '季度预算 应可被内容搜索到\n');
  put('季度预算', 'x'); // 占位，随后删除以创建同名目录
  fs.rmSync(path.join(rootDir, '季度预算'));
  fs.mkdirSync(path.join(rootDir, '季度预算'));
  put('季度预算/审批表.txt', '无关内容\n');
  put('binary.bin', Buffer.from('季度预算\u0000\u0001'));

  const task1 = createTask(store, { title: '季度预算评审', notes: '准备 material 并邀请 finance 团队', tags: ['工作'] });
  const task2 = createTask(store, { title: '季度预算材料整理', notes: '无关内容' });
  createTask(store, { title: '季度计划', notes: '只有季度没有另一个词' });
  const doneTask = createTask(store, { title: '季度预算评审（已完成）', notes: '已结束' });
  store.transaction((tx) => tx.put('tasks', { ...tx.get('tasks', doneTask.id), status: 'done' }));
  const deletedTask = createTask(store, { title: '季度预算评审 已删除', notes: '' });
  store.transaction((tx) => tx.put('tasks', { ...tx.get('tasks', deletedTask.id), deletedAt: new Date().toISOString() }));

  createHabit(store, { name: '季度预算晨间复盘', description: '每天早晨复盘预算' });
  createNote(store, { title: '季度预算笔记', content: '正文包含 季度 与 预算 以及 material 关键词', tags: ['财务'] });
  const project = createProject(store, { name: '季度预算系统', description: 'finance 工具' });
  addMilestone(store, project.id, { title: '完成季度预算评审', dueDate: '2026-12-31' });

  // 多词 AND：material + finance 只在 task1 的备注里同时出现
  const res = searchAll(store, 'finance');
  assert.deepEqual(res.items.map((x) => x.type).sort(), ['project', 'task'], '备注与项目描述中的英文词都可命中');
  const viaNotes = searchAll(store, 'material finance');
  assert.deepEqual(viaNotes.items.map((x) => x.id), [task1.id]);
  assert.equal(viaNotes.items[0].type, 'task');
  assert.equal(viaNotes.items[0].view, 'tasks');
  assert.equal(SEARCH_TYPE_LABELS.task, '任务');
  assert.equal(SEARCH_VIEWS.note, 'notes');

  const all = searchAll(store, '季度 预算');
  const byType = (type) => all.items.filter((x) => x.type === type);
  assert.deepEqual(byType('task').map((x) => x.id).sort(), [task1.id, task2.id, doneTask.id].sort(), '未删除任务全部命中，多词 AND 排除只有「季度」的任务');
  assert.equal(byType('habit').length, 1);
  assert.equal(byType('note').length, 1);
  const projectHits = byType('project');
  assert.ok(projectHits.some((x) => x.id === project.id && x.typeLabel === '项目'));
  assert.ok(projectHits.some((x) => x.typeLabel === '里程碑' && x.title === '完成季度预算评审'));
  assert.equal(all.items.some((x) => x.id === deletedTask.id), false, '软删除任务不出现在搜索');
  assert.equal(all.counts.task, 3);
  assert.equal(all.counts.project, 2);
  // 排序：标题完全匹配得分最高
  const exact = searchAll(store, '季度预算笔记');
  assert.equal(exact.items[0].title, '季度预算笔记', '标题完全匹配应排第一');
  assert.equal(exact.items[0].type, 'note');

  // 子任务与标签也可命中
  store.transaction((tx) => { const t = tx.get('tasks', task2.id); return tx.put('tasks', { ...t, subtasks: [{ id: 'st1', title: '确认 venza 供应商报价', done: false }] }); });
  const subHit = searchAll(store, 'venza');
  assert.deepEqual(subHit.items.map((x) => x.id), [task2.id]);

  // 文件与文件内容命中
  const files = searchAll(store, '季度 预算').items.filter((x) => x.type === 'file');
  const titles = files.map((x) => `${x.typeLabel}:${x.title}`);
  assert.ok(titles.includes('文件:季度预算-plan.md'), `文件名命中应包含 季度预算-plan.md，实际：${titles.join(', ')}`);
  assert.ok(titles.includes('文件夹:季度预算'), '文件夹名称命中');
  assert.ok(files.some((x) => x.title === 'old.txt' && x.line === 1), '文件内容命中应带行号');
  assert.equal(files.some((x) => x.title === 'binary.bin'), false, '二进制文件不参与内容搜索');
  const contentHit = files.find((x) => x.title === 'old.txt');
  assert.equal(contentHit.rootId, root.id);
  assert.equal(contentHit.rel, 'archive/old.txt');
  assert.match(contentHit.subtitle, /第 1 行/);
  assert.match(contentHit.snippet, /季度预算/);

  // 仅名称 / 限定类型 / type 过滤 / 分页
  const namesOnly = searchAll(store, '季度 预算', { fileContents: false }).items.filter((x) => x.type === 'file');
  assert.ok(namesOnly.every((x) => x.line === undefined), 'fileContents=false 时不读取文件内容');
  assert.ok(!namesOnly.some((x) => x.title === 'old.txt'));
  assert.deepEqual(searchAll(store, 'material', { types: ['habit', 'note'] }).items.map((x) => x.type).sort(), ['note']);
  const limited = searchAll(store, '季度 预算', { limit: 2 });
  assert.equal(limited.items.length, 2);
  assert.equal(limited.truncated, true);
  assert.equal(limited.total, all.total);
  const none = searchAll(store, '   ');
  assert.deepEqual(none.items, []);
  assert.equal(none.total, 0);
  assert.equal(none.truncated, false);
  // 分组
  const groups = groupSearchResults(all.items);
  assert.equal(groups.flatMap(([, items]) => items).length, all.items.length);
  assert.ok(groups.some(([label]) => label === '任务'));
  assert.equal(new Set(groups.map(([label]) => label)).size, groups.length);

  // 删除文件后名称/内容命中都不再出现
  deletePath(store, root.id, 'archive/old.txt');
  const afterDelete = searchAll(store, '季度 预算').items.filter((x) => x.type === 'file');
  assert.ok(!afterDelete.some((x) => x.title === 'old.txt' && x.line));
});

test('全局搜索性能：1 万条记录量级下单次查询远低于 1 秒，结果正确且稳定', (t) => {
  const store = openStoreForPerf(t);
  const t0 = performance.now();
  store.transaction((tx) => {
    for (let i = 0; i < 6000; i += 1) {
      tx.put('tasks', { title: `任务 ${i} 常规工作项`, notes: i % 500 === 0 ? `特别关键词 zephyr 出现在这里 #${i}` : '普通备注 lorem ipsum', status: i % 3 === 0 ? 'done' : 'open', priority: 'medium', tags: i % 7 === 0 ? ['例行'] : [], subtasks: [] });
    }
    for (let i = 0; i < 3000; i += 1) {
      tx.put('notes', { title: `笔记 ${i}`, content: i % 250 === 0 ? `包含 zephyr 与 其他 内容 ${i}` : '一些正文内容', type: 'note', tags: [], pinned: false });
    }
    for (let i = 0; i < 1000; i += 1) {
      tx.put('habits', { name: `习惯 ${i} 每日打卡`, description: i % 100 === 0 ? 'zephyr 习惯描述' : '', days: [], active: true, order: i });
    }
  });
  const insertMs = performance.now() - t0;
  assert.ok(insertMs < 20000, `插入 1 万条记录耗时过长：${insertMs.toFixed(0)}ms`);

  const run = (q) => { const s = performance.now(); const r = searchAll(store, q); return { r, ms: performance.now() - s }; };
  run('预热');
  const a = run('zephyr');
  const b = run('任务 常规');
  const c = run('每日 打卡');
  const d = run('不存在的关键词zzz');
  // 任务 12 + 笔记 12 + 习惯 10，全部命中 zephyr（任务每 500 一个 → 12 个，笔记每 250 一个 → 12 个，习惯每 100 一个 → 10 个）
  assert.deepEqual(a.r.counts, { task: 12, note: 12, habit: 10 });
  assert.equal(a.r.total, 34);
  assert.equal(a.r.truncated, false);
  assert.equal(b.r.counts.task, 6000);
  assert.equal(b.r.items.length, 200, '默认最多返回 200 条');
  assert.equal(b.r.truncated, true);
  assert.equal(c.r.counts.habit, 1000);
  assert.equal(c.r.items.length, 200);
  assert.equal(d.r.total, 0);
  for (const [label, ms] of [['zephyr', a.ms], ['任务 常规', b.ms], ['每日 打卡', c.ms]]) {
    assert.ok(ms < 1000, `查询「${label}」耗时 ${ms.toFixed(1)}ms，应低于 1000ms`);
  }
});

function openStoreForPerf(t) { return openStore(t, tmpDir(t, 'lifeos-c-perf-')); }
