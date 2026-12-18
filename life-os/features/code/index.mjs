// 代码只读浏览视图：项目文件树（忽略 .git/node_modules 等与 .gitignore）、语法着色、大纲、项目内文本搜索与跳转行。
// 只读：不写文件、不执行任何代码。语法着色为轻量词法级（非完整解析器），用于快速阅读。
import { InfoModal, FormModal } from '../../core/tui/modals.mjs';
import { drawListWindow, ensureVisible, clamp } from '../../core/tui/widgets.mjs';
import { PageHeader, RichText, EmptyState, Text, ScrollInfo } from '../../core/tui/components.mjs';
import { truncateToWidth, stringWidth, sanitizeText as sanitizeCodeText } from '../../core/tui/screen.mjs';
import {
  detectLanguage, highlightLines, searchInLines, parseGoToLine, scanProject, projectStats, searchProject, projectOutline, formatBytes,
} from '../../services/code.mjs';
import { listRoots, readTextFile, addRoot } from '../../services/files.mjs';

function buildTree(scan) {
  const root = { name: '', rel: '', kind: 'dir', children: [] };
  const ensureDir = (rel) => {
    let node = root;
    let acc = '';
    for (const part of rel.split('/').filter(Boolean)) {
      acc = acc ? `${acc}/${part}` : part;
      let child = node.children.find((c) => c.kind === 'dir' && c.name === part);
      if (!child) { child = { name: part, rel: acc, kind: 'dir', children: [] }; node.children.push(child); }
      node = child;
    }
    return node;
  };
  for (const d of scan.dirs || []) ensureDir(d);
  for (const f of scan.files || []) {
    const parts = f.split('/');
    const name = parts.pop();
    const parent = ensureDir(parts.join('/'));
    parent.children.push({ name, rel: f, kind: 'file' });
  }
  const sortNode = (node) => {
    node.children.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'en') : a.kind === 'dir' ? -1 : 1));
    for (const c of node.children) if (c.kind === 'dir') sortNode(c);
  };
  sortNode(root);
  return root;
}

function flatten(root, collapsed, filter) {
  const out = [];
  const q = filter ? filter.toLowerCase() : '';
  const walk = (node, depth) => {
    for (const c of node.children) {
      const match = !q || c.rel.toLowerCase().includes(q) || c.name.toLowerCase().includes(q);
      if (c.kind === 'dir') {
        const hasMatchingChild = q ? subtreeMatches(c, q) : true;
        if (q && !match && !hasMatchingChild) continue;
        out.push({ name: c.name, rel: c.rel, kind: 'dir', depth });
        if (!collapsed.has(c.rel)) walk(c, depth + 1);
      } else if (match) {
        out.push({ name: c.name, rel: c.rel, kind: 'file', depth });
      }
    }
  };
  walk(root, 0);
  return out;
}

function subtreeMatches(node, q) {
  for (const c of node.children) {
    if (c.rel.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)) return true;
    if (c.kind === 'dir' && subtreeMatches(c, q)) return true;
  }
  return false;
}

export class CodeView {
  constructor({ store, bus, ctx = null }) {
    this.id = 'code';
    this.title = '代码';
    this.store = store;
    this.bus = bus;
    this.ctx = ctx;
    this.rootId = null;
    this.dirRel = '';
    this.scan = null;
    this.tree = null;
    this.collapsed = new Set();
    this.items = [];
    this.cursor = 0;
    this.scroll = 0;
    this.mode = 'browse'; // browse | filter | viewer | goto | search | results
    this.filter = '';
    this.filterDraft = '';
    this.file = null; // {rel,name,lang,lines,highlighted,text,encoding,size,mtime}
    this.viewScroll = 0;
    this.targetLine = null;
    this.returnMode = 'browse';
    this.gotoInput = '';
    this.searchDraft = '';
    this.searchInfo = null;
    this.hits = [];
    this.hitCursor = 0;
    this.hitScroll = 0;
    this.message = '';
    this._unregs = [];
  }

  activate(app) {
    if (this._unregs.length === 0) this._registerCommands(app);
    this.reload();
  }

  deactivate() {
    if (['filter', 'goto', 'search'].includes(this.mode)) this.mode = this.file ? 'viewer' : 'browse';
    this.dirty = false;
  }

  reload() {
    const roots = listRoots(this.store);
    if (!roots.some((r) => r.id === this.rootId)) {
      this.rootId = roots.length ? roots[0].id : null;
      this.dirRel = '';
      this.file = null; this.mode = 'browse';
    }
    this._scan();
  }

  _scan() {
    this.message = '';
    if (!this.rootId) { this.scan = null; this.tree = null; this.items = []; return; }
    try {
      this.scan = scanProject(this.store, this.rootId, this.dirRel, { maxEntries: 5000 });
      this.tree = buildTree(this.scan);
    } catch (err) {
      this.scan = null; this.tree = null; this.items = [];
      this.message = `无法扫描项目：${err && err.message ? err.message : err}`;
    }
    this._rebuildItems();
  }

  _rebuildItems() {
    this.items = this.tree ? flatten(this.tree, this.collapsed, this.filter) : [];
    this.cursor = clamp(this.cursor, 0, Math.max(0, this.items.length - 1));
  }

  selected() { return this.items[clamp(this.cursor, 0, Math.max(0, this.items.length - 1))] || null; }

  _registerCommands(app) {
    const bus = this.bus || app.bus;
    const reg = (def) => this._unregs.push(bus.register(def));
    const V = ['code'];
    const browser = () => this.mode === 'browse' || this.mode === 'filter';
    reg({ id: 'code.open', title: '打开文件 / 展开目录', keys: ['Enter'], group: '代码', views: V, enabled: () => (this.mode === 'browse' && !!this.selected()) || (this.mode === 'results' && this.hits.length > 0), run: async (a) => {
      if (this.mode === 'results') { const hit = this.hits[this.hitCursor]; if (hit) this.openFile(a, hit.rel, hit.line); return; }
      this.openSelected(a);
    } });
    reg({ id: 'code.outline', title: '查看项目大纲', keys: ['o'], group: '代码', views: V, enabled: () => browser() || this.mode === 'viewer', description: '按文件列出定义/标题结构（最多 40 个文件）', run: async (a) => this.showOutline(a) });
    reg({ id: 'code.stats', title: '项目统计', keys: ['i'], group: '代码', views: V, enabled: () => browser() || this.mode === 'viewer', description: '文件数、行数、按语言统计与忽略项', run: async (a) => this.showStats(a) });
    reg({ id: 'code.search', title: '搜索项目内文本', keys: ['s'], group: '代码', views: V, enabled: () => !['filter', 'goto', 'search'].includes(this.mode), description: '在所有文本源码中搜索关键字（不区分大小写）', run: async () => { this.returnMode = this.mode; this.mode = 'search'; this.searchDraft = ''; this.hits = []; this.hitCursor = 0; this.hitScroll = 0; this.viewScroll = this.viewScroll; } });
    reg({ id: 'code.filter', title: '按文件名过滤文件树', keys: ['/'], group: '代码', views: V, enabled: () => this.mode === 'browse', run: async () => { this.mode = 'filter'; this.filterDraft = this.filter; } });
    reg({ id: 'code.goto', title: '跳到指定行', keys: ['g'], group: '代码', views: V, enabled: () => this.mode === 'viewer', run: async () => { this.mode = 'goto'; this.gotoInput = ''; } });
    reg({ id: 'code.close', title: '关闭当前文件（返回文件树）', keys: ['Escape'], group: '代码', views: V, hidden: true, enabled: () => this.mode === 'viewer', run: async () => { this.file = null; this.mode = 'browse'; this.targetLine = null; } });
    reg({ id: 'code.refresh', title: '重新扫描项目', keys: ['r'], group: '代码', views: V, enabled: () => this.mode === 'browse' || this.mode === 'filter', run: async (a) => { this.collapsed.clear(); this._scan(); a.notify('已重新扫描项目文件', 'info'); } });
    reg({ id: 'code.root.next', title: '切换根目录', keys: ['R'], group: '代码', views: V, enabled: () => !['filter', 'goto', 'search'].includes(this.mode), run: async (a) => this.cycleRoot(a) });
    reg({ id: 'code.addRoot', title: '添加工作区根目录', keys: ['a'], group: '代码', views: V, hidden: true, run: async (a) => this.openAddRoot(a) });
  }

  openAddRoot(app) {
    app.openModal(new FormModal({
      title: '添加代码根目录', width: 68,
      fields: [
        { name: 'path', label: '目录绝对路径', type: 'text', required: true, placeholder: '例如 D:\\projects' },
        { name: 'name', label: '显示名称（可选）', type: 'text' },
      ],
      onSave: async (v) => {
        const root = addRoot(this.store, v.path.trim(), { name: v.name.trim() || undefined });
        this.rootId = root.id; this.dirRel = ''; this.file = null; this.mode = 'browse'; this.cursor = 0; this.collapsed.clear();
        this._scan();
        app.notify(`已添加根目录：${root.name}`, 'ok');
      },
    }));
  }

  cycleRoot(app) {
    const roots = listRoots(this.store);
    if (roots.length <= 1) { app.notify(roots.length === 0 ? '尚未添加根目录：按 a 添加' : '只有一个根目录', 'info'); return; }
    const i = roots.findIndex((r) => r.id === this.rootId);
    const next = roots[(i + 1) % roots.length];
    this.rootId = next.id; this.dirRel = ''; this.file = null; this.mode = 'browse'; this.cursor = 0; this.collapsed.clear(); this.filter = '';
    this._scan();
    app.notify(`当前根目录：${next.name}（${next.path}）`, 'info');
  }

  openSelected(app) {
    const it = this.selected();
    if (!it) return;
    if (it.kind === 'dir') {
      if (this.collapsed.has(it.rel)) this.collapsed.delete(it.rel); else this.collapsed.add(it.rel);
      this._rebuildItems();
      return;
    }
    this.openFile(app, it.rel, null);
  }

  openFile(app, rel, targetLine) {
    try {
      const res = readTextFile(this.store, this.rootId, rel);
      const lines = res.text.replace(/\r\n?/g, '\n').split('\n');
      const lang = detectLanguage(res.name);
      let highlighted;
      try { highlighted = highlightLines(lines, lang.id); } catch { highlighted = null; }
      this.file = { rel: res.rel, name: res.name, rootId: res.rootId, lang, lines, highlighted: highlighted || lines.map((l) => [{ text: l, style: null }]), encoding: res.encoding, size: res.size, abs: res.abs };
      this.viewScroll = 0;
      this.targetLine = targetLine && targetLine > 0 ? targetLine : null;
      this.mode = 'viewer';
      this.returnMode = 'viewer';
      this.message = '';
      if (this.targetLine) {
        this.viewScroll = clamp(this.targetLine - 1 - 3, 0, Math.max(0, lines.length - 1));
      }
    } catch (err) {
      app.notify(`无法打开文件：${err && err.message ? err.message : err}`, 'error');
    }
  }

  showOutline(app) {
    const lines = [];
    if (!this.rootId) { app.notify('请先添加根目录', 'info'); return; }
    let res;
    try { res = projectOutline(this.store, this.rootId, this.dirRel || '', { maxFiles: 40 }); } catch (err) { app.showError(err); return; }
    lines.push(`项目大纲 · 根目录 ${this.rootName()} · 目录 /${this.dirRel || ''}（最多 40 个文件）`);
    lines.push('');
    if (res.groups.length === 0) lines.push('没有找到可解析的定义或标题。');
    for (const g of res.groups) {
      lines.push(`── ${g.rel}  [${g.lang ? g.lang.label || g.lang : ''}] ──`);
      if (!g.items || g.items.length === 0) lines.push('   （无结构信息）');
      for (const it of (g.items || [])) lines.push(`  ${String(it.line + 1).padStart(4)}  ${'  '.repeat(Math.min(it.level || 0, 4))}${it.title}`);
      lines.push('');
    }
    if (res.filesRead === 0) lines.push('（没有可读取的文本文件）');
    app.openModal(new InfoModal({ title: '项目大纲', lines, footer: 'Esc / Enter 关闭 · ↑↓ 滚动' }));
  }

  showStats(app) {
    if (!this.rootId) { app.notify('请先添加根目录', 'info'); return; }
    let s;
    try { s = projectStats(this.store, this.rootId, this.dirRel || ''); } catch (err) { app.showError(err); return; }
    const lines = [];
    lines.push(`根目录：${this.rootName()}   目录：/${this.dirRel || ''}`);
    lines.push(`文件：${s.totalFiles} 个（文本 ${s.textFiles} · 二进制 ${s.binaryFiles} · 跳过过大 ${s.skippedLarge}）`);
    lines.push(`目录：${s.dirs} 个 · 总大小 ${formatBytes(s.totalBytes)} · 文本行数 ${s.totalLines}`);
    lines.push(`忽略：.gitignore/默认忽略列表 ${s.ignored} 项 · 符号链接 ${s.symlinkSkipped} 项 · 不可读 ${s.unreadable} 项${s.truncated ? ' · 扫描达到上限，结果已截断' : ''}`);
    lines.push('');
    lines.push('按语言：');
    for (const l of s.languages) lines.push(`  ${String(l.label).padEnd(14)} ${String(l.lines).padStart(7)} 行  ${String(l.files).padStart(4)} 文件  ${formatBytes(l.bytes)}`);
    if (s.languages.length === 0) lines.push('  （无文本文件）');
    app.openModal(new InfoModal({ title: '项目统计', lines, footer: 'Esc / Enter 关闭 · ↑↓ 滚动' }));
  }

  rootName() {
    const r = listRoots(this.store).find((x) => x.id === this.rootId);
    return r ? r.name : '';
  }

  wantsRawInput() {
    return this.mode === 'goto' || this.mode === 'search' || this.mode === 'filter';
  }

  async handleKey(key, app) {
    if (this.mode === 'goto') {
      if (key === 'Escape') { this.mode = 'viewer'; this.gotoInput = ''; return true; }
      if (key === 'Backspace') { this.gotoInput = this.gotoInput.slice(0, -1); return true; }
      if (key === 'Enter') {
        try {
          const ln = parseGoToLine(this.gotoInput, this.file ? this.file.lines.length : 0);
          this.viewScroll = clamp(ln - 1 - 3, 0, Math.max(0, this.file.lines.length - 1));
          this.targetLine = ln;
          this.mode = 'viewer'; this.gotoInput = '';
          app.notify(`已跳到第 ${ln} 行`, 'info');
        } catch (err) { app.notify(err.message, 'warn'); }
        return true;
      }
      if (typeof key === 'string' && /^[0-9L:l]$/.test(key)) { this.gotoInput += key; return true; }
      return true;
    }
    if (this.mode === 'filter') {
      if (key === 'Enter') { this.mode = 'browse'; this.filter = this.filterDraft.trim(); this.cursor = 0; this._rebuildItems(); return true; }
      if (key === 'Escape') { this.filter = ''; this.filterDraft = ''; this.mode = 'browse'; this.cursor = 0; this._rebuildItems(); return true; }
      if (key === 'Backspace') { this.filterDraft = Array.from(this.filterDraft).slice(0, -1).join(''); this.filter = this.filterDraft.trim(); this.cursor = 0; this._rebuildItems(); return true; }
      if (key === 'Space' || key === ' ') { this.filterDraft += ' '; this.filter = this.filterDraft.trim(); this.cursor = 0; this._rebuildItems(); return true; }
      if (typeof key === 'string' && key.length === 1 && !/^[\x00-\x1f]$/.test(key)) { this.filterDraft += key; this.filter = this.filterDraft.trim(); this.cursor = 0; this._rebuildItems(); return true; }
      if (key === 'Down') { this.cursor = clamp(this.cursor + 1, 0, Math.max(0, this.items.length - 1)); return true; }
      if (key === 'Up') { this.cursor = Math.max(0, this.cursor - 1); return true; }
      return true;
    }
    if (this.mode === 'search') {
      if (key === 'Escape') { this.mode = this.returnMode === 'search' ? 'browse' : this.returnMode; this.searchDraft = ''; this.hits = []; return true; }
      if (key === 'Backspace') { this.searchDraft = Array.from(this.searchDraft).slice(0, -1).join(''); this._runSearch(); return true; }
      if (key === 'Space' || key === ' ') { this.searchDraft += ' '; this._runSearch(); return true; }
      if (typeof key === 'string' && key.length === 1 && !/^[\x00-\x1f]$/.test(key)) { this.searchDraft += key; this._runSearch(); return true; }
      if (key === 'Enter') {
        if (this.hits.length === 0) { app.notify('没有可打开的搜索结果', 'info'); return true; }
        this.mode = 'results'; this.hitCursor = 0; this.hitScroll = 0;
        return true;
      }
      if (key === 'Down') { this.hitCursor = clamp(this.hitCursor + 1, 0, Math.max(0, this.hits.length - 1)); return true; }
      if (key === 'Up') { this.hitCursor = Math.max(0, this.hitCursor - 1); return true; }
      return true;
    }
    if (this.mode === 'results') {
      if (key === 'Escape') { this.mode = 'search'; return true; }
      if (key === 'Down' || key === 'j') { this.hitCursor = clamp(this.hitCursor + 1, 0, Math.max(0, this.hits.length - 1)); return true; }
      if (key === 'Up' || key === 'k') { this.hitCursor = Math.max(0, this.hitCursor - 1); return true; }
      if (key === 'Enter') {
        const hit = this.hits[this.hitCursor];
        if (!hit) return true;
        this.openFile(app, hit.rel, hit.line);
        return true;
      }
      return true;
    }
    if (this.mode === 'viewer') {
      const lines = this.file.lines.length;
      const page = Math.max(3, (app ? app.rows : 30) - 11);
      switch (key) {
        case 'Down': case 'j': this.viewScroll = clamp(this.viewScroll + 1, 0, Math.max(0, lines - 1)); return true;
        case 'Up': case 'k': this.viewScroll = clamp(this.viewScroll - 1, 0, Math.max(0, lines - 1)); return true;
        case 'PageDown': case ' ': this.viewScroll = clamp(this.viewScroll + page, 0, Math.max(0, lines - 1)); return true;
        case 'PageUp': this.viewScroll = clamp(this.viewScroll - page, 0, Math.max(0, lines - 1)); return true;
        case 'Home': this.viewScroll = 0; return true;
        case 'End': this.viewScroll = Math.max(0, lines - 1); return true;
        case 'q': this.file = null; this.mode = 'browse'; this.targetLine = null; return true;
        default: return false;
      }
    }
    // browse
    const n = this.items.length;
    switch (key) {
      case 'Down': case 'j': this.cursor = clamp(this.cursor + 1, 0, Math.max(0, n - 1)); return true;
      case 'Up': case 'k': this.cursor = Math.max(0, this.cursor - 1); return true;
      case 'PageDown': this.cursor = clamp(this.cursor + 10, 0, Math.max(0, n - 1)); return true;
      case 'PageUp': this.cursor = Math.max(0, this.cursor - 10); return true;
      case 'Home': this.cursor = 0; return true;
      case 'End': this.cursor = Math.max(0, n - 1); return true;
      case 'Left': { const it = this.selected(); if (it && it.kind === 'dir' && !this.collapsed.has(it.rel)) { this.collapsed.add(it.rel); this._rebuildItems(); return true; } return true; }
      case 'Right': { const it = this.selected(); if (it && it.kind === 'dir' && this.collapsed.has(it.rel)) { this.collapsed.delete(it.rel); this._rebuildItems(); return true; } return true; }
      case 'Backspace': if (this.filter) { this.filter = ''; this.filterDraft = ''; this.cursor = 0; this._rebuildItems(); return true; } return true;
      default: return false;
    }
  }

  _runSearch() {
    const q = this.searchDraft.trim();
    this.hitCursor = 0; this.hitScroll = 0;
    if (!q) { this.hits = []; this.searchInfo = null; return; }
    try {
      const res = searchProject(this.store, this.rootId, this.dirRel || '', q, { caseSensitive: false, maxResults: 100, maxFiles: 2000 });
      this.hits = res.results || [];
      this.searchInfo = res;
    } catch { this.hits = []; this.searchInfo = null; }
  }

  hints() {
    if (this.mode === 'search') return [['输入', '搜索关键字'], ['Enter', '查看结果'], ['Esc', '取消']];
    if (this.mode === 'results') return [['↑↓', '选择结果'], ['Enter', '打开并跳到行'], ['Esc', '返回搜索']];
    if (this.mode === 'goto') return [['数字', '行号'], ['Enter', '跳转'], ['Esc', '取消']];
    if (this.mode === 'filter') return [['输入', '过滤文件名'], ['Enter', '保留过滤'], ['Esc', '清除']];
    if (this.mode === 'viewer') return [['↑↓', '滚动'], ['←→', '切视图'], ['o', '大纲'], ['g', '跳行'], ['s', '搜索文本'], ['i', '统计'], ['Esc', '关闭文件'], ['?', '帮助']];
    return [['Enter', '打开/折叠'], ['←→', '切视图'], ['o', '大纲'], ['i', '统计'], ['s', '搜索文本'], ['/', '过滤'], ['g', '跳行'], ['R', '切换根'], ['?', '帮助']];
  }

  getHelp() {
    return [
      '文件树来自你添加的根目录：默认忽略 .git、node_modules、dist、build 等依赖/产物目录，并遵循目录内的 .gitignore。',
      '按 Enter 打开文件或展开/折叠目录；左右方向键在顶层视图间切换（到两端停住），/ 过滤文件名（Enter 保留，Esc 清除）。',
      '打开文件后：↑↓/PgUp/PgDn 滚动，g 跳到行号，s 搜索项目内文本（Enter 查看结果，在结果中 Enter 打开并跳到对应行），o 大纲，i 统计，Esc 关闭文件。',
      '只读查看：不会修改或执行项目中的任何文件；超大文件（超过配置上限）与二进制文件不会被打开。语法高亮为轻量实现，不等于完整解析。',
    ];
  }

  render(app, screen, rect) {
    const theme = app.theme;
    let y = rect.y;
    if (this.mode === 'viewer' && this.file) {
      this._renderViewer(app, screen, rect);
      return;
    }
    if (this.mode === 'results') {
      this._renderResults(app, screen, rect);
      return;
    }
    const roots = listRoots(this.store);
    const root = roots.find((r) => r.id === this.rootId);
    const padX = rect.w >= 56 ? 2 : 1;
    const x0 = rect.x + padX;
    const w0 = Math.max(4, rect.w - padX * 2);
    y = PageHeader(screen, { x: rect.x, y, w: rect.w, h: 1 }, {
      theme, icon: theme.unicode ? '⌘' : '#',
      title: root ? `代码浏览（只读）· 根目录：${root.name}` : '代码浏览（只读）· 尚未添加根目录',
      meta: root ? root.path : '',
    });
    const info = this.scan ? `文件 ${this.scan.files.length} · 目录 ${this.scan.dirs.length} · 忽略 ${this.scan.ignored}${this.scan.truncated ? ' · 已达扫描上限（部分显示）' : ''}${this.scan.symlinkSkipped ? ` · 跳过符号链接 ${this.scan.symlinkSkipped}` : ''}` : '';
    RichText(screen, x0, y, [
      ...(this.filter ? [[`过滤：“${sanitizeCodeText(this.filter)}”  `, 'info']] : []),
      [info || '只读浏览项目文件', info ? 'textMuted' : 'muted'],
    ], w0, theme);
    y += 1;
    if (this.mode === 'search') {
      Text(screen, x0, y, `搜索文本：${this.searchDraft}▏`, w0, theme.style('inputFocus'));
      y += 1;
      const infoLine = this.searchDraft.trim() && this.searchInfo ? `匹配 ${this.hits.length} 处${this.searchInfo.truncated ? '（已截断）' : ''} · 已扫描 ${this.searchInfo.filesSearched} 个文件${this.searchInfo.skippedLarge || this.searchInfo.skippedBinary ? ` · 跳过 ${this.searchInfo.skippedLarge} 个大文件 / ${this.searchInfo.skippedBinary} 个二进制` : ''}` : '输入关键字后搜索当前根目录内的文本文件（不区分大小写，最多 100 条结果）';
      Text(screen, x0, y, infoLine, w0, theme.style('muted'));
      y += 2;
      const listRect = { x: x0, y, w: w0, h: Math.max(1, rect.y + rect.h - y - 1) };
      drawListWindow(screen, listRect, {
        items: this.hits, cursor: this.hitCursor, scroll: this.hitScroll, theme, emptyText: this.searchDraft.trim() ? '没有匹配的文本' : '等待输入关键字…',
        renderRow: (h) => `${h.rel}:${h.line}   ${h.text.trim()}`,
      });
      this.hitScroll = ensureVisible(this.hitCursor, this.hitScroll, listRect.h, this.hits.length);
      ScrollInfo(screen, listRect, { theme, current: this.hitCursor, total: this.hits.length });
      return;
    }
    if (this.mode === 'filter') Text(screen, x0, y, `过滤文件名：${this.filterDraft}▏`, w0, theme.style('inputFocus'));
    else if (this.message) Text(screen, x0, y, this.message, w0, theme.style('warning'));
    y += 1;
    const listRect = { x: x0, y: Math.max(y, rect.y + 4), w: w0, h: Math.max(1, rect.y + rect.h - Math.max(y, rect.y + 4) - 1) };
    if (!root) {
      EmptyState(screen, { x: listRect.x, y: listRect.y, w: listRect.w, h: listRect.h }, {
        theme, icon: theme.unicode ? '⌘' : '#', title: '还没有代码根目录。',
        text: '应用只会扫描你显式添加的目录，不会执行或修改其中的文件。可以在「设置」中管理根目录。',
      });
      return;
    }
    const renderRow = (it) => {
      const indent = '  '.repeat(it.depth);
      if (it.kind === 'dir') {
        const folded = this.collapsed.has(it.rel);
        return `${indent}${folded ? '▸' : '▾'} [目录] ${it.name}/`;
      }
      const lang = detectLanguage(it.name);
      return `${indent}  [文件] ${it.name}   ${lang.label}`;
    };
    drawListWindow(screen, listRect, { items: this.items, cursor: this.cursor, scroll: this.scroll, theme, renderRow, emptyText: this.filter ? `没有匹配“${this.filter}”的文件` : '（没有可显示的文件）' });
    this.scroll = ensureVisible(this.cursor, this.scroll, listRect.h, this.items.length);
    ScrollInfo(screen, listRect, { theme, current: this.cursor, total: this.items.length });
  }

  _renderResults(app, screen, rect) {
    const theme = app.theme;
    const padX = rect.w >= 56 ? 2 : 1;
    const x0 = rect.x + padX;
    const w0 = Math.max(4, rect.w - padX * 2);
    let y = PageHeader(screen, { x: rect.x, y: rect.y, w: rect.w, h: 1 }, {
      theme, icon: theme.unicode ? '⌕' : '#',
      title: `搜索结果：“${sanitizeCodeText(this.searchDraft.trim())}”`,
      meta: `${this.hits.length} 处`,
    });
    y += 1;
    const listRect = { x: x0, y, w: w0, h: Math.max(1, rect.y + rect.h - y - 1) };
    drawListWindow(screen, listRect, {
      items: this.hits, cursor: this.hitCursor, scroll: this.hitScroll, theme, emptyText: '没有匹配的文本',
      renderRow: (h) => `${h.rel}:${h.line}  [${h.lang ? h.lang.label || h.lang : ''}]  ${h.text.trim()}`,
    });
    this.hitScroll = ensureVisible(this.hitCursor, this.hitScroll, listRect.h, this.hits.length);
    ScrollInfo(screen, listRect, { theme, current: this.hitCursor, total: this.hits.length });
  }

  _renderViewer(app, screen, rect) {
    const theme = app.theme;
    const f = this.file;
    const padX = rect.w >= 56 ? 2 : 1;
    const x0 = rect.x + padX;
    const w0 = Math.max(4, rect.w - padX * 2);
    let y = rect.y;
    if (this.mode === 'goto') {
      Text(screen, x0, y, `跳转到行：${this.gotoInput}▏  共 ${f.lines.length} 行`, w0, theme.style('inputFocus'));
    } else if (this.mode === 'search') {
      Text(screen, x0, y, `搜索当前文件：${this.searchDraft}▏`, w0, theme.style('inputFocus'));
    } else {
      y = PageHeader(screen, { x: rect.x, y, w: rect.w, h: 1 }, {
        theme, icon: theme.unicode ? '⌘' : '#', title: sanitizeCodeText(f.name),
        badge: '只读', meta: `${f.lang.label} · ${f.lines.length} 行 · ${formatBytes(f.size)} · ${f.encoding}`,
      });
    }
    if (this.mode === 'goto' || this.mode === 'search') y += 1;
    const sub = this.mode === 'search' && this.searchDraft.trim() && this.searchInfo
      ? `项目文本搜索：匹配 ${this.hits.length} 处`
      : `路径：/${f.rel}`;
    RichText(screen, x0, y, [[sub, this.mode === 'search' && this.searchDraft.trim() && this.searchInfo ? 'warning' : 'info']], w0, theme);
    y += 2;
    if (this.mode === 'search') {
      const listRect = { x: x0, y, w: w0, h: Math.max(1, rect.y + rect.h - y - 1) };
      drawListWindow(screen, listRect, {
        items: this.hits, cursor: this.hitCursor, scroll: this.hitScroll, theme, emptyText: this.searchDraft.trim() ? '本文件内没有匹配' : '输入关键字开始搜索当前文件',
        renderRow: (h) => `${h.rel}:${h.line}  ${h.text.trim()}`,
      });
      this.hitScroll = ensureVisible(this.hitCursor, this.hitScroll, listRect.h, this.hits.length);
      ScrollInfo(screen, listRect, { theme, current: this.hitCursor, total: this.hits.length });
      return;
    }
    const listTop = y;
    const visible = Math.max(1, rect.y + rect.h - listTop - 1);
    this.viewScroll = clamp(this.viewScroll, 0, Math.max(0, f.lines.length - 1));
    const total = f.lines.length;
    const gutterW = String(total).length;
    // 代码阅读区与正文共用终端画布：不铺代码底色或整行高亮色块，
    // 目标行只用行号槽的 ▸ 与加重前景色标记，语法高亮统一由当前主题提供。
    const panelX = x0;
    const panelW = w0;
    const gutterX = panelX + 1;
    const lineNoX = gutterX + 2;
    const codeX = lineNoX + gutterW + 2;
    const codeW = Math.max(1, panelX + panelW - codeX - 1);
    for (let i = 0; i < visible; i += 1) {
      const idx = this.viewScroll + i;
      if (idx >= total) break;
      const isTarget = this.targetLine && idx === this.targetLine - 1;
      const lineNo = String(idx + 1).padStart(gutterW, ' ');
      const gutterStyle = theme.style(isTarget ? 'codeGutterActive' : 'codeGutter');
      Text(screen, gutterX, listTop + i, isTarget ? (theme.unicode ? '▸' : '>') : ' ', 1, gutterStyle);
      Text(screen, lineNoX, listTop + i, lineNo, gutterW, gutterStyle);
      let x = codeX;
      let remaining = codeW;
      const tokens = f.highlighted[idx] || [{ text: f.lines[idx], style: null }];
      for (const tk of tokens) {
        if (remaining <= 0) break;
        const raw = String(tk.text).replace(/\t/g, '    ');
        const shown = truncateToWidth(raw, remaining);
        if (!shown) continue;
        const style = theme.style(tk.style || 'code');
        Text(screen, x, listTop + i, shown, remaining, style);
        const w = stringWidth(shown);
        x += w; remaining -= w;
      }
      if (idx === total - 1 && this.mode === 'goto') { /* 光标行由提示行显示 */ }
    }
    if (this.mode === 'goto') {
      Text(screen, x0, rect.y + rect.h - 2, `目标行：${this.gotoInput}▏  (Enter 确认，Esc 取消)`, w0, theme.style('inputFocus'));
    }
    const last = Math.min(total, this.viewScroll + visible);
    Text(screen, x0, rect.y + rect.h - 1, `行 ${Math.min(total, this.viewScroll + 1)}-${last} / ${total}${this.targetLine ? `  ·  目标第 ${this.targetLine} 行` : ''}`, w0, theme.style('muted'));
  }
}

export function registerCode(ctx) {
  const view = new CodeView({ store: ctx.store, bus: ctx.bus, ctx });
  ctx.registerView(view);
  return view;
}
