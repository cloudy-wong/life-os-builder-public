// features-c 代码阅读：语言识别、逐行高亮不丢字符、大纲、查找、跳行、项目扫描（默认忽略/ .gitignore / 符号链接）与只读保证。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  detectLanguage, highlightLines, outlineCode, searchInLines, parseGoToLine, parseGitignore, isIgnoredPath,
  scanProject, projectStats, searchProject, projectOutline, DEFAULT_IGNORE_DIRS,
} from '../../services/code.mjs';
import { tmpDir, withRoot } from './_helpers.mjs';

function joinTokens(tokens) {
  return tokens.map((t) => t.text).join('');
}

test('语言识别：常见扩展名、特殊文件名与未知类型回退为纯文本', () => {
  assert.equal(detectLanguage('app.mjs').id, 'javascript');
  assert.equal(detectLanguage('Page.tsx').id, 'javascript');
  assert.equal(detectLanguage('README.md').id, 'markdown');
  assert.equal(detectLanguage('main.py').id, 'python');
  assert.equal(detectLanguage('theme.css').id, 'css');
  assert.equal(detectLanguage('data.json').id, 'json');
  assert.equal(detectLanguage('index.html').id, 'html');
  assert.equal(detectLanguage('query.sql').id, 'sql');
  assert.equal(detectLanguage('lib.rs').id, 'rust');
  assert.equal(detectLanguage('main.go').id, 'go');
  assert.equal(detectLanguage('Dockerfile').label, 'Dockerfile');
  assert.equal(detectLanguage('notes.unknown').id, 'plain');
});

test('逐行语法高亮：JavaScript / Markdown / Python / CSS 的词元拼接后与原行完全一致，且识别注释、关键字、字符串', () => {
  const js = ['// 注释', 'const x = "hi";', '/* 块注释', '仍在注释中', '*/ const y = 42;', 'function greet(name) {'];
  const toks = highlightLines(js, 'javascript');
  assert.equal(toks.length, js.length);
  toks.forEach((line, i) => assert.equal(joinTokens(line), js[i], `第 ${i + 1} 行高亮不得丢失或新增字符`));
  assert.ok(toks[0].some((t) => t.style === 'codeComment'));
  assert.ok(toks[1].some((t) => t.style === 'codeKeyword'));
  assert.ok(toks[1].some((t) => t.style === 'codeString'));
  assert.ok(toks[2].concat(toks[3]).some((t) => t.style === 'codeComment'));
  assert.ok(toks[4].some((t) => t.style === 'codeComment' && t.text.includes('*/')));
  assert.ok(toks[5].some((t) => t.style === 'codeKeyword'));

  const md = ['# 标题', '正文 **加粗** 与 `inline`', '- 列表项', '```js', 'const a = 1;', '```'];
  const mdTok = highlightLines(md, 'markdown');
  mdTok.forEach((line, i) => assert.equal(joinTokens(line), md[i]));
  assert.ok(mdTok[0].some((t) => t.style === 'codeTitle' && t.text === '标题'));
  assert.ok(mdTok[4].every((t) => t.style === 'codeString'), '围栏内代码整体按字符串着色');
  assert.ok(mdTok[1].some((t) => t.style === 'codeKeyword' && t.text.includes('**加粗**')));

  const py = ['def foo(x):', '    # 注释', '    return "v" + x'];
  const pyTok = highlightLines(py, 'python');
  pyTok.forEach((line, i) => assert.equal(joinTokens(line), py[i]));
  assert.ok(pyTok[0].some((t) => t.style === 'codeKeyword'));
  assert.ok(pyTok[1].some((t) => t.style === 'codeComment'));

  const css = ['/* 注释 */', '.box {', '  color: red;', '}'];
  const cssTok = highlightLines(css, 'css');
  cssTok.forEach((line, i) => assert.equal(joinTokens(line), css[i]));
  assert.ok(cssTok[0].some((t) => t.style === 'codeComment'));

  const plain = ['纯文本 abc 123'];
  assert.deepEqual(highlightLines(plain, 'plain'), [[{ text: plain[0], style: null }]]);
});

test('代码大纲：Markdown 标题跳过围栏、JavaScript 函数/类/方法、Python def/class 带缩进层级', () => {
  const md = ['# 标题', '## 小节', '```', '# 围栏内不算标题', '```', '### 深处'];
  const mdOut = outlineCode(md, 'markdown');
  assert.deepEqual(mdOut.map((x) => x.title), ['标题', '小节', '深处']);
  assert.deepEqual(mdOut.map((x) => x.line), [0, 1, 5]);
  assert.deepEqual(mdOut.map((x) => x.level), [1, 2, 3]);

  const js = [
    '// 文件注释',
    'export class Greeter {',
    '  greet(name) {',
    '    return name;',
    '  }',
    '}',
    'export async function loadData(url) {',
    '  return fetch(url);',
    '}',
    'const helper = (x) => x + 1;',
  ];
  const jsOut = outlineCode(js, 'javascript');
  const titles = jsOut.map((x) => x.title);
  assert.ok(titles.includes('class Greeter'));
  assert.ok(titles.includes('greet()'));
  assert.ok(titles.includes('loadData()'));
  assert.ok(titles.includes('helper()'));
  assert.equal(jsOut.find((x) => x.title === 'loadData()').line, 6);

  const py = ['class Store:', '    def save(self):', '        pass', 'def top():', '    pass'];
  const pyOut = outlineCode(py, 'python');
  assert.deepEqual(pyOut.map((x) => x.title), ['Store', 'save()', 'top()']);
  assert.deepEqual(pyOut.map((x) => x.level), [1, 2, 1]);
  assert.equal(pyOut[2].line, 3);
});

test('行内查找与跳行解析：忽略大小写/区分大小写、空查询、每行多次命中、越界报错', () => {
  const lines = ['Hello world', 'hello HELLO hello', 'nothing here', 'xhellox'];
  const ci = searchInLines(lines, 'hello');
  assert.deepEqual(ci.map((r) => [r.line, r.col]), [[1, 1], [2, 1], [2, 7], [2, 13], [4, 2]]);
  const cs = searchInLines(lines, 'Hello', { caseSensitive: true });
  assert.deepEqual(cs.map((r) => [r.line, r.col]), [[1, 1]]);
  assert.deepEqual(searchInLines(lines, ''), []);
  assert.deepEqual(searchInLines(lines, '   '), []);
  assert.equal(searchInLines(Array(50).fill('aa'), 'aa', { maxResults: 3 }).length, 3);
  const many = searchInLines(['a a a a a a a a'], 'a');
  assert.ok(many.length <= 5, '同一行最多返回 5 个命中以免刷屏');

  assert.equal(parseGoToLine('42', 100), 42);
  assert.equal(parseGoToLine(':42', 100), 42);
  assert.equal(parseGoToLine('L42', 100), 42);
  assert.equal(parseGoToLine(' 7 ', 10), 7);
  for (const bad of ['', 'abc', '1.5', '0', '101', '-1']) {
    assert.throws(() => parseGoToLine(bad, 100), (e) => e.code === 'VALIDATION', `非法输入应报错：${JSON.stringify(bad)}`);
  }
});

test('.gitignore 解析：注释、取反、仅目录、通配符；默认忽略目录列表覆盖常见产物目录', () => {
  const rules = parseGitignore('# 注释\n\n*.log\n!important.log\nvendor/\nsecret.txt\n');
  assert.equal(rules.length, 4);
  assert.equal(isIgnoredPath('a.log', 'a.log', false, rules), true);
  assert.equal(isIgnoredPath('important.log', 'important.log', false, rules), false);
  assert.equal(isIgnoredPath('vendor', 'vendor', true, rules), true);
  assert.equal(isIgnoredPath('vendor', 'vendor', false, rules), false);
  assert.equal(isIgnoredPath('secret.txt', 'secret.txt', false, rules), true);
  assert.equal(isIgnoredPath('keep.txt', 'keep.txt', false, rules), false);
  const glob = parseGitignore('*.tmp\n?.bak\n');
  assert.equal(isIgnoredPath('x.tmp', 'x.tmp', false, glob), true);
  assert.equal(isIgnoredPath('dir/x.tmp', 'x.tmp', false, glob), true);
  assert.equal(isIgnoredPath('a.bak', 'a.bak', false, glob), true);
  assert.equal(isIgnoredPath('ab.bak', 'ab.bak', false, glob), false);
  for (const d of ['node_modules', '.git', 'dist', 'build', '__pycache__']) assert.ok(DEFAULT_IGNORE_DIRS.includes(d));
});

test('项目扫描与统计：默认忽略 + .gitignore + 符号链接跳过 + 二进制/大文件安全跳过，全程只读', (t) => {
  const base = tmpDir(t);
  const { store, root, rootDir } = withRoot(t, base);
  const put = (rel, content) => { const abs = path.join(rootDir, ...rel.split('/')); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, content); };
  put('README.md', '# 项目\n说明文字\n');
  put('src/app.js', '// 入口\nfunction main() {\n  console.log("hello world");\n}\nmodule.exports = { main };\n');
  put('src/util.py', 'def add(a, b):\n    return a + b\n');
  put('src/style.css', '.a {\n  color: red;\n}\n');
  put('src/data.json', '{"key":"value"}');
  put('src/blob.bin', Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04, 0xFF]));
  put('notes/keep.txt', 'hello world\nnothing\n');
  put('node_modules/pkg/index.js', 'should be ignored\n');
  put('.git/config', '[core]\n');
  put('dist/bundle.js', 'ignored build\n');
  put('build/out.css', '.x{}');
  put('.gitignore', '*.log\n!important.log\n');
  put('debug.log', 'ignored log\n');
  put('important.log', 'please keep me\n');
  let linked = 0;
  try { fs.symlinkSync(path.join(rootDir, 'src', 'app.js'), path.join(rootDir, 'link-to-app.js')); linked = 1; } catch { linked = 0; }

  const before = { rev: store.revision, files: fs.readdirSync(rootDir).sort() };
  const scan = scanProject(store, root.id, '');
  assert.ok(scan.files.includes('src/app.js'));
  assert.ok(scan.files.includes('src/util.py'));
  assert.ok(scan.files.includes('notes/keep.txt'));
  assert.ok(scan.files.includes('README.md'));
  assert.ok(scan.files.includes('important.log'), '被 ! 取反的 .gitignore 规则应保留文件');
  assert.ok(!scan.files.includes('debug.log'), '.gitignore 中的 *.log 应被忽略');
  assert.ok(!scan.files.some((f) => f.includes('node_modules')), '默认忽略 node_modules');
  assert.ok(!scan.files.some((f) => f.includes('dist/')), '默认忽略 dist');
  assert.ok(!scan.files.some((f) => f.includes('.git/')));
  assert.ok(!scan.dirs.includes('node_modules'));
  assert.ok(scan.dirs.includes('src'));
  assert.ok(scan.ignored >= 3, `应统计忽略项，实际 ${scan.ignored}`);
  if (linked) {
    assert.equal(scan.symlinkSkipped, 1);
    assert.ok(!scan.files.includes('link-to-app.js'), '符号链接文件不能被扫描');
  }
  // 子目录扫描
  const sub = scanProject(store, root.id, 'src');
  assert.ok(sub.files.includes('src/app.js'));
  assert.ok(!sub.files.includes('README.md'));
  // 截止上限：maxEntries 截断标记
  const limited = scanProject(store, root.id, '', { maxEntries: 2 });
  assert.equal(limited.truncated, true);

  const stats = projectStats(store, root.id, '');
  assert.equal(stats.textFiles >= 6, true, `textFiles=${stats.textFiles}`);
  assert.ok(stats.binaryFiles >= 1);
  assert.equal(stats.dirs, scan.dirs.length);
  assert.equal(stats.files, scan.files.length);
  assert.ok(stats.totalLines >= 10);
  const langs = Object.fromEntries(stats.languages.map((l) => [l.id, l]));
  assert.ok(langs.javascript && langs.javascript.files >= 1 && langs.javascript.lines >= 3);
  assert.ok(langs.python && langs.python.lines >= 2);
  assert.ok(langs.markdown && langs.markdown.files >= 1);
  assert.equal(stats.truncated, false);
  assert.ok(stats.symlinkSkipped === linked);

  // 只读：没有写文件、没有推进存储版本
  const after = { rev: store.revision, files: fs.readdirSync(rootDir).sort() };
  assert.equal(after.rev, before.rev);
  assert.deepEqual(after.files, before.files);
});

test('项目内搜索与大纲：多关键词同一行 AND、区分大小写、跳过二进制、只读打开不修改文件', (t) => {
  const base = tmpDir(t);
  const { store, root, rootDir } = withRoot(t, base);
  const put = (rel, content) => { const abs = path.join(rootDir, ...rel.split('/')); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, content); };
  put('src/a.js', 'function helloWorld() {}\nconst msg = "Hello world";\nconst hello = 1; // world\n');
  put('src/b.py', 'class Engine:\n    def run(self):\n        pass\ndef helper():\n    return 1\n');
  put('docs/guide.md', '# 使用说明\n## 安装\n正文\n## 常见问题\n');
  put('src/raw.bin', Buffer.from('hello world\u0000binary'));
  put('.gitignore', 'ignored.js\n');
  put('ignored.js', 'function hidden() { hello world }\n');

  const res = searchProject(store, root.id, '', 'hello world');
  assert.ok(res.results.length >= 1);
  for (const r of res.results) {
    assert.match(r.text.toLowerCase(), /hello/);
    assert.match(r.text.toLowerCase(), /world/);
    assert.equal(r.rel.includes('ignored.js'), false);
    assert.notEqual(r.rel, 'src/raw.bin');
  }
  const hit = res.results.find((r) => r.rel === 'src/a.js' && r.line === 1);
  assert.ok(hit, '关键词在同一行才命中');
  assert.equal(hit.col, 10);
  assert.equal(hit.name, 'a.js');
  assert.equal(hit.lang, 'javascript');
  const cs = searchProject(store, root.id, '', 'Hello world', { caseSensitive: true });
  assert.deepEqual(cs.results.map((r) => [r.rel, r.line]), [['src/a.js', 2]]);
  assert.deepEqual(searchProject(store, root.id, '', '   ').results, []);
  assert.ok(res.results.every((r) => r.rel !== 'src/raw.bin'), '二进制文件不参与搜索');

  const outline = projectOutline(store, root.id, '');
  const rels = outline.groups.map((g) => g.rel);
  assert.ok(rels.includes('src/a.js'));
  assert.ok(rels.includes('src/b.py'));
  assert.ok(rels.includes('docs/guide.md'));
  const jsGroup = outline.groups.find((g) => g.rel === 'src/a.js');
  assert.ok(jsGroup.items.some((it) => it.title === 'helloWorld()'));
  const mdGroup = outline.groups.find((g) => g.rel === 'docs/guide.md');
  assert.deepEqual(mdGroup.items.map((it) => it.title), ['使用说明', '安装', '常见问题']);
  const pyGroup = outline.groups.find((g) => g.rel === 'src/b.py');
  assert.ok(pyGroup.items.some((it) => it.title === 'Engine'));
  assert.ok(pyGroup.items.some((it) => it.title === 'run()'));

  // 限定到子目录
  const subOutline = projectOutline(store, root.id, 'src');
  assert.ok(subOutline.groups.every((g) => g.rel.startsWith('src/')));
  assert.ok(subOutline.filesRead >= 2);
});
