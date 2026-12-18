// features-c 扩展机制：清单发现与路径校验、示例扩展开关/命令/数据迁移只执行一次、禁用清理、重启保持；
// 错误隔离：激活失败回滚、命令运行期失败不拖垮应用、非法/失败的迁移被记录并跳过。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CommandBus } from '../../core/tui/command-bus.mjs';
import { discoverExtensions, ExtensionHost } from '../../features/ux-cross-cutting/extensions.mjs';
import { tmpDir, openStore } from './_helpers.mjs';

const WORKSPACE = path.resolve(process.cwd());

/** 与真实 App 等价的宿主替身：命令总线 + 视图注册/移除 + 通知记录。 */
function makeApp(store) {
  const bus = new CommandBus();
  const views = new Map();
  const viewOrder = [];
  const notifications = [];
  const app = {
    store, bus, views, viewOrder, notifications, activeViewId: null,
    notify(message, level = 'info') { notifications.push({ message: String(message), level }); },
    registerView(view) {
      views.set(view.id, view);
      viewOrder.push(view.id);
      bus.register({ id: `view.goto.${view.id}`, title: `转到视图：${view.title}`, group: '导航', views: '*', run: async (a) => { await a.activateView(view.id); } });
    },
    async activateView(id) { app.activeViewId = id; },
    async runCommand(id, args) {
      const cmd = bus.get(id);
      if (!cmd) throw new Error(`unknown command ${id}`);
      let ok;
      try { ok = await cmd.run(app, args); } catch (err) { ok = { threw: true, err }; }
      bus.history.push({ id, ok });
      return ok;
    },
  };
  return app;
}

function writeExt(root, dirName, manifest, mainSource) {
  const dir = path.join(root, dirName);
  fs.mkdirSync(dir, { recursive: true });
  if (manifest !== null) fs.writeFileSync(path.join(dir, 'extension.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  if (mainSource !== undefined) fs.writeFileSync(path.join(dir, 'index.mjs'), mainSource);
  return dir;
}

test('扩展清单发现：合法/缺省入口、非法 id、损坏 JSON、重复 id、入口路径越界与缺失入口都被警告并忽略', (t) => {
  const base = tmpDir(t);
  const dirA = path.join(base, 'a');
  const dirB = path.join(base, 'b');
  writeExt(dirA, 'good', { id: 'good-ext', name: '好扩展', version: '2.1.0', description: '演示' }, 'export async function activate(){}\n');
  writeExt(dirA, 'default-main', { id: 'default-main' }, 'export async function activate(){}\n');
  writeExt(dirA, 'no-manifest', null, 'export async function activate(){}\n');
  writeExt(dirA, 'bad-json', '{not json', 'x');
  writeExt(dirA, 'bad-id', { id: 'Bad ID!' }, 'export async function activate(){}\n');
  writeExt(dirA, 'traversal', { id: 'traversal', main: '../../evil.mjs' }, 'x');
  writeExt(dirA, 'missing-main', { id: 'missing-main', main: 'nope.mjs' }, undefined);
  writeExt(dirB, 'dup', { id: 'good-ext', name: '重复的' }, 'export async function activate(){}\n');
  fs.writeFileSync(path.join(base, 'evil.mjs'), 'export async function activate(){}\n');

  const { manifests, warnings } = discoverExtensions([dirA, dirB, path.join(base, 'not-exist')]);
  assert.deepEqual(manifests.map((m) => m.id), ['default-main', 'good-ext'], '按 id 排序；只保留合法且不重复的清单');
  const good = manifests.find((m) => m.id === 'good-ext');
  assert.equal(good.name, '好扩展');
  assert.equal(good.version, '2.1.0');
  assert.equal(good.description, '演示');
  const def = manifests.find((m) => m.id === 'default-main');
  assert.equal(def.version, '0.0.0');
  assert.equal(path.basename(def.mainPath), 'index.mjs');
  const joined = warnings.join('\n');
  assert.match(joined, /id 非法/);
  assert.match(joined, /无法解析/);
  assert.match(joined, /入口路径非法/);
  assert.match(joined, /缺少入口文件/);
  assert.match(joined, /id 重复/);
  assert.equal(warnings.length, 5, `应有 5 条警告，实际：\n${joined}`);
  assert.equal(discoverExtensions([]).manifests.length, 0);
  assert.equal(discoverExtensions(null).manifests.length, 0);
});

test('示例扩展：默认不启用也不执行；启用后命令可用、迁移只执行一次并持久化；重启后仍激活；停用清理命令与视图', async (t) => {
  const store = openStore(t, tmpDir(t));
  const dirs = [path.join(WORKSPACE, 'extensions')];
  let app = makeApp(store);
  let host = new ExtensionHost({ app, dirs });
  host.discover();
  assert.ok(host.manifests.has('example-hello'), '工作区应随附示例扩展');
  const listed = host.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].enabled, false);
  assert.equal(listed[0].active, false);
  assert.equal(app.bus.get('ext.example-hello.greet'), undefined, '未启用时不注册任何东西');
  await host.loadEnabled();
  assert.equal(app.bus.get('ext.example-hello.greet'), undefined);

  const ok = await host.enable('example-hello');
  assert.equal(ok, true);
  assert.deepEqual(store.settings().extensions.enabled, ['example-hello'], '启用状态持久化到设置');
  assert.equal(host.isEnabled('example-hello'), true);
  assert.equal(host.active.has('example-hello'), true);
  const cmd = app.bus.get('ext.example-hello.greet');
  assert.ok(cmd, '命令已注册到命令总线');
  assert.equal(cmd.group, '扩展');
  assert.match(cmd.title, /示例扩展/);
  assert.ok(app.bus.paletteEntries({ app }).some((e) => e.id === 'ext.example-hello.greet'), '启用后出现在命令面板数据源');

  let meta = store.find('meta', 'meta') || {};
  assert.equal(meta.exampleExtension, undefined, '激活只注册迁移，尚未执行');
  await app.runCommand('ext.example-hello.greet');
  const greet = app.notifications.at(-1);
  assert.equal(greet.level, 'ok');
  assert.match(greet.message, /来自示例扩展的问候/);
  assert.match(greet.message, /尚未执行迁移/);

  const mig = host.runDataMigrations();
  assert.deepEqual(mig.applied, ['example-hello::mark-activated']);
  meta = store.find('meta', 'meta');
  assert.ok(meta.exampleExtension && typeof meta.exampleExtension.activatedAt === 'string');
  assert.ok(Number.isFinite(new Date(meta.exampleExtension.activatedAt).getTime()));
  assert.deepEqual(meta.extensionMigrations, ['example-hello::mark-activated']);
  const activatedAt = meta.exampleExtension.activatedAt;
  assert.deepEqual(host.runDataMigrations().applied, [], '同一进程重复执行不会再次应用');
  assert.deepEqual(host.dataMigrations.size, 1);

  await app.runCommand('ext.example-hello.greet');
  assert.match(app.notifications.at(-1).message, new RegExp(activatedAt.slice(0, 10).replace(/[-]/g, '\\-')), '命令可读到迁移写入的标记');

  // 模拟重启：新宿主 loadEnabled 按设置自动加载；迁移不再执行
  host.disposeAll();
  assert.equal(app.bus.get('ext.example-hello.greet'), undefined, 'dispose 后命令移除');
  app = makeApp(store);
  host = new ExtensionHost({ app, dirs });
  const loaded = await host.loadEnabled();
  assert.equal(loaded[0].active, true);
  assert.equal(loaded[0].enabled, true);
  assert.ok(app.bus.get('ext.example-hello.greet'));
  assert.deepEqual(host.runDataMigrations().applied, []);
  assert.equal(store.find('meta', 'meta').exampleExtension.activatedAt, activatedAt, '迁移不会覆盖已有标记');

  // 停用：移除命令并更新设置，数据保留
  await host.disable('example-hello');
  assert.equal(app.bus.get('ext.example-hello.greet'), undefined);
  assert.deepEqual(store.settings().extensions.enabled, []);
  assert.equal(host.isEnabled('example-hello'), false);
  assert.equal(store.find('meta', 'meta').exampleExtension.activatedAt, activatedAt, '停用扩展不丢数据');

  // 再次启用：重新注册命令；迁移已有记录仍不重复执行
  assert.equal(await host.toggle('example-hello'), true);
  assert.ok(app.bus.get('ext.example-hello.greet'));
  assert.deepEqual(host.runDataMigrations().applied, []);
  assert.equal(store.find('meta', 'meta').exampleExtension.activatedAt, activatedAt);

  // 已启用但清单被移除：loadEnabled 记录错误且不崩溃
  await host.disable('example-hello');
  store.updateSettings({ extensions: { enabled: ['ghost-ext'], } });
  const missing = await host.loadEnabled();
  assert.equal(missing[0].active, false);
  assert.ok(host.errors.some((e) => e.extensionId === 'ghost-ext' && e.phase === 'discover'));
  assert.ok(app.notifications.some((n) => n.level === 'warn' && /扩展未找到/.test(n.message)));
  await assert.rejects(() => host.enable('no-such-ext'), /未知扩展/);
});

test('错误隔离：激活失败回滚已注册的命令/视图/迁移；运行期命令失败与迁移失败只记录错误，不影响其他扩展', async (t) => {
  const base = tmpDir(t);
  const dir = path.join(base, 'exts');
  const disposedMarker = path.join(base, 'disposed.txt');
  writeExt(dir, 'ext-ok', { id: 'ext-ok', name: '正常扩展' }, [
    "import fs from 'node:fs';",
    "export async function activate(api) {",
    "  api.registerCommand({ id: 'ping', title: '测试命令', run: async (app) => { app.notify('pong', 'ok'); return 'pong'; } });",
    "  api.registerView({ id: 'okview', title: '好视图', render(){}, handleKey(){ return false; } });",
    "  api.registerDataMigration({ id: 'set-marker', migrate(doc) { const m = doc.collections.meta && doc.collections.meta[0]; if (m) m.okMarker = 'yes'; return doc; } });",
    `  api.onDispose(() => { fs.writeFileSync(${JSON.stringify(disposedMarker)}, 'disposed'); });`,
    "}",
  ].join('\n'));
  writeExt(dir, 'ext-boom', { id: 'ext-boom', name: '激活失败扩展' }, [
    "export async function activate(api) {",
    "  api.registerCommand({ id: 'leak-cmd', title: '不应保留', run: async () => {} });",
    "  api.registerView({ id: 'leakview', title: '泄漏视图' });",
    "  api.registerDataMigration({ id: 'leak-mig', migrate(doc) { return doc; } });",
    "  api.onDispose(() => {});",
    "  throw new Error('boom-activate');",
    "}",
  ].join('\n'));
  writeExt(dir, 'ext-badcmd', { id: 'ext-badcmd', name: '命令会失败' }, [
    "export async function activate(api) {",
    "  api.registerCommand({ id: 'explode', title: '会抛错', run: async () => { throw new Error('kaboom-command'); } });",
    "  api.registerCommand({ id: 'fine', title: '正常', run: async (app) => { app.notify('still fine', 'ok'); } });",
    "}",
  ].join('\n'));
  writeExt(dir, 'ext-badmig', { id: 'ext-badmig', name: '迁移有问题' }, [
    "export async function activate(api) {",
    "  api.registerDataMigration({ id: 'async-mig', migrate: async (doc) => doc });",
    "  api.registerDataMigration({ id: 'too-new', toSchema: 9999, migrate(doc) { return doc; } });",
    "  api.registerDataMigration({ id: 'throws', migrate() { throw new Error('migrate-boom'); } });",
    "  api.registerDataMigration({ id: 'works', migrate(doc) { const m = doc.collections.meta && doc.collections.meta[0]; if (m) m.badMigSurvivor = true; return doc; } });",
    "}",
  ].join('\n'));
  writeExt(dir, 'ext-nofn', { id: 'ext-nofn', name: '没有入口函数' }, 'export const nothing = 1;\n');
  writeExt(dir, 'ext-badapi', { id: 'ext-badapi', name: 'API 用法错误' }, "export async function activate(api) { api.registerCommand({ id: 'x' }); }\n");

  const store = openStore(t, tmpDir(t));
  const app = makeApp(store);
  const host = new ExtensionHost({ app, dirs: [dir] });
  const loaded = await host.loadEnabled(); // 尚未启用任何扩展 → 不执行任何代码
  assert.ok(loaded.every((x) => !x.active));

  assert.equal(await host.enable('ext-ok'), true);
  assert.ok(app.bus.get('ext.ext-ok.ping'), '扩展内命令自动加 ext.<id>. 前缀');
  assert.ok(app.views.has('okview'));
  assert.ok(app.bus.get('view.goto.okview'), '扩展视图带自动生成的跳转命令');
  assert.equal(app.viewOrder.filter((x) => x === 'okview').length, 1);
  assert.equal(await app.runCommand('ext.ext-ok.ping'), 'pong');
  assert.equal(app.notifications.at(-1).message, 'pong');

  // 激活抛错：返回 false、回滚、不持久化启用
  assert.equal(await host.enable('ext-boom'), false);
  assert.equal(app.bus.get('ext.ext-boom.leak-cmd'), undefined, '激活失败不应残留命令');
  assert.equal(app.bus.get('ext.ext-boom.leak-cmd') === undefined, true);
  assert.equal(app.views.has('leakview'), false, '激活失败不应残留视图');
  assert.equal(app.viewOrder.includes('leakview'), false);
  assert.equal(app.bus.get('view.goto.leakview'), undefined);
  assert.equal(host.dataMigrations.has('ext-boom::leak-mig'), false, '激活失败不应残留数据迁移');
  assert.equal(host.active.has('ext-boom'), false);
  assert.ok(host.errors.some((e) => e.extensionId === 'ext-boom' && e.phase === 'activate' && /boom-activate/.test(e.message)));
  assert.ok(app.notifications.some((n) => n.level === 'error' && /扩展加载失败/.test(n.message) && /boom-activate/.test(n.message)));
  assert.deepEqual(store.settings().extensions.enabled, ['ext-ok'], '失败扩展不会被记为启用');

  // 缺少 activate 导出 / API 误用 同样被隔离
  assert.equal(await host.enable('ext-nofn'), false);
  assert.ok(host.errors.some((e) => e.extensionId === 'ext-nofn' && /activate/.test(e.message)));
  assert.equal(await host.enable('ext-badapi'), false);
  assert.ok(host.errors.some((e) => e.extensionId === 'ext-badapi' && /registerCommand/.test(e.message)));
  assert.ok(app.bus.get('ext.ext-ok.ping'), '其他扩展的命令仍然存在');

  // 命令运行期异常：包装为 false + 错误记录 + error 通知；另一个命令照常工作
  assert.equal(await host.enable('ext-badcmd', { persist: false }), true);
  assert.equal(await app.runCommand('ext.ext-badcmd.explode'), false);
  assert.ok(host.errors.some((e) => e.extensionId === 'ext-badcmd' && e.phase === 'command' && /kaboom-command/.test(e.message)));
  assert.ok(app.notifications.some((n) => n.level === 'error' && /扩展命令执行失败/.test(n.message) && /kaboom-command/.test(n.message)));
  await app.runCommand('ext.ext-badcmd.fine');
  assert.equal(app.notifications.at(-1).message, 'still fine');
  await app.runCommand('ext.ext-ok.ping');
  assert.equal(app.notifications.at(-1).message, 'pong');

  // 数据迁移失败：逐条记录并跳过，成功的迁移仍被应用且只记录一次
  assert.equal(await host.enable('ext-badmig', { persist: false }), true);
  const res = host.runDataMigrations();
  assert.deepEqual(res.applied.sort(), ['ext-ok::set-marker', 'ext-badmig::works'].sort());
  const meta = store.find('meta', 'meta');
  assert.equal(meta.okMarker, 'yes');
  assert.equal(meta.badMigSurvivor, true);
  assert.ok(meta.extensionMigrations.includes('ext-ok::set-marker'));
  assert.ok(meta.extensionMigrations.includes('ext-badmig::works'));
  assert.equal(meta.extensionMigrations.includes('ext-badmig::async-mig'), false, '失败的迁移不写入已应用标记');
  assert.ok(host.errors.some((e) => e.extensionId === 'ext-badmig' && e.phase === 'migrate' && /migrate 必须同步完成/.test(e.message)));
  assert.ok(host.errors.some((e) => e.extensionId === 'ext-badmig' && e.phase === 'migrate' && /高于当前支持/.test(e.message)));
  assert.ok(host.errors.some((e) => e.extensionId === 'ext-badmig' && e.phase === 'migrate' && /migrate-boom/.test(e.message)));
  assert.deepEqual(host.runDataMigrations().applied, [], '第二次运行不重复应用已成功迁移');
  assert.equal(host.errors.filter((e) => e.extensionId === 'ext-badmig' && /async-mig/.test(e.message)).length, 2, '失败的迁移每次运行仍会被尝试并重新记录');

  // 停用：onDispose 被调用、命令与视图被移除、设置更新
  assert.equal(await host.disable('ext-ok'), true);
  assert.equal(fs.readFileSync(disposedMarker, 'utf8'), 'disposed', '停用时 onDispose 回调应被调用');
  assert.equal(app.views.has('okview'), false, '停用后视图移除');
  assert.equal(app.viewOrder.includes('okview'), false);
  assert.equal(app.bus.get('view.goto.okview'), undefined);
  assert.equal(app.bus.get('ext.ext-ok.ping'), undefined);
  assert.deepEqual(store.settings().extensions.enabled, [], '停用后设置更新');
  // persist:false 不修改启用配置；重复停用是安全的空操作
  assert.equal(await host.enable('ext-badcmd', { persist: false }), true);
  assert.deepEqual(store.settings().extensions.enabled, [], 'persist:false 不修改启用配置');
  assert.equal(await host.disable('ext-badcmd', { persist: false }), true);
  assert.equal(await host.disable('ext-badcmd', { persist: false }), true, '重复停用不会抛错');
  assert.equal(app.bus.get('ext.ext-badcmd.explode'), undefined);

  // 出错后再次启用 ext-boom：仍然失败且不会留下任何残留
  assert.equal(await host.enable('ext-boom'), false);
  assert.equal(app.views.has('leakview'), false);
  assert.ok(app.bus.get('ext.ext-ok.ping') === undefined);
});
