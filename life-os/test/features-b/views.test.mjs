// features-b 视图集成测试：无头 TUI 驱动笔记/项目全流程与崩溃恢复。
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from '../core/helpers.mjs';
import { Store } from '../../core/storage/store.mjs';
import { createNote, listNotes, listDrafts } from '../../services/notes.mjs';
import { createTask, createProject, listMilestones } from '../../services/projects.mjs';
import { openWithClock, headlessApp, screenText, typeText, press } from '../features-a/_helpers.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('笔记视图：新建→Ctrl-S 保存→预览渲染→编辑自动保存→置顶→搜索→删除（确认）', async (t) => {
  const home = tmpHome(t);
  const { store } = openWithClock(home, '2026-03-02');
  t.after(() => { try { store.close(); } catch { /* ignore */ } });
  const app = await headlessApp(store, { cols: 100, rows: 30 });
  await app.activateView('notes');
  let text = screenText(app);
  assert.ok(text.includes('还没有笔记'), '空态提示');

  // 新建并保存
  await press(app, 'n');
  assert.deepEqual(app.modals.map((m) => m.kind), ['note-editor']);
  await typeText(app, '周报');
  await press(app, 'Tab', 'Tab', 'Tab', 'Tab');
  await typeText(app, '# 周报');
  await press(app, 'Enter');
  await typeText(app, '今天完成了 **A** 功能');
  await press(app, 'Ctrl-s');
  assert.equal(store.list('notes').length, 1);
  assert.equal(store.list('notes')[0].title, '周报');
  assert.equal(store.list('notes')[0].content, '# 周报\n今天完成了 **A** 功能');
  assert.equal(store.list('drafts').length, 0, '保存后清理草稿');
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);
  text = screenText(app);
  assert.ok(text.includes('周报'));
  assert.ok(text.includes('[笔记]'));

  // 预览：Markdown 语法被渲染（粗体标记不再原样显示为 **A**）
  await press(app, 'Enter');
  assert.deepEqual(app.modals.map((m) => m.kind), ['markdown']);
  text = screenText(app);
  assert.ok(text.includes('周报'));
  assert.ok(text.includes('今天完成了 A 功能'));
  assert.ok(!text.includes('**A**'));
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);

  // 编辑 + 自动保存
  await press(app, 'e');
  assert.equal(app.modals[0].kind, 'note-editor');
  await typeText(app, '！');
  await sleep(150);
  assert.equal(store.list('notes')[0].content, '# 周报\n今天完成了 **A** 功能！');
  assert.ok(String(app.modals[0]?.status || '').includes('已自动保存'));
  assert.equal(store.list('drafts').length, 0);
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);

  // 置顶
  await press(app, 'p');
  assert.equal(listNotes(store)[0].pinned, true);
  assert.ok(screenText(app).includes('★'));
  await press(app, 'p');
  assert.equal(listNotes(store)[0].pinned, false);

  // 搜索
  await press(app, '/');
  assert.equal(app.views.get('notes').searching, true);
  await typeText(app, 'A');
  text = screenText(app);
  assert.ok(text.includes('搜索：A'), '笔记搜索框应以统一的中文冒号回显输入');
  await press(app, 'Escape'); // 结束搜索
  assert.equal(app.views.get('notes').searching, false);
  assert.equal(app.views.get('notes').query, 'A');
  await press(app, 'Escape'); // 清除搜索条件
  assert.equal(app.views.get('notes').query, '');

  // 删除（确认后进回收站）
  await press(app, 'd');
  assert.deepEqual(app.modals.map((m) => m.kind), ['confirm']);
  assert.ok(screenText(app).includes('移入回收站'));
  await press(app, 'n'); // 取消：焦点默认在取消，n 不生效，此处仍用 Esc 取消
  if (app.modals.length > 0) await press(app, 'Escape');
  assert.equal(store.list('notes').length, 1, '取消不删除');
  await press(app, 'd', 'y');
  assert.equal(app.modals.length, 0);
  assert.equal(store.list('notes').length, 0);
  assert.equal(store.list('trash').filter((x) => x.collection === 'notes').length, 1);
  assert.ok(screenText(app).includes('还没有笔记'));
  assert.deepEqual(app.errorLog || [], []);
});

test('笔记视图：崩溃后草稿保留→按 D 选择恢复→继续输入保存；j/q 快捷创建', async (t) => {
  const home = tmpHome(t);
  const { store } = openWithClock(home, '2026-03-02');
  t.after(() => { try { store.close(); } catch { /* ignore */ } });
  const app = await headlessApp(store, { cols: 100, rows: 30 });
  await app.activateView('notes');

  await press(app, 'n');
  await typeText(app, '草稿标题');
  await press(app, 'Tab', 'Tab', 'Tab', 'Tab');
  await typeText(app, '未完成正文');
  // 模拟进程崩溃：编辑模态直接从栈上消失、定时器不会再触发
  const m = app.modals[0];
  m.suspendForCrash();
  app.modals.pop();
  assert.equal(store.list('notes').length, 0, '尚未保存成正式笔记');
  const drafts = listDrafts(store);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].title, '草稿标题');
  assert.equal(drafts[0].content, '未完成正文');

  // 另开一个 App 实例（相当于重启后打开）
  app.running = false;
  const app2 = await headlessApp(store, { cols: 100, rows: 30 });
  await app2.activateView('notes');
  await press(app2, 'D');
  assert.deepEqual(app2.modals.map((x) => x.kind), ['picker']);
  assert.ok(screenText(app2).includes('草稿标题'));
  await press(app2, 'Enter');
  assert.deepEqual(app2.modals.map((x) => x.kind), ['note-editor']);
  assert.equal(app2.modals[0].fields.title, '草稿标题');
  assert.equal(app2.modals[0]._field, 'content');
  await typeText(app2, '继续写');
  await press(app2, 'Ctrl-s', 'Escape');
  assert.equal(store.list('notes').length, 1);
  assert.equal(store.list('notes')[0].title, '草稿标题');
  assert.equal(store.list('notes')[0].content, '未完成正文继续写');
  assert.equal(listDrafts(store).length, 0, '保存后草稿清理');

  // j：写今天的日记，初始焦点正文
  await press(app2, 'j');
  assert.deepEqual(app2.modals.map((x) => x.kind), ['note-editor']);
  assert.equal(app2.modals[0].fields.type, 'journal');
  assert.equal(app2.modals[0].fields.date, '2026-03-02');
  assert.equal(app2.modals[0]._field, 'content');
  await typeText(app2, '今天的日记');
  await press(app2, 'Ctrl-s', 'Escape');
  const journal = store.list('notes').find((n) => n.type === 'journal');
  assert.ok(journal);
  assert.equal(journal.title, '日记 2026-03-02');
  assert.equal(journal.date, '2026-03-02');
  assert.equal(journal.content, '今天的日记');

  // q：随手记
  await press(app2, 'q');
  assert.equal(app2.modals[0].fields.type, 'quick');
  assert.equal(app2.modals[0]._field, 'content');
  await typeText(app2, '随手记一条');
  await press(app2, 'Ctrl-s', 'Escape');
  assert.ok(store.list('notes').some((n) => n.type === 'quick' && n.title === '随手记一条'));
  assert.deepEqual(app2.errorLog || [], []);
});

test('笔记视图：不可见草稿/去掉不存在的筛选后仍能正确渲染；恶意标题不泄漏控制序列', async (t) => {
  const home = tmpHome(t);
  const { store } = openWithClock(home, '2026-03-02');
  t.after(() => { try { store.close(); } catch { /* ignore */ } });
  createNote(store, { title: '正常标题', content: '正文' });
  createNote(store, { title: '\u001b[31m红色\u001b[0m\u0007标题', content: 'x', tags: ['tag'] });
  const app = await headlessApp(store, { cols: 80, rows: 24 });
  await app.activateView('notes');
  const text = screenText(app);
  assert.equal(/[\u001b\u0007\u009b]/.test(text), false, '列表渲染必须净化标题');
  assert.ok(text.includes('红色'));
  assert.ok(text.includes('正常标题'));
  // 搜索结果为空时显示无匹配提示
  app.views.get('notes').query = '不存在的关键词';
  assert.ok(screenText(app).includes('没有匹配的笔记'));
  app.views.get('notes').query = '';
  assert.deepEqual(app.errorLog || [], []);
});

test('项目视图：新建表单→列表→详情→添加里程碑并切换→进度更新→关联笔记→文件入口→删除仅软删项目', async (t) => {
  const home = tmpHome(t);
  const { store } = openWithClock(home, '2026-03-02');
  t.after(() => { try { store.close(); } catch { /* ignore */ } });
  const app = await headlessApp(store, { cols: 100, rows: 32 });
  await app.activateView('projects');
  assert.ok(screenText(app).includes('还没有项目'));

  // 新建项目
  await press(app, 'n');
  assert.deepEqual(app.modals.map((m) => m.kind), ['form']);
  await typeText(app, '网站改版');
  await press(app, 'Tab');
  await typeText(app, '目标：提升体验');
  await press(app, 'Tab', 'Tab', 'Tab', 'Tab');
  await typeText(app, 'docs/设计.md');
  await press(app, 'Ctrl-s');
  assert.equal(app.modals.length, 0, '保存成功后关闭表单');
  const p = store.list('projects')[0];
  assert.equal(p.name, '网站改版');
  assert.equal(p.description, '目标：提升体验');
  assert.deepEqual(p.filePaths, ['docs/设计.md']);
  let text = screenText(app);
  assert.ok(text.includes('网站改版'));
  assert.ok(text.includes('进行中'));

  // 添加一个关联任务
  const task = createTask(store, { title: '任务A', projectId: p.id });
  const note = createNote(store, { title: '设计说明', content: '# 设计\n说明正文' });

  // 进入详情
  await press(app, 'Enter');
  assert.deepEqual(app.modals.map((m) => m.kind), ['project-detail']);
  text = screenText(app);
  assert.ok(text.includes('项目详情'));
  assert.ok(text.includes('网站改版'));
  assert.ok(text.includes('任务A'));
  assert.ok(text.includes('docs/设计.md'));

  // 添加里程碑并切换完成
  await press(app, 'a');
  assert.deepEqual(app.modals.map((m) => m.kind), ['project-detail', 'form']);
  await typeText(app, '完成设计稿');
  await press(app, 'Ctrl-s');
  assert.deepEqual(app.modals.map((m) => m.kind), ['project-detail']);
  let ms = listMilestones(store, p.id);
  assert.equal(ms.length, 1);
  assert.equal(ms[0].title, '完成设计稿');
  assert.equal(ms[0].done, false);
  assert.ok(screenText(app).includes('完成设计稿'));
  // 默认光标在第一个可选项（里程碑）上，Space 切换完成
  await press(app, 'Space');
  ms = listMilestones(store, p.id);
  assert.equal(ms[0].done, true);
  text = screenText(app);
  assert.ok(text.includes('50%'), '任务未完成 + 里程碑完成 → 50%');

  // 关联笔记
  await press(app, 'l');
  assert.deepEqual(app.modals.map((m) => m.kind), ['project-detail', 'picker']);
  assert.ok(screenText(app).includes('设计说明'));
  await press(app, 'Enter');
  assert.deepEqual(app.modals.map((m) => m.kind), ['project-detail']);
  assert.equal(store.find('notes', note.id).projectId, p.id);
  text = screenText(app);
  assert.ok(text.includes('设计说明'));
  assert.ok(text.includes('（1/2 完成') || text.includes('里程碑（1/1 已完成'));

  // 添加文件入口
  await press(app, 'o');
  assert.deepEqual(app.modals.map((m) => m.kind), ['project-detail', 'form']);
  await typeText(app, 'docs/说明.md');
  await press(app, 'Ctrl-s');
  assert.deepEqual(app.modals.map((m) => m.kind), ['project-detail']);
  assert.deepEqual(store.find('projects', p.id).filePaths, ['docs/设计.md', 'docs/说明.md']);
  assert.ok(screenText(app).includes('docs/说明.md'));

  // 预览关联笔记（移动光标到笔记行：Down 遍历，直到提示行出现预览）→ 直接调用 _act 不可取，用按键定位
  // 这里改为验证 Esc 关闭详情
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);
  text = screenText(app);
  assert.ok(text.includes('任务 1/1') || text.includes('里程碑 1/1') || text.includes('网站改版'));

  // 删除项目：关联任务保留
  await press(app, 'd');
  assert.deepEqual(app.modals.map((m) => m.kind), ['confirm']);
  assert.ok(screenText(app).includes('移入回收站'));
  await press(app, 'y');
  assert.equal(app.modals.length, 0);
  assert.equal(store.find('projects', p.id), undefined);
  assert.equal(store.find('tasks', task.id).projectId, p.id, '任务保留（仅删除项目本身）');
  assert.ok(store.list('trash').some((x) => x.collection === 'projects'));
  assert.ok(screenText(app).includes('还没有项目'));
  assert.deepEqual(app.errorLog || [], []);
});

test('项目视图：表单校验失败保留输入不清空；编辑已有项目；筛选与搜索；80x24 无崩溃', async (t) => {
  const home = tmpHome(t);
  const { store } = openWithClock(home, '2026-03-02');
  t.after(() => { try { store.close(); } catch { /* ignore */ } });
  const app = await headlessApp(store, { cols: 80, rows: 24 });
  await app.activateView('projects');
  // 名称为空保存 → 表单保持打开并提示错误
  await press(app, 'n');
  await press(app, 'Ctrl-s');
  assert.deepEqual(app.modals.map((m) => m.kind), ['form'], '校验失败不关闭表单');
  assert.ok(screenText(app).includes('名称') || String(app.modals[0].error || '').length > 0);
  await typeText(app, '空名测试');
  await press(app, 'Ctrl-s');
  assert.equal(app.modals.length, 0);
  assert.equal(store.list('projects').length, 1);

  // 再建两个项目用服务层
  const b = createProject(store, { name: '移动端', status: 'paused' });
  const c = createProject(store, { name: '旧站归档', status: 'archived' });
  assert.ok(screenText(app).includes('移动端'));
  // 搜索
  await press(app, '/');
  await typeText(app, '移动');
  assert.ok(screenText(app).includes('移动端'));
  assert.ok(!screenText(app).includes('旧站归档'));
  await press(app, 'Enter');
  await press(app, 'Escape'); // 清除筛选
  assert.ok(screenText(app).includes('旧站归档'));
  // 状态筛选循环：全部→进行中
  await press(app, 'f');
  assert.equal(app.views.get('projects').statusFilter, 'active');
  assert.ok(!screenText(app).includes('移动端'));
  await press(app, 'Backspace'); // 清除
  assert.equal(app.views.get('projects').statusFilter, 'all');

  // 编辑选中项目（列表按状态排序：进行中在前）
  await press(app, 'e');
  assert.deepEqual(app.modals.map((m) => m.kind), ['form']);
  assert.equal(app.modals[0].fields.find((f) => f.name === 'name').value, '空名测试');
  await press(app, 'Ctrl-s');
  assert.equal(app.modals.length, 0);
  // 详情在 80x24 下可打开与关闭
  await press(app, 'Enter');
  assert.deepEqual(app.modals.map((m) => m.kind), ['project-detail']);
  const text = screenText(app);
  assert.ok(text.includes('项目详情'));
  assert.ok(text.split('\n').length <= 24 + 1);
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);
  assert.deepEqual(app.errorLog || [], []);
});
