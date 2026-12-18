// 命令总线：命令注册、快捷键绑定、命令面板与帮助的唯一数据源。
// 视图可在自身 handleKey 中处理“本地导航键”（如方向键），需要出现在帮助/命令面板里的动作一律注册为命令。
import { validationError } from '../storage/errors.mjs';
import { formatKeys } from './input.mjs';

function normalizeKeys(keys) {
  if (keys === undefined || keys === null) return [];
  const arr = Array.isArray(keys) ? keys : [keys];
  for (const k of arr) {
    if (typeof k !== 'string' || k.length === 0) throw validationError('命令快捷键必须是非空字符串');
  }
  return [...new Set(arr)];
}

export class CommandBus {
  constructor() {
    this.commands = new Map();
    /** 命令执行历史（用于测试/诊断，不含参数敏感信息）。 */
    this.history = [];
  }

  /**
   * 注册命令。defl: {id,title,description,keys?,views?,group?,run(app,args), hidden?, enabled?(app)}
   * views 省略或 '*' 表示全局命令；否则只在这些视图 id 下生效。
   */
  register(def) {
    if (!def || typeof def !== 'object') throw validationError('命令定义必须是对象');
    const { id, title, description = '', group = '通用', hidden = false, enabled = null } = def;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(id)) throw validationError(`命令 id 非法：${String(id)}`);
    if (typeof title !== 'string' || !title.trim()) throw validationError(`命令 ${id} 缺少 title`);
    if (typeof def.run !== 'function') throw validationError(`命令 ${id} 缺少 run 函数`);
    if (this.commands.has(id)) throw validationError(`命令 id 重复：${id}`);
    const keys = normalizeKeys(def.keys);
    const views = def.views === undefined || def.views === null || def.views === '*' ? null : Array.isArray(def.views) ? [...def.views] : [def.views];
    for (const k of keys) {
      const conflict = this.findByKey(k, null);
      if (conflict && !hidden && !conflict.hidden && (views === null || conflict.views === null)) {
        throw validationError(`快捷键冲突：${k} 同时绑定到 ${conflict.id} 与 ${id}`);
      }
    }
    const command = {
      id,
      title: title.trim(),
      description: String(description || ''),
      keys,
      views,
      group,
      hidden: hidden === true,
      enabled,
      run: def.run,
    };
    this.commands.set(id, command);
    return () => this.unregister(id);
  }

  unregister(id) {
    return this.commands.delete(id);
  }

  get(id) {
    return this.commands.get(id);
  }

  get size() {
    return this.commands.size;
  }

  _scopeMatches(cmd, view) {
    if (cmd.views === null) return true;
    if (!view) return true;
    return cmd.views.includes(view);
  }

  isEnabled(cmd, app) {
    if (!cmd.enabled) return true;
    try {
      return cmd.enabled(app) !== false;
    } catch {
      return false;
    }
  }

  list({ view = null, includeHidden = false, includeDisabled = true, app = null } = {}) {
    const out = [];
    for (const cmd of this.commands.values()) {
      if (cmd.hidden && !includeHidden) continue;
      if (view !== null && cmd.views !== null && !cmd.views.includes(view)) continue;
      if (!includeDisabled && app && !this.isEnabled(cmd, app)) continue;
      out.push(cmd);
    }
    return out;
  }

  /** 查找按键绑定：视图专属命令优先于全局命令。 */
  findByKey(key, view = null) {
    let globalMatch = null;
    for (const cmd of this.commands.values()) {
      if (!cmd.keys.includes(key)) continue;
      if (cmd.views === null) {
        if (!globalMatch) globalMatch = cmd;
      } else if (view && cmd.views.includes(view)) {
        return cmd;
      }
    }
    return globalMatch;
  }

  /** 命令面板条目：id、标题、分组、快捷键显示、描述。 */
  paletteEntries({ view = null, app = null, query = '', includeHidden = false, includeDisabled = false } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const entries = [];
    for (const cmd of this.commands.values()) {
      if (cmd.hidden && !includeHidden) continue;
      if (view !== null && cmd.views !== null && !cmd.views.includes(view)) continue;
      const enabled = app ? this.isEnabled(cmd, app) : true;
      if (!enabled && !includeDisabled) continue;
      const hay = `${cmd.title} ${cmd.id} ${cmd.description} ${cmd.group}`.toLowerCase();
      if (q && !q.split(/\s+/).every((part) => hay.includes(part))) continue;
      entries.push({ id: cmd.id, title: cmd.title, group: cmd.group, keys: formatKeys(cmd.keys), description: cmd.description, hidden: Boolean(cmd.hidden), disabled: !enabled });
    }
    const groupOrder = ['应用', '任务', '习惯', '计划', '笔记', '项目', '文件', '代码', '闹钟', '回收站', '扩展', '通用'];
    entries.sort((a, b) => {
      const ga = groupOrder.indexOf(a.group);
      const gb = groupOrder.indexOf(b.group);
      if (ga !== gb) return (ga < 0 ? 99 : ga) - (gb < 0 ? 99 : gb);
      return a.title.localeCompare(b.title, 'zh-CN');
    });
    return entries;
  }

  /** 帮助面板条目：按分组列出全部可用命令及快捷键（与命令面板同源）。 */
  helpGroups({ view = null, app = null, includeHidden = true } = {}) {
    const entries = this.list({ view, app, includeHidden });
    const groups = new Map();
    for (const cmd of entries) {
      if (!this.isEnabled(cmd, app)) continue;
      if (!groups.has(cmd.group)) groups.set(cmd.group, []);
      groups.get(cmd.group).push({ id: cmd.id, title: cmd.title, keys: formatKeys(cmd.keys), description: cmd.description, keyList: cmd.keys });
    }
    return [...groups.entries()].map(([group, items]) => ({ group, items }));
  }

  async run(id, app, args) {
    const cmd = this.get(id);
    if (!cmd) throw validationError(`未找到命令：${id}`);
    if (app && cmd.enabled && !this.isEnabled(cmd, app)) {
      throw validationError(`命令当前不可用：${cmd.title}`);
    }
    this.history.push({ id, at: Date.now() });
    if (this.history.length > 200) this.history.shift();
    return await cmd.run(app, args);
  }
}
