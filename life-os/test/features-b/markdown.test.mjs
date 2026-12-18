// features-b：安全 Markdown 渲染器与预览模态测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpHome } from '../core/helpers.mjs';
import { openWithClock, headlessApp, press } from '../features-a/_helpers.mjs';
import { sanitizeText, safeUrl, renderMarkdown } from '../../features/markdown/renderer.mjs';
import { MarkdownViewerModal } from '../../features/markdown/viewer.mjs';
import { stringWidth } from '../../core/tui/screen.mjs';

test('sanitizeText 去除 ANSI/控制字符/BEL 与双向覆盖字符', () => {
  const dirty = 'a\u001b[31mred\u001b[0m\u0007b\u009b2J\u202eabc\u2066d';
  const clean = sanitizeText(dirty);
  assert.equal(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(clean), false);
  assert.ok(clean.includes('abc'));
  // 转义字符被移除后，残留的 "[31m" 只是普通可见字符，不再是控制序列
  assert.equal(clean.includes('\u001b'), false);
  assert.equal(sanitizeText('x\ny'), 'x y');
  assert.equal(sanitizeText('x\ny', { keepNewlines: true }), 'x\ny');
  assert.equal(sanitizeText(null), '');
});

test('safeUrl 仅允许 http/https/mailto，拒绝脚本协议与畸形地址', () => {
  assert.equal(safeUrl('https://example.com/a?b=1#c'), 'https://example.com/a?b=1#c');
  assert.equal(safeUrl('http://example.org/x'), 'http://example.org/x');
  assert.equal(safeUrl('mailto:me@example.com'), 'mailto:me@example.com');
  for (const bad of [
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)', 'file:///etc/passwd', 'ftp://example.com/x', '//example.com', '/relative', 'example.com',
    'https://exa mple.com', 'https://example.com/"onmouseover', 'mailto:not-an-email', '', null, 42,
  ]) {
    assert.equal(safeUrl(bad), null, `应拒绝 ${String(bad)}`);
  }
});

test('renderMarkdown 渲染标题/强调/列表/引用/代码块/表格并记录元数据', () => {
  const source = [
    '# 一级标题', '', '## 二级标题', '',
    '这是 **粗体** 和 *斜体* 与 `行内代码`，还有 [安全链接](https://example.com/doc)。', '',
    '- 项目一', '- 项目二', '  - 子项', '', '1. 第一步', '2. 第二步', '',
    '> 引用文字', '',
    '```js', 'const a = 1;', 'const b = a + 1;', '```', '',
    '| 名称 | 数值 |', '| --- | --- |', '| 甲 | 1 |',
  ].join('\n');
  const r = renderMarkdown(source, { width: 70 });
  const text = r.lines.map((l) => l.text).join('\n');
  for (const needle of ['一级标题', '二级标题', '粗体', '斜体', '行内代码', '项目一', '子项', '第一步', '引用文字', 'const a = 1;', 'const b = a + 1;', '甲', '安全链接']) {
    assert.ok(text.includes(needle), `渲染结果缺少：${needle}`);
  }
  assert.deepEqual(r.meta.headings.map((h) => h.level), [1, 2]);
  assert.ok(r.meta.safeLinks.includes('https://example.com/doc'));
  assert.equal(r.meta.codeBlocks, 1);
  assert.equal(r.meta.tables, 1);
  assert.equal(r.meta.blockedLinks.length, 0);
  // 每行显示宽度不超过给定宽度（宽字符按 2 列）
  for (const line of r.lines) assert.ok(stringWidth(line.text) <= 70, `行过宽: ${line.text}`);
});

test('renderMarkdown 阻断不安全链接但保留可读文本', () => {
  const r = renderMarkdown('点 [这里](javascript:alert(1)) 或 [数据](data:text/html,<b>x</b>) 或 [文件](file:///C:/x) 或 [正常](https://example.com/ok)', { width: 80 });
  const text = r.lines.map((l) => l.text).join('\n');
  assert.ok(text.includes('已移除不安全链接'));
  assert.ok(text.includes('正常'));
  assert.equal(r.meta.blockedLinks.length, 3);
  assert.deepEqual(r.meta.safeLinks, ['https://example.com/ok']);
  assert.equal(/javascript:/i.test(text), false);
  assert.equal(text.includes('file:///'), false);
});

test('renderMarkdown 对恶意 ANSI/OSC 序列/控制字符做剥除，不输出控制序列', () => {
  const hostile = '正常\u001b[31m红色\u001b[0m\u001b]0;窗口标题\u0007\u001b]8;;https://evil.example\u001b\\链接\u001b]8;;\u001b\\\u009b2J尾\u202e反转';
  const r = renderMarkdown(hostile, { width: 80 });
  const joined = r.lines.map((l) => l.text).join('\n') + r.lines.map((l) => (l.segments || []).map((s) => s.text).join('')).join('\n');
  assert.equal(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(joined), false, '不得包含 ESC/BEL/C1/双向控制字符');
  assert.ok(joined.includes('正常'));
  assert.ok(joined.includes('反转'));
  for (const line of r.lines) for (const seg of line.segments || []) assert.equal(/[\u001b\u0007\u009b]/.test(seg.text), false);
});

test('renderMarkdown 将 HTML 当纯文本显示（不解释、不执行、不解析为标签）', () => {
  const r = renderMarkdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>', { width: 80 });
  const text = r.lines.map((l) => l.text).join('\n');
  assert.ok(text.includes('<script>alert(1)</script>'));
  assert.ok(text.includes('<img src=x onerror=alert(1)>'));
  // 所有文本均为纯文本段，无 html 类样式/段
  for (const line of r.lines) for (const seg of line.segments || []) assert.notEqual(seg.style, 'html');
  assert.equal(r.meta.safeLinks.length, 0);
});

test('renderMarkdown 对超长行/超长输入做硬折行且不卡死，空输入安全', () => {
  const long = '长'.repeat(1200) + 'a'.repeat(800);
  const r = renderMarkdown(long, { width: 40 });
  assert.ok(r.lines.length >= 60, `应折成很多行，实际 ${r.lines.length}`);
  for (const line of r.lines) assert.ok(stringWidth(line.text) <= 40, `行过宽(${stringWidth(line.text)}): ${line.text.slice(0, 20)}`);
  assert.ok(r.lines.map((l) => l.text).join('').includes('长'.repeat(50)));
  assert.deepEqual(renderMarkdown('', { width: 80 }).lines, []);
  assert.deepEqual(renderMarkdown('   \n\n  ').lines, []);
  const rw = renderMarkdown('x'.repeat(50), { width: 1 });
  for (const line of rw.lines) assert.ok(stringWidth(line.text) <= 8);
});

test('renderMarkdown 未闭合代码块安全闭合并给出警告', () => {
  const r = renderMarkdown('```python\ndef f():\n    return 1\n\nprint(f())', { width: 60 });
  assert.equal(r.meta.codeBlocks, 1);
  assert.ok(Array.isArray(r.meta.warnings) && r.meta.warnings.length >= 1, '应包含未闭合围栏警告');
  const text = r.lines.map((l) => l.text).join('\n');
  assert.ok(text.includes('def f():'));
  assert.ok(text.includes('print(f())'));
  // 不抛出即通过；后续普通段落仍能正常渲染
  const r2 = renderMarkdown('~~~\nlet x = 1\n~~~\n\n# 后续', { width: 60 });
  assert.ok(r2.lines.map((l) => l.text).join('\n').includes('后续'));
  // 超长未闭合内容不崩溃
  const r3 = renderMarkdown('```\n' + 'y'.repeat(5000), { width: 50 });
  assert.equal(r3.meta.codeBlocks, 1);
  for (const line of r3.lines) assert.ok(stringWidth(line.text) <= 50);
});

test('MarkdownViewerModal 渲染、滚动、跳首尾与 Esc 关闭', async (t) => {
  const home = tmpHome(t);
  const { store } = openWithClock(home, '2026-03-02');
  t.after(() => { try { store.close(); } catch { /* ignore */ } });
  const app = await headlessApp(store, { cols: 80, rows: 24 });
  const source = Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行内容`).join('\n\n');
  app.openModal(new MarkdownViewerModal({ title: '预览测试', source }));
  let text = app.render().toText();
  assert.ok(text.includes('预览测试'));
  assert.ok(text.includes('第 1 行内容'));
  assert.ok(!text.includes('第 60 行内容'));
  assert.ok(text.includes('行 1-'));
  await press(app, 'PageDown');
  await press(app, 'PageDown');
  await press(app, 'PageDown');
  const mid = app.modals[0].scroll;
  assert.ok(mid > 0, 'PageDown 应向下滚动');
  await press(app, 'G');
  text = app.render().toText();
  assert.ok(text.includes('第 60 行内容'), 'G 应跳到末尾');
  await press(app, 'g');
  assert.equal(app.modals[0].scroll, 0);
  await press(app, 'Down', 'j');
  assert.equal(app.modals[0].scroll, 2);
  await press(app, 'Up', 'k');
  assert.equal(app.modals[0].scroll, 0);
  await press(app, 'Escape');
  assert.equal(app.modals.length, 0);
});

test('MarkdownViewerModal 在 80x24 下对恶意内容不泄漏控制序列', async (t) => {
  const home = tmpHome(t);
  const { store } = openWithClock(home, '2026-03-02');
  t.after(() => { try { store.close(); } catch { /* ignore */ } });
  const app = await headlessApp(store, { cols: 80, rows: 24 });
  const hostile = '# 标题\u001b[2J\n\n' + '\u001b[31m红'.repeat(200) + '\u0007\u001b]0;pwned\u0007\n\n[bad](javascript:alert(1))';
  app.openModal(new MarkdownViewerModal({ title: '恶意预览', source: hostile }));
  const text = app.render().toText();
  assert.equal(/[\u001b\u0007\u009b]/.test(text), false);
  await press(app, 'PageDown', 'PageDown');
  assert.equal(/[\u001b\u0007\u009b]/.test(app.render().toText()), false);
  // 滚动到末尾后，被阻断的链接显示为可见提示文本而非可执行地址
  for (let i = 0; i < 80; i++) await press(app, 'PageDown');
  const bottom = app.render().toText();
  assert.ok(bottom.includes('已移除不安全链接'));
  assert.equal(/javascript:/i.test(bottom), false);
});
