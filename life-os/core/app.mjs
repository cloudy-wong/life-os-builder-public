// 应用外壳：键盘循环、视图切换、命令分发、状态/提示栏、通知与模态覆盖层。
import path from 'node:path';
import { StringDecoder as Utf8Decoder } from 'node:string_decoder';
import { Screen, truncateToWidth, stringWidth, sanitizeText, isLegacyWindowsConsole } from './tui/screen.mjs';
import { InputDecoder } from './tui/input.mjs';
import { resolveTheme, nextThemeName, THEME_LABELS, THEME_NAMES, DEFAULT_THEME } from './tui/theme.mjs';
import { computeLayout, clampSize } from './tui/layout.mjs';
import { TitleBar, TopMenu, StatusBar, HintBar, Text, ViewToolbar } from './tui/components.mjs';
import { InfoModal, CommandPaletteModal } from './tui/modals.mjs';
import { TerminalAdapter, frameToAnsi } from './terminal.mjs';
import { createCoreBus } from './registry.mjs';

export const APP_VERSION = '1.0.2';

export class App {
  constructor({
    store, services, bus, env = process.env, serviceRoot = process.cwd(), cols = 100, rows = 32,
    stdout = process.stdout, stdin = process.stdin, interactive = true,
  } = {}) {
    const st = store || (services && services.store);
    if (!st) throw new Error('App 需要 store');
    this.store = st;
    this.services = services || { store: st, dataDir: st.home };
    this.serviceRoot = serviceRoot;
    this.env = env;
    this.bus = bus || createCoreBus();
    this.stdout = stdout;
    this.stdin = stdin;
    this.interactive = interactive;
    this.legacyConsole = Boolean(interactive) && isLegacyWindowsConsole(this.env, this.stdout);
    const size0 = clampSize(cols, rows);
    this.cols = size0.cols;
    this.rows = size0.rows;
    this.lastRows = this.rows;
    this.views = new Map();
    this.viewOrder = [];
    this.activeViewId = null;
    this.modals = [];
    this.focusArea = 'content';
    this.toolbarCursor = 0;
    this.toolbarItems = [];
    this.notifications = [];
    this.running = false;
    this.startedAt = Date.now();
    this.errorLog = [];
    this.lastScreen = null;
    this.dirty = true;
    this._resizeTimer = null;
    this._pendingSize = null;

    const settings = this.store.settings();
    this.profileName = path.basename(this.store.home);
    this.themeName = THEME_NAMES.includes(settings.theme) ? settings.theme : DEFAULT_THEME;
    this.unicode = settings.unicode !== false;
    this.color = settings.color !== false && !(env && env.NO_COLOR);
    this._applyTheme();

    this.adapter = new TerminalAdapter({ stdin, stdout, interactive });
    this._ctx = {
      app: this, store: this.store, bus: this.bus, services: this.services,
      profileName: this.profileName,
      registerView: (view) => this.registerView(view),
      registerCommand: (def) => this.bus.register(def),
    };
  }

  get ctx() { return this._ctx; }

  _applyTheme() {
    this.theme = resolveTheme(this.themeName, { unicode: this.unicode, color: this.color, env: this.env });
  }

  // ---------- 视图与命令 ----------
  registerView(view) {
    if (!view || !view.id) throw new Error('视图缺少 id');
    if (this.views.has(view.id)) throw new Error(`重复的视图 id：${view.id}`);
    this.views.set(view.id, view);
    this.viewOrder.push(view.id);
    // 无快捷键命令：命令面板可直接跳到任意已注册视图（视图切换的唯一真实来源仍是本方法）。
    try {
      this.bus.register({
        id: `view.goto.${view.id}`, title: `转到视图：${view.title}`, group: '导航', views: '*',
        description: `切换到「${view.title}」视图`, run: async (app) => { await app.activateView(view.id); },
      });
    } catch (err) {
      this._logError(err);
    }
    return view.id;
  }

  /** 按注册顺序切换视图（Tab 下一个，Shift-Tab 上一个），循环。 */
  async cycleView(delta = 1) {
    if (this.viewOrder.length === 0) return;
    const cur = Math.max(0, this.viewOrder.indexOf(this.activeViewId));
    const n = this.viewOrder.length;
    const nextIdx = ((cur + delta) % n + n) % n;
    await this.activateView(this.viewOrder[nextIdx]);
  }

  /** 方向键左右切换：在顶层视图间移动，到边界即停（不循环），保留方向键的“方位感”。 */
  async activateAdjacent(delta = 1) {
    if (this.viewOrder.length === 0) return;
    const cur = this.viewOrder.indexOf(this.activeViewId);
    const next = Math.max(0, Math.min(this.viewOrder.length - 1, cur + Math.sign(delta || 1)));
    if (next !== cur) await this.activateView(this.viewOrder[next]);
  }

  /**
   * 直达键与顶部菜单显示的前缀完全一致：
   * 1..9 → 前 9 个视图，0 → 第 10 个视图，- → 第 11 个视图（回收站）。
   */
  viewIdForDigit(digit) {
    const idx = digit === '0' ? 9 : digit === '-' ? 10 : digit >= '1' && digit <= '9' ? Number(digit) - 1 : -1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.viewOrder.length) return null;
    return this.viewOrder[idx];
  }

  async setInitialView(preferred) {
    const ids = this.viewOrder;
    if (ids.length === 0) return null;
    const target = preferred && this.views.has(preferred) ? preferred : ids[0];
    await this.activateView(target);
    return target;
  }

  async activateView(id) {
    const next = this.views.get(id);
    if (!next) throw new Error(`未知视图：${id}`);
    this.focusArea = 'content';
    this.toolbarCursor = 0;
    if (this.activeViewId === id) { if (next.reload) next.reload(this); return; }
    const prev = this.activeViewId ? this.views.get(this.activeViewId) : null;
    if (prev && prev.deactivate) { try { prev.deactivate(this); } catch (err) { this._logError(err); } }
    this.activeViewId = id;
    try {
      if (next.activate) await next.activate(this);
    } catch (err) {
      this.showError(err);
    }
    this.dirty = true;
  }

  async runCommand(id, args) {
    const cmd = this.bus.get(id);
    if (!cmd) throw new Error(`未知命令：${id}`);
    if (!this.bus.isEnabled(cmd, this)) {
      this.notify(`命令当前不可用：${cmd.title}`, 'warn');
      return false;
    }
    try {
      await cmd.run(this, args);
      return true;
    } catch (err) {
      this.showError(err);
      return false;
    } finally {
      this.dirty = true;
    }
  }

  async toggleTheme() {
    this.themeName = nextThemeName(this.themeName);
    this.store.updateSettings({ theme: this.themeName });
    this._applyTheme();
    this.notify(`主题：${THEME_LABELS[this.themeName]}`, 'info');
  }

  async toggleUnicode() {
    this.unicode = !this.unicode;
    this.store.updateSettings({ unicode: this.unicode });
    this._applyTheme();
    this.notify(this.unicode ? '符号：Unicode' : '符号：ASCII', 'info');
  }

  async refreshAll() {
    for (const id of this.viewOrder) {
      const v = this.views.get(id);
      if (v.reload) { try { v.reload(this); } catch (err) { this._logError(err); } }
    }
    this.notify('已刷新', 'info');
  }

  // ---------- 通知与错误 ----------
  notify(message, level = 'info') {
    this.notifications.push({ message: String(message), level, at: Date.now() });
    if (this.notifications.length > 4) this.notifications.shift();
    this.dirty = true;
  }

  _logError(err) {
    const entry = { at: new Date().toISOString(), message: err && err.message ? err.message : String(err), stack: err && err.stack ? err.stack : '' };
    this.errorLog.push(entry);
    if (this.errorLog.length > 30) this.errorLog.shift();
  }

  showError(err) {
    const msg = err && err.message ? err.message : String(err);
    this._logError(err);
    this.notify(msg, 'error');
    if (this.modals.length === 0) {
      this.openModal(new InfoModal({
        title: '出错了',
        lines: [sanitizeText(msg), '', '操作未完成。数据只会在保存成功后更新；可修正输入后重试。'],
        footer: 'Esc / Enter 关闭',
      }));
    }
  }

  openModal(modal) {
    this.modals.push(modal);
    this.dirty = true;
  }

  closeModal(modal) {
    const idx = this.modals.indexOf(modal);
    if (idx >= 0) this.modals.splice(idx, 1);
    this.dirty = true;
  }

  openPalette() {
    this.openModal(new CommandPaletteModal({ bus: this.bus, app: this }));
  }

  async showHelp() {
    const groups = this.bus.helpGroups({ view: this.activeViewId, app: this });
    const lines = [];
    const view = this.activeViewId ? this.views.get(this.activeViewId) : null;
    lines.push(`当前视图：${view ? view.title : '-'}    按键大小写敏感；Ctrl-P 可搜索所有命令`);
    lines.push('');
    for (const g of groups) {
      lines.push(`── ${g.group} ──`);
      for (const it of g.items) {
        lines.push(`  ${truncateToWidth(it.keys.padEnd(12), 12).trimEnd().padEnd(12)} ${it.title}${it.description ? `  — ${it.description}` : ''}`);
      }
      lines.push('');
    }
    if (view && typeof view.getHelp === 'function') {
      const extra = view.getHelp(this);
      if (extra && extra.length) {
        lines.push('── 视图操作说明 ──');
        for (const l of extra) lines.push(`  ${l}`);
        lines.push('');
      }
    }
    lines.push('通用：Esc 取消/返回  ·  Tab/Shift-Tab 切换焦点  ·  ↑↓/j/k 移动  ·  Enter 打开/编辑  ·  F1 帮助  ·  Ctrl-P 命令面板  ·  Ctrl-Q 退出');
    this.openModal(new InfoModal({ title: '帮助', lines, footer: 'Esc / Enter 关闭' }));
  }

  showKeyRef() {
    this.openModal(new InfoModal({
      title: '按键速查',
      lines: [
        '导航：↑↓ / j k 移动，PageUp / PageDown 翻页，Home / End（或 g / G）首尾',
        '顶部菜单：1 今日 · 2 任务 · 3 习惯 · 4 计划 · 5 笔记 · 6 项目 · 7 文件 · 8 代码 · 9 闹钟 · 0 设置',
        '方向键：← → 在顶层菜单间切换（到边界停止）；在输入框、树、代码查看器里仍由该界面自己处理。',
        '通用：Tab / Shift-Tab 切换焦点或标签；Enter 打开/确认；Esc 取消或返回；空格 在列表中切换完成/展开',
        '编辑：表单内 Enter 下一字段，Ctrl-S 保存，Esc 取消；多行文本 Enter 换行',
        '删除：先移到回收站，可在回收站恢复或彻底删除（彻底删除前会再次确认）',
        '菜单：F2 进入当前视图的二级菜单栏，← → / Home / End 选择，Enter 执行，Esc 或 ↑ 返回内容；Ctrl-P 打开包含全部命令（含进阶命令）的命令面板，F1 打开当前视图帮助',
        '数据：--home 或 DSH_LIFEOS_HOME 指定数据目录；退出前自动保存，下次启动恢复',
        '外观：Ctrl-T 循环切换 赛博朋克/书籍/时尚/高对比/经典 主题；Alt-U 切换 Unicode/ASCII 符号',
        '退出：Ctrl-Q 保存并退出',
      ],
      footer: 'Esc / Enter 关闭',
    }));
  }

  showAbout() {
    this.openModal(new InfoModal({
      title: `关于 life-os`,
      lines: [
        `版本：${APP_VERSION}`,
        `数据目录：${this.store.home}`,
        `主题：${THEME_LABELS[this.themeName]} · 符号：${this.unicode ? 'Unicode' : 'ASCII'}`,
        '本地优先：所有数据保存在本机 JSON 文件中，不联网、不需要账号。',
        '隐私：应用不收集遥测；网络活动仅在你主动打开外部链接时由系统浏览器发起。',
      ],
      footer: 'Esc / Enter 关闭',
    }));
  }

  // ---------- 键盘 ----------
  /** 将视图声明的二级控件解析为统一菜单项；按钮与命令都走同一个执行入口。 */
  _buildToolbar(view) {
    if (!view) return [];
    let raw = [];
    if (typeof view.toolbar === 'function') {
      try { raw = view.toolbar(this) || []; } catch (err) { this._logError(err); return []; }
    } else {
      // 没有声明专属控件的视图自动从自己的命令构建菜单：筛选、模式、隐藏的进阶动作一个都不丢。
      raw = this.bus.list({ view: view.id, app: this, includeHidden: true, includeDisabled: true })
        .filter((cmd) => Array.isArray(cmd.views) && cmd.views.includes(view.id))
        .map((cmd) => ({ id: cmd.id, label: cmd.title, command: cmd.id, group: cmd.group }));
    }
    // 进阶命令不能只藏在搜索里：统一追加到二级菜单末尾（已声明的保留声明顺序）。
    if (Array.isArray(raw)) {
      const present = new Set(raw.map((it) => it && it.command).filter(Boolean));
      for (const cmd of this.bus.list({ view: view.id, app: this, includeHidden: true, includeDisabled: false })) {
        if (!cmd.hidden || present.has(cmd.id) || !Array.isArray(cmd.views) || !cmd.views.includes(view.id)) continue;
        raw.push({ id: cmd.id, label: cmd.title, command: cmd.id, group: cmd.group });
      }
    }
    if (!Array.isArray(raw)) return [];
    return raw.filter((it) => it && it.label).map((it, i) => {
      const item = { ...it, id: it.id || `item-${i}`, label: String(it.label) };
      if (it.command) {
        const cmd = this.bus.get(it.command);
        item.disabled = it.disabled !== undefined ? Boolean(it.disabled) : (!cmd || !this.bus.isEnabled(cmd, this));
      } else {
        item.disabled = Boolean(it.disabled);
      }
      return item;
    });
  }

  async _runToolbarItem(item) {
    if (!item) return;
    if (item.disabled) {
      this.notify(item.disabledReason || `“${item.label}”当前不可用`, 'warn');
      return;
    }
    this.focusArea = 'content';
    if (item.command) await this.runCommand(item.command, item.args);
    else if (typeof item.run === 'function') {
      try { await item.run(this); } catch (err) { this.showError(err); }
    }
    this.dirty = true;
  }

  async _handleToolbarKey(key) {
    const items = this._buildToolbar(this.views.get(this.activeViewId));
    const n = items.length;
    if (n === 0) { this.focusArea = 'content'; return true; }
    this.toolbarItems = items;
    this.toolbarCursor = Math.max(0, Math.min(n - 1, this.toolbarCursor));
    if (key === 'Escape' || key === 'Up' || key === 'Down' || key === 'F2') {
      this.focusArea = 'content';
      return true;
    }
    if (key === 'Left' || key === 'Shift-Tab') { this.toolbarCursor = (this.toolbarCursor - 1 + n) % n; return true; }
    if (key === 'Right' || key === 'Tab') { this.toolbarCursor = (this.toolbarCursor + 1) % n; return true; }
    if (key === 'Home') { this.toolbarCursor = 0; return true; }
    if (key === 'End') { this.toolbarCursor = n - 1; return true; }
    if (key === 'PageUp') { this.toolbarCursor = Math.max(0, this.toolbarCursor - 5); return true; }
    if (key === 'PageDown') { this.toolbarCursor = Math.min(n - 1, this.toolbarCursor + 5); return true; }
    if (key === 'Enter' || key === 'Space' || key === ' ') {
      await this._runToolbarItem(items[this.toolbarCursor]);
      return true;
    }
    // 其它全局键（Ctrl-P、F1、Ctrl-T、退出等）交回正常命令分发。
    this.focusArea = 'content';
    return false;
  }

  async onKey(key) {
    if (!key) return;
    // 模态优先级最高
    if (this.modals.length > 0) {
      const top = this.modals[this.modals.length - 1];
      if (key === 'Ctrl-c') {
        this.closeModal(top);
        if (top.onCancel) top.onCancel();
        this.dirty = true;
        return;
      }
      try {
        await top.handleKey(this, key);
      } catch (err) {
        this.showError(err);
      }
      this.dirty = true;
      return;
    }
    if (key === 'Ctrl-c') {
      this.notify('使用 Ctrl-Q 退出；Ctrl-P 打开命令面板', 'info');
      return;
    }
    // F2 聚焦当前视图的二级菜单栏；窄到没有菜单栏时直接打开全部命令。
    if (key === 'F2') {
      const layout = this._layout && this._layout.toolbar ? this._layout : computeLayout(this.cols, this.rows, { modal: this.modals.length > 0 });
      if (!layout.toolbar) { await this.openPalette(); return; }
      this.focusArea = this.focusArea === 'toolbar' ? 'content' : 'toolbar';
      if (this.focusArea === 'toolbar') {
        this.toolbarItems = this._buildToolbar(this.views.get(this.activeViewId));
        // 记住上一次停留的菜单项；切换视图时才回到第一项，减少重复按键。
        this.toolbarCursor = Math.max(0, Math.min(Math.max(0, this.toolbarItems.length - 1), this.toolbarCursor));
      }
      this.dirty = true;
      return;
    }
    if (this.focusArea === 'toolbar') {
      const handled = await this._handleToolbarKey(key);
      this.dirty = true;
      if (handled) return;
    }
    // 顶层左右方向键是全局视图切换：先于视图/原始输入处理，任何视图（含代码、文件、搜索框）
    // 都不能再吞掉它；边界处停住不循环，保留“左/右”的方位感。模态内的方向键仍由模态自己处理。
    if (key === 'Left' || key === 'Right') {
      await this.activateAdjacent(key === 'Left' ? -1 : 1);
      this.dirty = true;
      return;
    }
    const view = this.activeViewId ? this.views.get(this.activeViewId) : null;
    // 视图处于“原始输入”状态（如搜索框、多行查看器）时，按键先交给视图，不触发单键命令。
    if (view && typeof view.wantsRawInput === 'function') {
      let raw = false;
      try { raw = view.wantsRawInput(this) === true; } catch { raw = false; }
      if (raw) {
        let handled;
        try { handled = await view.handleKey(key, this); } catch (err) { this.showError(err); return; }
        if (handled === false || handled === undefined) { if (key === '?') await this.showHelp(); }
        this.dirty = true;
        return;
      }
    }
    // 先按视图内绑定查找，再全局。
    // 真实终端里空格键由输入解码器以字面量 ' ' 到达；命令绑定统一写作 'Space'（显示名也是 Space）。
    // 只在命令查找时归一化，模态框/原始输入（表单、编辑器、搜索框）仍收到字面空格以输入文本。
    const bindingKey = key === ' ' ? 'Space' : key;
    const cmd = this.bus.findByKey(bindingKey, this.activeViewId);
    if (cmd) { await this.runCommand(cmd.id); return; }
    let handled = false;
    if (view && typeof view.handleKey === 'function') {
      try {
        handled = await view.handleKey(key, this);
      } catch (err) {
        this.showError(err);
        return;
      }
    }
    if (handled !== true) {
      // 未被视图消费的导航键：数字直达、左右切视图、? 帮助。
      if (/^[0-9-]$/.test(key)) {
        const target = this.viewIdForDigit(key);
        if (target) { if (target !== this.activeViewId) await this.activateView(target); this.dirty = true; return; }
      }
      if (key === '?') await this.showHelp();
    }
    this.dirty = true;
  }

  // ---------- 布局与渲染 ----------
  _contentRect() {
    return this._layout.body;
  }

  render() {
    const screen = new Screen(this.cols, this.rows);
    const theme = this.theme;
    const layout = computeLayout(this.cols, this.rows, { modal: this.modals.length > 0 });
    this._layout = layout;
    const view = this.activeViewId ? this.views.get(this.activeViewId) : null;
    screen.fill(0, 0, this.cols, this.rows, ' ', theme.style('canvas'));
    // 顶栏：品牌/配置名 + 当前视图/主题/版本（由统一 TitleBar 组件绘制）
    const rightMeta = `${view ? view.title : '无视图'} · ${THEME_LABELS[this.themeName] || this.themeName} · v${APP_VERSION}`;
    TitleBar(screen, layout, { theme, brand: 'life-os', profile: this.profileName, right: (!layout.minimal || layout.cols >= 40) ? rightMeta : '' });
    const tabs = this.viewOrder.map((id, i) => ({ id, title: this.views.get(id).title, key: i < 9 ? String(i + 1) : i === 9 ? '0' : '-' }));
    const activeIdx = Math.max(0, this.viewOrder.indexOf(this.activeViewId));
    TopMenu(screen, layout, tabs, activeIdx, theme);
    if (layout.divider) {
      Text(screen, layout.divider.x, layout.divider.y, layout.minimal ? '-' : (theme.unicode ? '─' : '=').repeat(layout.divider.w), layout.divider.w, theme.style('headerLine'));
    }
    // 统一二级菜单栏：所有视图在这里呈现自己的筛选、模式与常用动作。
    if (layout.toolbar) {
      this.toolbarItems = this._buildToolbar(view);
      this.toolbarCursor = Math.max(0, Math.min(Math.max(0, this.toolbarItems.length - 1), this.toolbarCursor));
      ViewToolbar(screen, layout.toolbar, {
        theme, items: this.toolbarItems, cursor: this.toolbarCursor, focused: this.focusArea === 'toolbar',
      });
    }
    const rect = layout.body;
    if (view) {
      try {
        view.render(this, screen, rect);
      } catch (err) {
        this._logError(err);
        const msg = err && err.message ? err.message : String(err);
        screen.put(rect.x + 2, rect.y + 2, `视图渲染出错：${msg}`, rect.w - 4, theme.style('danger'));
        screen.put(rect.x + 2, rect.y + 4, '按 Ctrl-P 切换其它视图，或按 Ctrl-Q 退出后查看日志。', rect.w - 4, theme.style('muted'));
      }
    } else {
      screen.put(rect.x + 2, rect.y + 1, '尚未注册任何视图。', rect.w - 2, theme.style('muted'));
    }

    // 提示栏
    const hints = [];
    if (this.focusArea === 'toolbar') {
      hints.push(['←→', '选择'], ['Enter', '执行'], ['Home/End', '首尾'], ['Esc', '返回内容'], ['?', '帮助']);
    } else if (view && typeof view.hints === 'function') {
      try {
        const vh = view.hints(this);
        if (vh) hints.push(...vh);
      } catch { /* 忽略提示错误 */ }
    }
    if (this.focusArea !== 'toolbar' && layout.toolbar) hints.unshift(['F2', '二级菜单']);
    if (hints.length === 0) {
      hints.push(['?', '帮助'], ['Ctrl-P', '命令面板'], ['Ctrl-Q', '退出']);
    }
    HintBar(screen, layout, hints, theme);

    // 状态栏
    const last = this.notifications[this.notifications.length - 1];
    let statusLeft = last ? `${last.level === 'error' ? '✗' : last.level === 'warn' ? '!' : last.level === 'ok' ? '✓' : '·'} ${last.message}` : `就绪 · 数据目录 ${this.store.home}`;
    let level = last ? (last.level === 'ok' ? 'info' : last.level) : 'info';
    if (this._statusOverride) { statusLeft = this._statusOverride; level = this._statusLevel || 'info'; }
    StatusBar(screen, layout, {
      left: statusLeft,
      right: `${THEME_LABELS[this.themeName] || this.themeName} · Ctrl-P 命令`,
      level, theme,
    });

    // 模态（只绘制栈顶）
    if (this.modals.length > 0) {
      const top = this.modals[this.modals.length - 1];
      try {
        top.render(this, screen);
      } catch (err) {
        this._logError(err);
        screen.put(1, 2, `模态渲染出错：${err && err.message ? err.message : err}`, this.cols - 2, theme.style('danger'));
      }
    }

    this.lastScreen = screen;
    return screen;
  }

  setStatusOverride(text, level = 'info') {
    this._statusOverride = text || null;
    this._statusLevel = level;
    this.dirty = true;
  }

  onResize(cols, rows) {
    // 真实终端尺寸是唯一来源；不放大到“假想最小尺寸”之外，避免在更小窗口里溢出换行。
    const size = clampSize(cols, rows);
    this.cols = size.cols;
    this.rows = size.rows;
    this.lastRows = this.rows;
    for (const id of this.viewOrder) {
      const v = this.views.get(id);
      if (v.onResize) { try { v.onResize(this); } catch (err) { this._logError(err); } }
    }
    this.dirty = true;
    if (this.running) this._scheduleResizeFlush();
  }

  _scheduleResizeFlush() {
    // 尾沿防抖：拖动/缩放窗口时 conhost 会连续派发 resize。只记住最新尺寸，
    // 等尺寸安静 80ms 后再整帧重绘；期间不向旧视口写整帧，既避免中间态闪烁，
    // 也避开 Windows 旧版 conhost 在“连续 resize + 全屏 VT 重绘”下的崩溃。
    if (this._resizeTimer) { clearTimeout(this._resizeTimer); this._resizeTimer = null; }
    this._resizeTimer = setTimeout(() => {
      this._resizeTimer = null;
      if (!this.running) return;
      try { this._renderAndFlush(); } catch (err) { this._logError(err); }
    }, 80);
    if (this._resizeTimer.unref) this._resizeTimer.unref();
  }

  // ---------- 运行循环 ----------
  start() {
    if (this.running) return this.exitPromise;
    this.running = true;
    this.decoder = new InputDecoder();
    this.exitPromise = new Promise((resolve) => { this._resolveExit = resolve; });

    const out = this.stdout;
    this._write = (s) => this.adapter.write(s);
    this.adapter.enter();
    this._renderAndFlush();

    this._utf8 = new Utf8Decoder('utf8');
    this._escTimer = null;
    this._dispatchKeys = (keys) => {
      for (const key of keys) {
        this._chain = (this._chain || Promise.resolve()).then(async () => {
          try { await this.onKey(key); } catch (err) { this.showError(err); }
          this._renderAndFlush();
        });
      }
    };
    this._onData = (chunk) => {
      const text = Buffer.isBuffer(chunk) ? this._utf8.write(chunk) : String(chunk ?? '');
      const keys = this.decoder.push(text);
      if (keys.length > 0) this._dispatchKeys(keys);
      // 单独的 ESC（用户按 Esc 关闭模态/退出搜索）在流里没有后续字节可等：
      // 短暂等待可能的 CSI 序列尾部，超时后冲刷为 Escape 键。
      if (this._escTimer) { clearTimeout(this._escTimer); this._escTimer = null; }
      if (this.decoder.pending && this.decoder.pending.startsWith('\x1b')) {
        this._escTimer = setTimeout(() => {
          this._escTimer = null;
          if (!this.running) return;
          const flushed = this.decoder.flush();
          if (flushed.length > 0) this._dispatchKeys(flushed);
        }, 40);
        if (this._escTimer.unref) this._escTimer.unref();
      }
    };
    // 终端流/管道被关闭（放大缩小、窗口关闭、Ctrl-C 后写入）时只记录，不变成未捕获异常。
    this._onStreamError = (err) => {
      try { this._logError(err); } catch { /* 忽略 */ }
    };
    this.adapter.onError(this._onStreamError);
    this._onResize = () => {
      try {
        const size = this.adapter.size;
        const cols = Number.isFinite(size.cols) && size.cols > 0 ? size.cols : this.cols;
        const rows = Number.isFinite(size.rows) && size.rows > 0 ? size.rows : this.rows;
        this.onResize(cols, rows);
      } catch (err) {
        this._logError(err);
        this._scheduleResizeFlush();
      }
    };
    this.adapter.onData(this._onData);
    this.adapter.onResize(this._onResize);

    this._timer = setInterval(() => {
      let changed = false;
      for (const id of this.viewOrder) {
        const v = this.views.get(id);
        if (v.onTick) {
          try { if (v.onTick(this) === true && id === this.activeViewId) changed = true; } catch (err) { this._logError(err); }
        }
      }
      if ((changed || this.dirty) && !this._resizeTimer) this._renderAndFlush();
    }, 250);
    if (this._timer.unref) this._timer.unref();
    return this.exitPromise;
  }

  _renderAndFlush() {
    if (!this.running) return;
    this.dirty = false;
    let screen;
    try {
      screen = this.render();
    } catch (err) {
      this._logError(err);
      return;
    }
    try { this.adapter.write(frameToAnsi(screen, { color: this.color, legacyBottom: this.legacyConsole })); } catch (err) { this._logError(err); }
  }

  stop(code = 0) {
    if (!this.running) return;
    this.running = false;
    if (this._timer) clearInterval(this._timer);
    if (this._resizeTimer) { clearTimeout(this._resizeTimer); this._resizeTimer = null; }
    if (this._escTimer) { clearTimeout(this._escTimer); this._escTimer = null; }
    // 退出前让关闭中的模态（如笔记编辑器）同步落盘未提交的草稿/内容，不丢用户数据。
    for (const modal of [...this.modals]) {
      if (modal && typeof modal.onAppStop === 'function') {
        try { modal.onAppStop(this); } catch (err) { this._logError(err); }
      }
    }
    const cur = this.activeViewId ? this.views.get(this.activeViewId) : null;
    if (cur && cur.deactivate) { try { cur.deactivate(this); } catch (err) { this._logError(err); } }
    if (this._onData) this.adapter.offData(this._onData);
    if (this._onResize) this.adapter.offResize(this._onResize);
    if (this._onStreamError) { try { this.adapter.offError(this._onStreamError); } catch { /* ignore */ } }
    this.adapter.leave();
    this.exitCode = code;
    if (this._resolveExit) this._resolveExit(code);
  }
}
