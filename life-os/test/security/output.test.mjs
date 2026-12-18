// 安全测试：终端转义/控制字符/双向文本中和、Markdown 危险协议移除、日志脱敏、扩展入口围栏与故障隔离。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeText, stringWidth, truncateToWidth, padToWidth, wrapText } from '../../core/tui/screen.mjs';
import { sanitizeText as mdSanitize, renderMarkdown, safeUrl } from '../../features/markdown/renderer.mjs';
import { Logger, REDACTED, redactFields, createLogger } from '../../core/storage/logger.mjs';
import { discoverExtensions, ExtensionHost } from '../../features/ux-cross-cutting/extensions.mjs';
import { Store } from '../../core/storage/store.mjs';
import { App } from '../../core/app.mjs';
import { createCoreBus } from '../../core/registry.mjs';
import { registerFeatures } from '../../features/registry.mjs';
import { createTask } from '../../services/tasks.mjs';

function tmpDir(t, prefix = 'lifeos-outsec-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ } });
  return dir;
}

const DANGEROUS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
function assertClean(str, label) {
  assert.ok(!DANGEROUS.test(str), `${label} 仍含控制字符/双向控制符: ${JSON.stringify(str.slice(0, 120))}`);
}

test('sanitizeText：剔除 ESC/CSI/OSC/BEL/C1、控制字符与双向控制符，保留中文/emoji，宽度计算正确', () => {
  const raw = '前\x1b[31m红\x1b[0m中\x1b]0;窗口标题\x07文\x1b]8;;https://evil.example\x1b\\链接\x1b]8;;\x1b\\\u202E反向\u2066隔离\u200F\u061C\u009b2J\x00\x07\x08\r\t后😀';
  for (const fn of [sanitizeText, mdSanitize]) {
    const out = fn(raw);
    assertClean(out, 'sanitizeText');
    for (const ch of ['前', '红', '中', '文', '链', '接', '反', '向', '隔', '离', '后', '😀']) assert.ok(out.includes(ch), `净化后应保留可见字符 ${ch}: ${JSON.stringify(out)}`);
    assert.ok(!out.includes('\n'));
  }
  // keepNewlines 选项
  assert.equal(sanitizeText('a\nb\tc'), 'a b  c');
  assert.equal(sanitizeText('a\nb\tc', { keepNewlines: true }), 'a\nb  c');
  // 换行/制表符单独输入也被中和
  assertClean(sanitizeText('x\r\ny'), 'CRLF');
  // 纯文本原样保留
  assert.equal(sanitizeText('普通文本 with English 123'), '普通文本 with English 123');

  // 显示宽度：中日韩字符占 2 列，净化后按可见宽度截断/填充，不被转义序列干扰
  assert.equal(stringWidth('中文'), 4);
  assert.equal(stringWidth(sanitizeText('\x1b[31m中文\x1b[0mAB')), 6);
  const cut = truncateToWidth('中文中文中文', 5);
  assert.equal(stringWidth(cut) <= 5, true);
  assert.ok(cut.endsWith('…'));
  assert.equal(stringWidth(padToWidth('中文', 10)), 10);
  assert.equal(stringWidth(padToWidth(truncateToWidth('中文', 2), 2)), 2);
  const wrapped = wrapText('a\x1b[31mb\x1b[0m中文', 4);
  for (const line of wrapped) { assertClean(line, 'wrapText'); assert.ok(stringWidth(line) <= 4); }
  assert.ok(wrapped.join('').includes('中文'));
});

test('renderMarkdown：危险协议链接被移除并计入 blockedLinks；只允许 http/https/mailto；输出无终端转义', () => {
  const bad = [
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', '  javascript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)', 'file:///etc/passwd', 'file:///C:/Windows/win.ini',
    'javascript&#58;alert(1)', 'j&#x61;vascript:alert(1)', 'ftp://example.com/x', '//evil.example/x', 'blob:https://evil.example/1',
  ];
  for (const url of bad) assert.equal(safeUrl(url), null, `协议应被拒绝: ${url}`);
  assert.equal(safeUrl('https://example.com/a?b=1&c=2#d'), 'https://example.com/a?b=1&c=2#d');
  assert.equal(safeUrl('http://example.com/'), 'http://example.com/');
  assert.equal(safeUrl('mailto:user@example.com'), 'mailto:user@example.com');
  assert.equal(safeUrl('not a url'), null);
  assert.equal(safeUrl('https://example.com/' + 'a'.repeat(2100)), null);

  const src = [
    '# 标题 <b>加粗</b>',
    '',
    // 含换行的目标无法构成单行链接语法（会按普通文本显示，无 href 可执行），这里只把单行目标放进链接样例；
    // 含换行的目标仍在上面的 safeUrl 循环中被拒绝。
    [bad.filter((u) => !u.includes('\n')).map((u, i) => `[坏链接${i}](${u})`)].join(' '),
    '',
    '[好链接](https://example.com/ok) [邮件](mailto:a@example.com)',
    '',
    '转义注入：\x1b[2J\x1b[31m红\x1b[0m \x1b]52;c;ZGF0YQ==\x07 后\u202E逆序',
    '',
    '<script>alert(1)</script> <img src=x onerror="alert(1)"> <a href="javascript:alert(1)">x</a>',
    '',
    '![图片](javascript:alert(1))',
    '',
    '```js',
    'const s = "\x1b[31mhello\x1b[0m";',
    '```',
  ].join('\n');
  const out = renderMarkdown(src, { width: 78 });
  assert.ok(Array.isArray(out.lines) && out.lines.length > 0);
  assert.ok(out.meta && Array.isArray(out.meta.safeLinks));
  // 只保留安全协议
  assert.deepEqual(out.meta.safeLinks.sort(), ['https://example.com/ok', 'mailto:a@example.com'].sort());
  assert.equal(out.meta.blockedLinks.length >= 14, true, `应拦截所有危险协议，实际拦截 ${out.meta.blockedLinks.length} 个`);
  for (const u of bad.slice(0, 5)) assert.ok(out.meta.blockedLinks.some((b) => b.includes('alert(1)') || b.includes('script')), `blockedLinks 应包含 ${u}`);
  // 整行正文中绝无任何终端控制字符
  const fullText = out.lines.map((l) => l.text).join('\n');
  assertClean(fullText, 'renderMarkdown 输出');
  // 危险链接被移除后，渲染文本里不带出目标地址（只显示被移除提示）
  const linkText = out.lines.map((l) => l.text).join('');
  for (const [label, re] of [['data:text/html', /data:text\/html/i], ['vbscript:', /vbscript:/i], ['file:///', /file:\/\/\//i]]) {
    assert.ok(!linkText.includes('](' + label) && !new RegExp(re.source, 'i').test(out.meta.safeLinks.join(' ')), `安全链接列表不应含 ${label}`);
  }
  // 被移除的链接文本中不残留原始目标（如 javascript:alert(1) 紧随「坏链接0」的提示）。
  // 样例里故意放了一行原始 HTML `<a href="javascript:...">`，它作为字面文本（换行折行后）显示，本身不可执行，单独验证。
  const rawHtmlStart = out.lines.findIndex((l) => l.text.includes('<script>'));
  assert.ok(rawHtmlStart !== -1, '原始 HTML 应作为字面文本出现');
  const htmlOnly = out.lines.slice(rawHtmlStart).filter((l) => /alert\(1\)|onerror|<\/a>|^<|>x<\/a>/.test(l.text)).map((l) => l.text).join('');
  const outsideRawHtml = out.lines.filter((l) => !l.text.includes('<script>') && !/^href="javascript:|^<a href=|onerror=|<\/a>|<a href=/.test(l.text));
  const segmentsOutside = outsideRawHtml.flatMap((l) => l.segments || []).map((s) => s.text).join('');
  const jsMatch = segmentsOutside.match(/[\s\S]{0,60}javascript:[^]{0,30}/i);
  assert.equal(/javascript:/i.test(segmentsOutside), false, `除原始 HTML 字面文本外，正文链接不应残留 javascript: 目标 :: ${jsMatch ? jsMatch[0] : ''} :: lines=${JSON.stringify(outsideRawHtml.filter((l) => /javascript/i.test(l.text)).map((l) => l.text))}`);
  assert.ok(/javascript:/.test(out.meta.blockedLinks.join(' ')), 'javascript: 链接应被记录在 blockedLinks 中');
  assert.ok(fullText.includes('已移除不安全链接'), '危险链接应显示为已移除提示');
  assert.ok(fullText.includes('好链接'));
  // 原始 HTML 一律按普通文本处理（渲染为纯文本行，不产生任何 HTML 元素），未渲染为可执行标记
  assert.ok(out.lines.every((l) => typeof l.text === 'string' && l.text !== undefined));
  assert.equal(out.lines.some((l) => Array.isArray(l.html) || l.dom), false);
  const scriptLine = out.lines.find((l) => l.text.includes('<script>alert(1)</script>'));
  assert.ok(scriptLine, '原始 HTML 应作为字面文本保留在纯文本行中（TUI 中不可执行）');
  assert.equal(scriptLine.kind, 'paragraph');
  assert.ok(scriptLine.segments.every((s) => typeof s.text === 'string' && !s.html));
  // 富文本段落（粗体/代码）保留样式分段
  const hasStyled = out.lines.some((l) => (l.segments || []).some((s) => s.style && s.style !== 'base'));
  assert.ok(hasStyled, '应保留安全的样式分段');
  // 极窄宽度不抛错且无控制字符
  for (const w of [10, 20, 40]) {
    const narrow = renderMarkdown(src, { width: w });
    assertClean(narrow.lines.map((l) => l.text).join('\n'), `宽度 ${w}`);
  }
});

test('真实 TUI 渲染：含 ESC/OSC/双向控制符的任务数据在无头 App 中显示为纯文本，输出不含任何转义序列', async (t) => {
  const home = tmpDir(t);
  const store = Store.open({ home });
  t.after(() => { try { store.close(); } catch { /* 已关闭 */ } });
  createTask(store, { title: '注入\x1b[31m红\x1b[0m\x1b]0;pwn\x07前\u202ebidi' });
  createTask(store, { title: '正常任务', notes: '备注\x1b[2J清除\x1b]52;c;c2VjcmV0\x07' });
  const app = new App({ store, bus: createCoreBus(), interactive: false, cols: 80, rows: 24, env: {} });
  await registerFeatures(app.ctx);
  app.activateView('tasks');
  const screen = app.render();
  const text = screen.toText();
  assertClean(text, 'TUI 帧');
  assert.ok(text.includes('注入'), '注入字符之前的可见文本仍在');
  assert.ok(text.includes('红') && text.includes('前') && text.includes('bidi'), '转义序列被剥离而不是把整行丢掉');
  assert.ok(text.includes('正常任务'));
  assert.ok(!text.includes('pwn'));
  assert.ok(!text.includes('c2VjcmV0'));
  // 逐行宽度不超过终端列数（多宽字符也算对）
  for (const line of text.split('\n')) assert.ok(stringWidth(line) <= 80, `行宽超限: ${stringWidth(line)}`);
  // 切到其他视图再渲染也保持干净
  for (const vid of ['habits', 'planning', 'home', 'journal-notes', 'projects', 'trash', 'settings']) {
    if (!app.views.has(vid)) continue;
    app.activateView(vid);
    assertClean(app.render().toText(), `视图 ${vid}`);
  }
});

test('Logger 脱敏：按键名与按键值（Bearer/sk-/ghp_/AKIA）替换为 [REDACTED]，覆盖嵌套对象、数组、子日志器与日志文件', (t) => {
  const dir = tmpDir(t);
  const fakeKey = 'AKIA' + 'ABCDEFGHIJKLMNOP'; // 运行时拼接，避免源码中出现完整密钥形态
  const sinkLines = [];
  const file = path.join(dir, 'sub', 'test.log');
  const logger = new Logger({ level: 'debug', file, sink: (level, line) => sinkLines.push(line), base: { component: 'auth' } });
  const entry = logger.info('login.attempt', {
    user: 'alice',
    password: 'p@ssw0rd!-secret',
    nested: { token: 'tok-secret-123', sessionId: 'sid-secret', header: `Bearer abcdefghijklmnopqrstuvwxyz` },
    jar: [{ cookie: 'sid=SECRETCOOKIE' }],
    items: ['plain', `leaked ${fakeKey} in text`, 'sk-' + 'abcdefghijklmnopqrstuv'],
    apiKey: 'should-not-appear', privateKey: ['-----BEGIN', 'PRIVATE KEY-----'].join(' '), note: 'Authorization: Bearer zzzzzzzzzzzzzzzzzz',
    count: 3, flag: true,
  });
  assert.equal(entry.password, REDACTED);
  assert.equal(entry.apiKey, REDACTED);
  assert.equal(entry.privateKey, REDACTED);
  assert.equal(entry.nested.token, REDACTED);
  assert.equal(entry.nested.sessionId, REDACTED);
  assert.equal(entry.nested.header, REDACTED);
  assert.equal(entry.jar[0].cookie, REDACTED);
  assert.equal(entry.user, 'alice');
  assert.equal(entry.count, 3);
  assert.equal(entry.flag, true);
  assert.equal(entry.component, 'auth');
  assert.ok(entry.items[1].includes(REDACTED) && entry.items[1].includes('in text'));
  assert.ok(entry.items[2].includes(REDACTED));
  assert.ok(entry.note.includes(REDACTED));
  assert.ok(String(entry.items[1]).startsWith('leaked [REDACTED]'));
  // 序列化后的整行与日志文件中都不含任何原始秘密
  const whole = sinkLines.join('\n');
  for (const secret of ['p@ssw0rd!-secret', 'tok-secret-123', 'sid-secret', 'abcdefghijklmnopqrstuvwxyz', 'SECRETCOOKIE', fakeKey, 'sk-' + 'abcdefghijklmnopqrstuv', 'should-not-appear', 'BEGIN PRIVATE KEY', 'zzzzzzzzzzzzzzzzzz']) {
    assert.ok(!whole.includes(secret), `日志行泄露了秘密: ${secret}`);
    assert.ok(!entry.items[1].includes(fakeKey));
  }
  const fileContent = fs.readFileSync(file, 'utf8');
  assert.ok(fileContent.includes('login.attempt'));
  assert.ok(!fileContent.includes('p@ssw0rd!-secret'));
  assert.ok(!fileContent.includes(fakeKey));
  assert.ok(fileContent.includes(REDACTED));
  // 子日志器继承脱敏与文件
  const child = logger.child({ component: 'child' });
  const childEntry = child.error('child.fail', { secretValue: 'child-secret', detail: 'x' });
  assert.equal(childEntry.secretValue, REDACTED);
  assert.equal(childEntry.component, 'child');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('child-secret'));
  // 级别过滤：silent 不写
  const silent = new Logger({ level: 'silent', sink: () => { throw new Error('不应输出'); } });
  assert.equal(silent.error('noop', { a: 1 }), null);
  // 原始对象不被修改
  const original = { token: 'orig', keep: 'yes', inner: { apiKey: 'k' } };
  const red = redactFields(original);
  assert.equal(original.token, 'orig');
  assert.equal(original.inner.apiKey, 'k');
  assert.equal(red.token, REDACTED);
  assert.equal(red.keep, 'yes');
  assert.equal(red.inner.apiKey, REDACTED);
  // createLogger 默认写到 stateDir/life-os.log
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const l2 = createLogger({ stateDir, level: 'info' });
  l2.warn('warn.event', { authorization: 'Bearer supersecrettokenvalue', ok: 'visible' });
  const l2file = fs.readFileSync(path.join(stateDir, 'life-os.log'), 'utf8');
  assert.ok(l2file.includes('warn.event') && l2file.includes('visible'));
  assert.ok(!l2file.includes('supersecrettokenvalue'));
});

function writeManifest(root, dir, manifest, mainCode) {
  const d = path.join(root, dir);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'extension.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest), 'utf8');
  if (mainCode !== undefined) fs.writeFileSync(path.join(d, (manifest && manifest.main) || 'index.mjs'), mainCode, 'utf8');
  return d;
}

function fakeApp(store) {
  const app = {
    store,
    views: new Map(),
    viewOrder: [],
    activeViewId: null,
    notifications: [],
    loggedErrors: [],
    bus: {
      commands: new Map(),
      register(def) { this.commands.set(def.id, def); return () => this.commands.delete(def.id); },
      unregister(id) { return this.commands.delete(id); },
    },
    registerView(view) {
      this.views.set(view.id, view);
      this.viewOrder.push(view.id);
      this.bus.register({ id: `view.goto.${view.id}`, title: view.title, run: async () => {} });
    },
    activateView(id) { this.activeViewId = id; },
    notify(message, level = 'info') { this.notifications.push({ message, level }); },
    _logError(err) { this.loggedErrors.push(err); },
  };
  return app;
}

test('扩展清单围栏：坏 JSON、缺字段、非法 ID、main 越界（../ 与绝对路径）、缺失入口与重复 ID 均被拒绝并给出告警', (t) => {
  const base = tmpDir(t);
  const extRoot = path.join(base, 'extensions');
  fs.mkdirSync(extRoot, { recursive: true });
  fs.writeFileSync(path.join(base, 'outside-main.mjs'), 'export async function activate() {}\n', 'utf8');
  writeManifest(extRoot, 'good', { id: 'good', name: '好扩展', version: '1.0.0', description: 'ok', main: 'index.mjs' }, 'export async function activate() {}\n');
  writeManifest(extRoot, 'dup', { id: 'good', name: '重复', version: '1.0.0', main: 'index.mjs' }, 'export async function activate() {}\n');
  writeManifest(extRoot, 'broken', '{ this is not json', undefined);
  writeManifest(extRoot, 'noid', { name: '没有 id', version: '1.0.0' }, 'export async function activate() {}\n');
  writeManifest(extRoot, 'badid', { id: 'Bad ID!', name: '非法 id', version: '1.0.0' }, 'export async function activate() {}\n');
  writeManifest(extRoot, 'escape', { id: 'escape', name: '越界 main', version: '1.0.0', main: '../outside-main.mjs' }, undefined);
  writeManifest(extRoot, 'abs', { id: 'abs', name: '绝对路径 main', version: '1.0.0', main: path.join(base, 'outside-main.mjs') }, undefined);
  writeManifest(extRoot, 'missing', { id: 'missing', name: '缺入口', version: '1.0.0', main: 'nope.mjs' }, undefined);
  writeManifest(extRoot, 'notdir', { id: 'notdir', name: '主入口是目录', version: '1.0.0', main: '.' }, undefined);
  // 非目录文件直接忽略不报错
  fs.writeFileSync(path.join(extRoot, 'README.txt'), 'not an extension', 'utf8');

  const { manifests, warnings } = discoverExtensions([extRoot, path.join(base, 'does-not-exist')]);
  assert.deepEqual(manifests.map((m) => m.id), ['good'], `只应发现一个合法清单，实际 ${manifests.map((m) => m.id)}`);
  // 不依赖目录遍历顺序：无论先发现哪个同名清单，最终只保留一个且指向各自目录内的入口
  assert.ok(['好扩展', '重复'].includes(manifests[0].name));
  assert.ok(path.resolve(manifests[0].mainPath).startsWith(path.resolve(manifests[0].dir)));
  assert.equal(path.basename(manifests[0].mainPath), 'index.mjs');
  assert.ok(path.resolve(manifests[0].mainPath).startsWith(path.resolve(extRoot)));
  assert.ok(warnings.length >= 7, `应为每个坏清单给出告警，实际 ${warnings.length}: ${JSON.stringify(warnings)}`);
  const joined = warnings.join('\n');
  assert.ok(/broken|JSON|解析/i.test(joined), '坏 JSON 应有告警');
  assert.ok(/escape|越界|入口|main/i.test(joined), '越界 main 应有告警');
  assert.ok(/dup|重复|good/i.test(joined), '重复 ID 应有告警');
  // 任何告警都不包含外部 main 的实际内容（未执行/未加载）
  assert.ok(!joined.includes('activate()'));
  // 没有合法扩展时返回空清单而不是抛错
  const empty = discoverExtensions([path.join(base, 'nope')]);
  assert.deepEqual(empty.manifests, []);
});

test('扩展故障隔离：激活抛错回滚已注册命令/视图/迁移；命令运行期抛错只记录并通知；禁用后彻底清理；数据迁移幂等且失败不污染数据', async (t) => {
  const base = tmpDir(t);
  const home = path.join(base, 'home');
  fs.mkdirSync(home, { recursive: true });
  const store = Store.open({ home });
  t.after(() => { try { store.close(); } catch { /* 已关闭 */ } });
  const extRoot = path.join(base, 'extensions');
  fs.mkdirSync(extRoot, { recursive: true });

  const goodCode = [
    'export async function activate(api) {',
    '  globalThis.__loGood = globalThis.__loGood || { disposed: 0, activations: 0 };',
    '  globalThis.__loGood.activations++;',
    '  api.registerCommand({ id: "hello", title: "打个招呼", run: async () => { globalThis.__loGood.hello = (globalThis.__loGood.hello || 0) + 1; return "ok"; } });',
    '  api.registerCommand({ id: "boom", title: "出错的命令", run: async () => { throw new Error("命令炸了"); } });',
    '  api.registerView({ id: "ext-good-view", title: "扩展视图", render() {}, handleKey() { return true; } });',
    '  api.registerDataMigration({ id: "add-note", description: "写入一条扩展笔记", migrate(doc) {',
    '    const now = new Date().toISOString();',
    '    doc.collections.notes.push({ id: "note-from-ext", title: "扩展迁移写入", content: "来自扩展", type: "note", date: "2026-01-02", tags: ["ext"], pinned: false, projectId: null, createdAt: now, updatedAt: now, deletedAt: null });',
    '    return doc;',
    '  } });',
    '  api.onDispose(() => { globalThis.__loGood.disposed++; });',
    '  api.notify("扩展已就绪", "info");',
    '}',
  ].join('\n');
  writeManifest(extRoot, 'good', { id: 'good', name: '好扩展', version: '1.0.0', description: '正常扩展', main: 'index.mjs' }, goodCode);

  const badCode = [
    'export async function activate(api) {',
    '  globalThis.__loBad = { disposed: 0 };',
    '  api.registerCommand({ id: "ghost", title: "幽灵命令", run: async () => { globalThis.__loBad.ran = true; } });',
    '  api.registerView({ id: "ext-bad-view", title: "坏扩展视图", render() {}, handleKey() { return true; } });',
    '  api.registerDataMigration({ id: "never", migrate(doc) { doc.collections.tasks.length = 0; return doc; } });',
    '  api.onDispose(() => { globalThis.__loBad.disposed++; });',
    '  throw new Error("激活失败-boom");',
    '}',
  ].join('\n');
  writeManifest(extRoot, 'bad', { id: 'bad', name: '坏扩展', version: '1.0.0', main: 'index.mjs' }, badCode);
  writeManifest(extRoot, 'nomod', { id: 'nomod', name: '没有 activate', version: '1.0.0', main: 'index.mjs' }, 'export const nothing = 1;\n');

  const failingMigration = [
    'export async function activate(api) {',
    '  api.registerDataMigration({ id: "boom-migrate", description: "总是失败", migrate(doc) { throw new Error("迁移炸了"); } });',
    '}',
  ].join('\n');
  writeManifest(extRoot, 'badmig', { id: 'badmig', name: '坏迁移扩展', version: '1.0.0', main: 'index.mjs' }, failingMigration);

  createTask(store, { title: '用户原有任务' });
  const app = fakeApp(store);
  const host = new ExtensionHost({ app, dirs: [extRoot] });
  assert.deepEqual(host.discover().map((m) => m.id).sort(), ['bad', 'badmig', 'good', 'nomod']);

  // 未启用时不加载任何代码
  await host.loadEnabled();
  assert.equal(globalThis.__loGood, undefined, '未启用的扩展代码不应被执行');
  assert.equal(app.bus.commands.size, 0);

  // 启用坏扩展：失败、回滚、记录错误、通知，且未持久化到 enabled
  const badOk = await host.enable('bad');
  assert.equal(badOk, false);
  assert.equal(host.active.has('bad'), false);
  assert.equal(globalThis.__loBad.disposed, 1, '激活失败时应调用已注册的清理函数');
  assert.ok(!app.bus.commands.has('ext.bad.ghost'), '失败扩展的命令应被回滚');
  assert.ok(!app.views.has('ext-bad-view'));
  assert.ok(!host.dataMigrations.has('bad::never'), '失败扩展的迁移应被回滚');
  assert.ok(!store.settings().extensions.enabled.includes('bad'));
  const badErr = host.errors.find((e) => e.extensionId === 'bad' && e.phase === 'activate');
  assert.ok(badErr && /激活失败-boom/.test(badErr.message));
  assert.ok(app.notifications.some((n) => n.level === 'error' && /坏扩展/.test(n.message) && /激活失败-boom/.test(n.message)));
  assert.ok(app.loggedErrors.length >= 1);
  assert.equal(host.list().find((m) => m.id === 'bad').error, '激活失败-boom');
  // 入口缺少 activate：同样失败并记录
  assert.equal(await host.enable('nomod'), false);
  assert.ok(host.errors.some((e) => e.extensionId === 'nomod' && /activate/.test(e.message)));
  // 未知扩展 enable 抛错
  await assert.rejects(() => host.enable('no-such-ext'), /未知扩展/);

  // 启用好扩展
  assert.equal(await host.enable('good'), true);
  assert.equal(host.active.has('good'), true);
  assert.ok(store.settings().extensions.enabled.includes('good'), '启用应持久化');
  assert.equal(typeof app.bus.commands.get('ext.good.hello')?.run, 'function');
  assert.ok(app.views.has('ext-good-view') && app.viewOrder.includes('ext-good-view'));
  assert.ok(app.bus.commands.has('view.goto.ext-good-view'));
  assert.ok(host.dataMigrations.has('good::add-note'));
  assert.ok(!app.bus.commands.has('ext.bad.ghost') && !app.views.has('ext-bad-view'), '坏扩展不残留');
  // 重复启用幂等
  assert.equal(await host.enable('good'), true);
  assert.equal(globalThis.__loGood.activations, 1);

  // 命令：正常执行；抛错被隔离为返回值 false + 记录 + 通知，不冒泡
  const hello = app.bus.commands.get('ext.good.hello');
  assert.equal(await hello.run(app, {}), 'ok');
  assert.equal(globalThis.__loGood.hello, 1);
  const boom = app.bus.commands.get('ext.good.boom');
  const boomResult = await boom.run(app, {});
  assert.equal(boomResult, false);
  const cmdErr = host.errors.find((e) => e.extensionId === 'good' && e.phase === 'command');
  assert.ok(cmdErr && /命令炸了/.test(cmdErr.message));
  assert.ok(app.notifications.some((n) => n.level === 'error' && /扩展命令执行失败/.test(n.message) && /命令炸了/.test(n.message)));
  assert.equal(app.notifications.some((n) => n.message.includes('undefined')), false);

  // 数据迁移：好扩展执行一次且幂等
  const r1 = host.runDataMigrations();
  assert.deepEqual(r1.applied, ['good::add-note']);
  assert.ok(r1.appliedAll.includes('good::add-note'));
  assert.ok(store.find('notes', 'note-from-ext'), '迁移应写入笔记');
  const r2 = host.runDataMigrations();
  assert.deepEqual(r2.applied, []);
  assert.equal(store.list('notes').filter((n) => n.id === 'note-from-ext').length, 1, '幂等：不重复写入');

  // 迁移失败：记录错误但不应用、不清空数据、不影响 store 中已有数据
  assert.equal(await host.enable('badmig'), true);
  const before = store.exportDocument();
  const r3 = host.runDataMigrations();
  assert.ok(!r3.applied.includes('badmig::boom-migrate'));
  const migErr = host.errors.find((e) => e.extensionId === 'badmig' && e.phase === 'migrate');
  assert.ok(migErr && /迁移炸了/.test(migErr.message));
  const metaAfter = store.find('meta', 'meta');
  assert.ok(!(metaAfter.extensionMigrations || []).includes('badmig::boom-migrate'), '失败迁移不应记为已应用');
  assert.ok(metaAfter.extensionMigrations.includes('good::add-note'));
  assert.deepEqual(store.exportDocument().collections, before.collections, '失败迁移不应改动任何集合');

  // 禁用：命令/视图/迁移/清理函数全部移除；若当前正处于该扩展视图则切回
  app.viewOrder.unshift('tasks');
  app.activeViewId = 'ext-good-view';
  assert.equal(await host.disable('good'), true);
  assert.equal(globalThis.__loGood.disposed, 1);
  assert.equal(host.active.has('good'), false);
  assert.ok(!app.bus.commands.has('ext.good.hello') && !app.bus.commands.has('ext.good.boom'));
  assert.ok(!app.views.has('ext-good-view') && !app.viewOrder.includes('ext-good-view'));
  assert.ok(!app.bus.commands.has('view.goto.ext-good-view'));
  assert.ok(!host.dataMigrations.has('good::add-note'));
  assert.ok(!store.settings().extensions.enabled.includes('good'));
  assert.equal(app.activeViewId, 'tasks', '活动视图指向被移除的扩展视图时应回退');
  // 已执行的迁移 key 保留在 meta，重新启用不会重复执行
  assert.equal(await host.enable('good'), true);
  assert.deepEqual(host.runDataMigrations().applied, []);
  assert.equal(store.list('notes').filter((n) => n.id === 'note-from-ext').length, 1);
  host.disposeAll();
  assert.equal(host.active.size, 0);
  assert.ok(!app.bus.commands.has('ext.good.hello'));
});
