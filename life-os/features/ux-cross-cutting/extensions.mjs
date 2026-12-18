// 扩展机制：发现 extensions/<id>/extension.json，按配置启用/禁用，提供命令注册与数据迁移扩展点。
// 错误隔离：单个扩展的加载/激活/命令执行/迁移失败不会拖垮应用；失败信息进入 errors 与用户通知。
// 安全说明：扩展是与应用同进程执行的受信本地代码（拥有完整 Node 权限），只应启用你信任的扩展。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isContained } from '../../core/storage/fsutil.mjs';
import { CURRENT_SCHEMA_VERSION, DEFAULT_SETTINGS } from '../../core/storage/schema.mjs';

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,40}$/;

/** 扫描扩展目录，读取 extension.json 清单。返回 {manifests, warnings}。 */
export function discoverExtensions(dirs) {
  const manifests = [];
  const warnings = [];
  for (const root of dirs || []) {
    if (!root) continue;
    let absRoot;
    try { absRoot = path.resolve(root); } catch { continue; }
    let names;
    try { names = fs.readdirSync(absRoot, { withFileTypes: true }); } catch { continue; }
    for (const ent of names) {
      if (!ent.isDirectory()) continue;
      const dir = path.join(absRoot, ent.name);
      const manifestPath = path.join(dir, 'extension.json');
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const id = raw && raw.id;
        if (typeof id !== 'string' || !ID_RE.test(id)) { warnings.push(`扩展清单 id 非法（目录 ${ent.name}）`); continue; }
        if (manifests.some((m) => m.id === id)) { warnings.push(`扩展 id 重复，已忽略：${id}`); continue; }
        const main = typeof raw.main === 'string' && raw.main.trim() ? raw.main.trim() : 'index.mjs';
        const mainPath = path.resolve(dir, main);
        if (!isContained(dir, mainPath) || mainPath === dir) { warnings.push(`扩展 ${id} 的入口路径非法：${main}`); continue; }
        if (!fs.existsSync(mainPath)) { warnings.push(`扩展 ${id} 缺少入口文件：${main}`); continue; }
        manifests.push({
          id, name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id,
          version: typeof raw.version === 'string' ? raw.version : '0.0.0',
          description: typeof raw.description === 'string' ? raw.description : '',
          mainPath, dir,
        });
      } catch (err) {
        warnings.push(`扩展清单无法解析（${ent.name}）：${err.message}`);
      }
    }
  }
  manifests.sort((a, b) => a.id.localeCompare(b.id));
  return { manifests, warnings };
}

export class ExtensionHost {
  constructor({ app, dirs = [] }) {
    this.app = app;
    this.dirs = dirs;
    this.manifests = new Map();
    this.active = new Map(); // id -> {commands:[ids], views:[ids], disposers:[fn], migrations:[key]}
    this.dataMigrations = new Map(); // key -> {id, extensionId, description, migrate}
    this.errors = []; // [{extensionId, message, phase}]
    this.warnings = [];
    this.logs = [];
    this.loaded = false;
  }

  discover() {
    const { manifests, warnings } = discoverExtensions(this.dirs);
    this.manifests = new Map(manifests.map((m) => [m.id, m]));
    this.warnings = warnings;
    this.loaded = true;
    return manifests;
  }

  _enabledIds() {
    const ext = this.app.store.settings().extensions || {};
    return Array.isArray(ext.enabled) ? ext.enabled.filter((x) => typeof x === 'string') : [];
  }

  _saveEnabled(ids) {
    const ext = this.app.store.settings().extensions || {};
    this.app.store.updateSettings({ extensions: { ...DEFAULT_SETTINGS.extensions, ...ext, enabled: [...new Set(ids)] } });
  }

  isEnabled(id) { return this._enabledIds().includes(id); }

  list() {
    if (!this.loaded) this.discover();
    return [...this.manifests.values()].map((m) => ({
      ...m,
      enabled: this.isEnabled(m.id),
      active: this.active.has(m.id),
      error: (this.errors.filter((e) => e.extensionId === m.id && e.phase === 'activate').slice(-1)[0] || {}).message || null,
    }));
  }

  /** 启动时加载所有已启用扩展（未启用的不会执行任何代码）。 */
  async loadEnabled() {
    if (!this.loaded) this.discover();
    for (const w of this.warnings) this._log(null, w);
    const enabled = this._enabledIds();
    for (const id of enabled) {
      if (!this.manifests.has(id)) { this._recordError(id, '找不到扩展清单，可能已被移除', 'discover'); this._notify(`扩展未找到：${id}`, 'warn'); continue; }
      await this._activate(id);
    }
    return this.list();
  }

  async enable(id, { persist = true } = {}) {
    if (!this.loaded) this.discover();
    if (!this.manifests.has(id)) throw new Error(`未知扩展：${id}`);
    const ok = await this._activate(id);
    if (ok && persist) {
      const ids = this._enabledIds();
      if (!ids.includes(id)) this._saveEnabled([...ids, id]);
      this._notify(`扩展已启用：${this.manifests.get(id).name}`, 'ok');
    }
    return ok;
  }

  async disable(id, { persist = true } = {}) {
    if (!this.loaded) this.discover();
    this._deactivate(id);
    if (persist) {
      this._saveEnabled(this._enabledIds().filter((x) => x !== id));
      const name = this.manifests.get(id) ? this.manifests.get(id).name : id;
      this._notify(`扩展已禁用：${name}`, 'info');
    }
    return true;
  }

  async toggle(id) {
    if (this.active.has(id)) return this.disable(id);
    return this.enable(id);
  }

  _notify(message, level = 'info') {
    try { if (this.app && this.app.notify) this.app.notify(message, level); } catch { /* 忽略通知失败 */ }
  }

  _log(extId, message) {
    this.logs.push({ time: new Date().toISOString(), extensionId: extId, message: String(message).slice(0, 500) });
    if (this.logs.length > 500) this.logs.shift();
  }

  _recordError(extensionId, message, phase) {
    this.errors.push({ extensionId, message: String(message), phase });
    if (this.errors.length > 200) this.errors.shift();
    this._log(extensionId, `[${phase}] ${message}`);
  }

  async _activate(id) {
    if (this.active.has(id)) return true;
    const manifest = this.manifests.get(id);
    if (!manifest) return false;
    const record = { commands: [], views: [], disposers: [], migrations: [] };
    this.active.set(id, record);
    const host = this;
    const api = {
      id,
      app: this.app,
      store: this.app.store,
      host,
      log: (...args) => this._log(id, args.map((a) => (typeof a === 'string' ? a : safeJson(a))).join(' ')),
      notify: (message, level = 'info') => this._notify(message, level),
      /** 注册命令；自动加 ext.<id>. 前缀并隔离运行期错误。 */
      registerCommand(def) {
        if (!def || typeof def.run !== 'function' || typeof def.id !== 'string' || !def.id) throw new Error('registerCommand 需要 { id, title, run }');
        const cmdId = def.id.startsWith('ext.') ? def.id : `ext.${id}.${def.id}`;
        const wrapped = {
          ...def, id: cmdId, group: def.group || '扩展', title: def.title || cmdId,
          run: async (app, args) => {
            try { return await def.run(app, args); } catch (err) {
              host._recordError(id, err && err.message ? err.message : String(err), 'command');
              try { app.notify(`扩展命令执行失败（${manifest.name}）：${err && err.message ? err.message : String(err)}`, 'error'); } catch { /* ignore */ }
              return false;
            }
          },
        };
        const unreg = host.app.bus.register(wrapped);
        record.commands.push(cmdId);
        record.disposers.push(typeof unreg === 'function' ? unreg : () => { try { host.app.bus.unregister(cmdId); } catch { /* ignore */ } });
        return unreg;
      },
      /** 注册视图（会随扩展禁用一起移除，包括自动生成的 goto 命令）。 */
      registerView(view) {
        if (!view || !view.id) throw new Error('registerView 需要视图 id');
        host.app.registerView(view);
        record.views.push(view.id);
        record.disposers.push(() => host._removeView(view.id));
      },
      /** 数据迁移扩展点：migrate(document) 同步修改/返回文档；每个扩展迁移只应用一次（记录在 meta.extensionMigrations）。 */
      registerDataMigration(def) {
        if (!def || typeof def.migrate !== 'function' || typeof def.id !== 'string' || !def.id) throw new Error('registerDataMigration 需要 { id, migrate }');
        if (def.toSchema !== undefined && (!Number.isInteger(def.toSchema) || def.toSchema < 1)) throw new Error('registerDataMigration 的 toSchema 必须是正整数');
        const key = `${id}::${def.id}`;
        if (host.dataMigrations.has(key)) throw new Error(`重复的数据迁移：${def.id}`);
        host.dataMigrations.set(key, { id: def.id, extensionId: id, description: def.description || '', toSchema: def.toSchema, migrate: def.migrate, key });
        record.migrations.push(key);
      },
      onDispose(fn) { if (typeof fn === 'function') record.disposers.push(fn); },
    };
    try {
      const url = `${pathToFileURL(manifest.mainPath).href}?t=${Date.now()}`;
      const mod = await import(url);
      if (!mod || typeof mod.activate !== 'function') throw new Error('扩展入口必须导出 activate(api) 函数');
      await mod.activate(api);
      this._log(id, '已激活');
      return true;
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      this._recordError(id, message, 'activate');
      // 回滚该扩展在激活期间已注册的命令/视图/迁移
      this._rollback(record);
      this.active.delete(id);
      this._notify(`扩展加载失败（${manifest.name}）：${message}`, 'error');
      try { if (this.app._logError) this.app._logError(err); } catch { /* ignore */ }
      return false;
    }
  }

  _removeView(viewId) {
    const app = this.app;
    try { app.views.delete(viewId); } catch { /* ignore */ }
    try { const i = app.viewOrder.indexOf(viewId); if (i !== -1) app.viewOrder.splice(i, 1); } catch { /* ignore */ }
    try { app.bus.unregister(`view.goto.${viewId}`); } catch { /* ignore */ }
    if (app.activeViewId === viewId) {
      try { app.activateView(app.viewOrder[0] || null); } catch { /* ignore */ }
    }
  }

  _rollback(record) {
    for (const fn of record.disposers.reverse()) { try { fn(); } catch { /* 忽略清理失败 */ } }
    for (const key of record.migrations) this.dataMigrations.delete(key);
    record.commands.length = 0; record.views.length = 0; record.disposers.length = 0; record.migrations.length = 0;
  }

  _deactivate(id) {
    const record = this.active.get(id);
    if (!record) return false;
    this._rollback(record);
    this.active.delete(id);
    this._log(id, '已禁用');
    return true;
  }

  /**
   * 应用已注册但尚未执行过的数据迁移（仅对当前处于激活状态的扩展）。
   * 每个迁移成功后把 key 写入 meta.extensionMigrations；失败则记录错误并跳过，不影响其他迁移。
   */
  runDataMigrations() {
    const meta = this.app.store.find('meta', 'meta') || {};
    const applied = Array.isArray(meta.extensionMigrations) ? meta.extensionMigrations.slice() : [];
    const newlyApplied = [];
    for (const [key, def] of this.dataMigrations) {
      if (applied.includes(key)) continue;
      if (def.toSchema !== undefined && def.toSchema > CURRENT_SCHEMA_VERSION) {
        this._recordError(def.extensionId, `迁移 ${def.id} 需要 schemaVersion ${def.toSchema}，高于当前支持的 ${CURRENT_SCHEMA_VERSION}`, 'migrate');
        continue;
      }
      try {
        const doc = this.app.store.exportDocument();
        const out = def.migrate(doc);
        if (out && typeof out.then === 'function') throw new Error('migrate 必须同步完成');
        const nextDoc = out && typeof out === 'object' && out.collections ? out : doc;
        this.app.store.replaceDocument(nextDoc);
        const cur = this.app.store.find('meta', 'meta') || {};
        const list = Array.isArray(cur.extensionMigrations) ? cur.extensionMigrations.slice() : [];
        if (!list.includes(key)) list.push(key);
        this.app.store.transaction((tx) => tx.put('meta', { ...cur, extensionMigrations: list }));
        applied.push(key);
        newlyApplied.push(key);
        this._log(def.extensionId, `数据迁移已应用：${def.id}`);
      } catch (err) {
        this._recordError(def.extensionId, `数据迁移失败（${def.id}）：${err && err.message ? err.message : String(err)}`, 'migrate');
      }
    }
    return { applied: newlyApplied, appliedAll: applied };
  }

  disposeAll() {
    for (const id of [...this.active.keys()]) this._deactivate(id);
  }
}

function safeJson(v) {
  try { return JSON.stringify(v); } catch { return String(v); }
}
