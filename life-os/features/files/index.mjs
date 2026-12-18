// 文件视图：浏览已配置根目录。所有访问经过 services/files.mjs 的路径安全校验（拒绝越界、符号链接与危险根目录）。
// 删除只移到应用回收站（files-trash），可在「回收站」恢复或彻底删除；不提供直接永久删除的快捷操作。
import { FormModal, ConfirmModal } from '../../core/tui/modals.mjs';
import { drawListWindow, ensureVisible, clamp } from '../../core/tui/widgets.mjs';
import { PageHeader, RichText, ScrollInfo, EmptyState, Divider, Text } from '../../core/tui/components.mjs';
import { truncateToWidth } from '../../core/tui/screen.mjs';
import {
  listRoots, addRoot, removeRoot, listDirectory, previewFile, createFile, createDirectory,
  renamePath, movePath, deletePath, searchFiles, formatBytes,
} from '../../services/files.mjs';

const ROOT_BASE = (store) => listRoots(store);

function baseName(p) {
  return String(p).split(/[\\/]/).filter(Boolean).pop() || '';
}

function relDirname(rel) {
  const parts = String(rel).split('/').filter(Boolean);
  parts.pop();
  return parts.join('/');
}

export class FilesView {
  constructor({ store, bus, ctx = null }) {
    this.id = 'files';
    this.title = '文件';
    this.store = store;
    this.bus = bus;
    this.ctx = ctx;
    this.rootId = null;
    this.cwd = '';
    this.entries = [];
    this.cursor = 0;
    this.scroll = 0;
    this.mode = 'browse'; // browse | preview | search
    this.query = '';
    this.hits = [];
    this.preview = null;
    this.previewScroll = 0;
    this.previewLines = [];
    this.message = '';
    this._unregs = [];
  }

  activate(app) {
    if (this._unregs.length === 0) this._registerCommands(app);
    this.reload();
  }

  reload() {
    const roots = ROOT_BASE(this.store);
    if (!roots.some((r) => r.id === this.rootId)) {
      this.rootId = roots.length ? roots[0].id : null;
      this.cwd = '';
      this.cursor = 0; this.scroll = 0; this.mode = 'browse';
    }
    this._refresh();
  }

  deactivate() {
    if (this.mode === 'search') this.mode = 'browse';
  }

  _registerCommands(app) {
    const bus = this.bus || app.bus;
    const reg = (def) => this._unregs.push(bus.register(def));
    const V = ['files'];
    reg({ id: 'file.addRoot', title: '添加工作区根目录', keys: ['a'], group: '文件', views: V, hidden: true, run: async (a) => this.openAddRoot(a) });
    reg({ id: 'file.roots.manage', title: '管理工作区根目录（在设置中）', group: '文件', views: V, hidden: true, run: async (a) => { a.notify('根目录管理在「设置」视图 → 文件根目录（m 管理）', 'info'); } });
    reg({ id: 'file.open', title: '打开目录 / 预览文件', keys: ['Enter'], group: '文件', views: V, description: '目录：进入；文件：预览（只读，支持 UTF-8/GB18030 等编码）', enabled: () => this.mode === 'browse' && this.entries.length > 0, run: async (a) => this.openSelected(a) });
    reg({ id: 'file.preview', title: '预览文件', keys: ['p'], group: '文件', views: V, enabled: () => this.mode === 'browse' && this.selected() && this.selected().kind === 'file', run: async (a) => this.openPreview(a, this.selected()) });
    reg({ id: 'file.up', title: '返回上一级目录', keys: ['Backspace'], group: '文件', views: V, enabled: () => this.mode === 'browse' && !!this.cwd, run: async () => this.goUp() });
    reg({ id: 'file.new', title: '新建文件', keys: ['n'], group: '文件', views: V, run: async (a) => this.openCreate(a, 'file') });
    reg({ id: 'file.mkdir', title: '新建目录', keys: ['N'], group: '文件', views: V, run: async (a) => this.openCreate(a, 'dir') });
    reg({ id: 'file.rename', title: '重命名', keys: ['r'], group: '文件', views: V, enabled: () => this.mode === 'browse' && !!this.selected(), run: async (a) => this.openRename(a) });
    reg({ id: 'file.move', title: '移动到其他目录', keys: ['m'], group: '文件', views: V, enabled: () => this.mode === 'browse' && !!this.selected(), run: async (a) => this.openMove(a) });
    reg({ id: 'file.delete', title: '删除（移入回收站）', keys: ['d'], group: '文件', views: V, enabled: () => this.mode === 'browse' && !!this.selected(), run: async (a) => this.confirmDelete(a) });
    reg({ id: 'file.search', title: '按文件名搜索', keys: ['/'], group: '文件', views: V, enabled: () => this.mode !== 'search', run: async () => { this.mode = 'search'; this.query = ''; this.hits = []; this.message = ''; this.cursor = 0; this.scroll = 0; } });
    reg({ id: 'file.root.next', title: '切换根目录', keys: ['R'], group: '文件', views: V, run: async (a) => this.cycleRoot(a) });
    reg({ id: 'file.refresh', title: '刷新目录', keys: ['g'], group: '文件', views: V, hidden: true, run: async () => { this.reload(); } });
  }

  selected() {
    if (this.mode === 'search') return this.hits[clamp(this.cursor, 0, Math.max(0, this.hits.length - 1))] || null;
    return this.entries[clamp(this.cursor, 0, Math.max(0, this.entries.length - 1))] || null;
  }

  _refresh() {
    this.message = '';
    if (!this.rootId) { this.entries = []; this.cursor = 0; this.scroll = 0; return; }
    try {
      const res = listDirectory(this.store, this.rootId, this.cwd);
      this.entries = res.entries;
      this.message = '';
    } catch (err) {
      this.entries = [];
      this.message = `无法读取目录：${err && err.message ? err.message : err}`;
      if (this.cwd) { this.cwd = ''; try { this.entries = listDirectory(this.store, this.rootId, '').entries; this.message += '（已回到根目录）'; } catch { /* 保持空 */ } }
    }
    this.cursor = clamp(this.cursor, 0, Math.max(0, this.entries.length - 1));
    this.scroll = 0;
  }

  _enterDir(rel) {
    this.cwd = rel || '';
    this.mode = 'browse';
    this.cursor = 0; this.scroll = 0;
    this._refresh();
  }

  goUp() {
    if (!this.cwd) return;
    const parent = relDirname(this.cwd);
    const leaving = baseName(this.cwd);
    this._enterDir(parent);
    const idx = this.entries.findIndex((e) => e.kind === 'dir' && e.name === leaving);
    if (idx >= 0) this.cursor = idx;
  }

  cycleRoot(app) {
    const roots = ROOT_BASE(this.store);
    if (roots.length <= 1) { app.notify(roots.length === 0 ? '尚未添加根目录：按 a 添加' : '只有一个根目录', 'info'); return; }
    const i = roots.findIndex((r) => r.id === this.rootId);
    const next = roots[(i + 1) % roots.length];
    this.rootId = next.id; this.cwd = ''; this.mode = 'browse'; this.cursor = 0; this.scroll = 0;
    this._refresh();
    app.notify(`当前根目录：${next.name}（${next.path}）`, 'info');
  }

  async handleKey(key, app) {
    if (this.mode === 'preview') {
      if (key === 'Escape' || key === 'q' || key === 'Backspace') { this.mode = 'browse'; this.preview = null; return true; }
      const page = Math.max(3, (app.rows || 30) - 12);
      if (key === 'Down' || key === 'j') this.previewScroll += 1;
      else if (key === 'Up' || key === 'k') this.previewScroll = Math.max(0, this.previewScroll - 1);
      else if (key === 'PageDown' || key === ' ') this.previewScroll += page;
      else if (key === 'PageUp') this.previewScroll = Math.max(0, this.previewScroll - page);
      else if (key === 'Home' || key === 'g') this.previewScroll = 0;
      else if (key === 'End' || key === 'G') this.previewScroll = Math.max(0, this.previewLines.length - 1);
      const maxScroll = Math.max(0, this.previewLines.length - 1);
      this.previewScroll = clamp(this.previewScroll, 0, maxScroll);
      return true;
    }
    if (this.mode === 'search') {
      if (key === 'Escape') { this.mode = 'browse'; this.query = ''; this.hits = []; return true; }
      if (key === 'Enter') { const hit = this.selected(); if (hit) this._openHit(app, hit); return true; }
      if (key === 'Backspace') { this.query = Array.from(this.query).slice(0, -1).join(''); this._refreshSearch(); return true; }
      if (key === 'Space' || key === ' ') { this.query += ' '; this._refreshSearch(); return true; }
      if (typeof key === 'string' && key.length === 1 && !/^[\x00-\x1f]$/.test(key)) { this.query += key; this._refreshSearch(); return true; }
      if (key === 'Down') { this.cursor = clamp(this.cursor + 1, 0, Math.max(0, this.hits.length - 1)); return true; }
      if (key === 'Up') { this.cursor = Math.max(0, this.cursor - 1); return true; }
      return true;
    }
    const n = this.entries.length;
    switch (key) {
      case 'Down': case 'j': this.cursor = clamp(this.cursor + 1, 0, Math.max(0, n - 1)); return true;
      case 'Up': case 'k': this.cursor = Math.max(0, this.cursor - 1); return true;
      case 'PageDown': this.cursor = clamp(this.cursor + 8, 0, Math.max(0, n - 1)); return true;
      case 'PageUp': this.cursor = Math.max(0, this.cursor - 8); return true;
      case 'Home': case 'g': this.cursor = 0; return true;
      case 'End': case 'G': this.cursor = Math.max(0, n - 1); return true;
      // 左右方向键保留给全局视图切换；目录导航由 Backspace（上一级）/ Enter（进入）完成。
      case 'Left': case 'Right': return false;
      default: return false;
    }
  }

  _refreshSearch() {
    this.cursor = 0; this.scroll = 0;
    try { this.hits = this.query.trim() ? searchFiles(this.store, this.query, { limit: 200 }) : []; } catch { this.hits = []; }
  }

  _openHit(app, hit) {
    this.rootId = hit.rootId;
    if (hit.kind === 'dir') { this._enterDir(hit.rel); return; }
    this.cwd = relDirname(hit.rel);
    this.mode = 'browse';
    this._refresh();
    const idx = this.entries.findIndex((e) => e.rel === hit.rel);
    if (idx >= 0) this.cursor = idx;
    const e = this.entries[idx];
    if (e) this.openPreview(app, e);
  }

  openSelected(app) {
    const it = this.selected();
    if (!it) return;
    if (it.kind === 'dir') { this._enterDir(it.rel); return; }
    if (it.kind === 'symlink') { app.notify('符号链接不跟随，无法打开；这是为了路径安全', 'warn'); return; }
    if (it.kind !== 'file') { app.notify('该条目无法预览', 'info'); return; }
    this.openPreview(app, it);
  }

  /** 供全局搜索跳转：切换到指定根目录下条目所在目录；文件则直接打开预览。 */
  openPath(app, rootId, rel, kind = 'file') {
    const target = rel || '';
    this.rootId = rootId;
    if (kind === 'dir') { this._enterDir(target); return; }
    this.cwd = relDirname(target);
    this.mode = 'browse';
    this.cursor = 0; this.scroll = 0;
    this._refresh();
    const idx = this.entries.findIndex((e) => e.rel === target);
    if (idx >= 0) this.cursor = idx;
    const e = this.entries[idx];
    if (e) this.openPreview(app, e);
  }

  openPreview(app, entry) {
    if (entry.kind !== 'file') { app.notify('只能预览普通文件', 'info'); return; }
    try {
      const res = previewFile(this.store, this.rootId, entry.rel);
      this.preview = res;
      this.previewScroll = 0;
      if (res.kind === 'text') {
        const raw = String(res.content || '').replace(/\r\n?/g, '\n').split('\n');
        const width = Math.max(20, (app.cols || 80) - 6);
        const out = [];
        for (const line of raw) {
          out.push(...(line === '' ? [''] : wrapPlain(line, width)));
        }
        this.previewLines = out;
      } else {
        this.previewLines = [`（${res.kind}）${res.name}`, '', res.message || '该类型不支持文本预览。'];
      }
      this.mode = 'preview';
    } catch (err) {
      app.notify(`预览失败：${err && err.message ? err.message : err}`, 'error');
    }
  }

  openAddRoot(app) {
    app.openModal(new FormModal({
      title: '添加工作区根目录', width: 68,
      fields: [
        { name: 'path', label: '目录绝对路径', type: 'text', required: true, placeholder: '例如 D:\\projects 或 /home/me/notes' },
        { name: 'name', label: '显示名称（可选）', type: 'text', placeholder: '留空则使用目录名' },
      ],
      help: '为了安全：不接受磁盘根目录、用户主目录、符号链接目录；每个根目录由你显式添加，应用不会自动扫描其他位置。',
      onSave: async (v) => {
        const root = addRoot(this.store, v.path.trim(), { name: v.name.trim() || undefined });
        this.rootId = root.id; this.cwd = ''; this.cursor = 0; this.scroll = 0; this.mode = 'browse';
        this._refresh();
        app.notify(`已添加根目录：${root.name}（${root.path}）`, 'ok');
      },
    }));
  }

  openCreate(app, kind) {
    if (!this.rootId) { app.notify('请先添加根目录（按 a）', 'info'); return; }
    const isDir = kind === 'dir';
    const fields = [{ name: 'name', label: isDir ? '新目录名' : '新文件名', type: 'text', required: true, placeholder: isDir ? '例如 drafts' : '例如 todo.md（无扩展名则创建为 .md 文本）' }];
    if (!isDir) fields.push({ name: 'content', label: '初始内容（可选）', type: 'textarea', value: '', placeholder: '留空创建空文件' });
    app.openModal(new FormModal({
      title: isDir ? '新建目录' : '新建文件', width: 66, fields,
      help: `将创建于当前目录：/${this.cwd || '（根目录）'}`,
      onSave: async (v) => {
        if (kind === 'dir') createDirectory(this.store, this.rootId, this.cwd, v.name.trim());
        else createFile(this.store, this.rootId, this.cwd, v.name.trim(), v.content);
        this._refresh();
        const name = v.name.trim();
        const idx = this.entries.findIndex((e) => e.name === name);
        if (idx >= 0) this.cursor = idx;
        app.notify(isDir ? `已创建目录：${name}` : `已创建文件：${name}`, 'ok');
      },
    }));
  }

  openRename(app) {
    const it = this.selected();
    if (!it) return;
    app.openModal(new FormModal({
      title: `重命名：${it.name}`, width: 60,
      fields: [{ name: 'newName', label: '新名称', type: 'text', required: true, value: it.name }],
      onSave: async (v) => {
        const res = renamePath(this.store, this.rootId, it.rel, v.newName.trim());
        this._refresh();
        const idx = this.entries.findIndex((e) => e.rel === res.rel);
        if (idx >= 0) this.cursor = idx;
        app.notify(`已重命名：${it.name} → ${v.newName.trim()}`, 'ok');
      },
    }));
  }

  openMove(app) {
    const it = this.selected();
    if (!it) return;
    app.openModal(new FormModal({
      title: `移动：${it.name}`, width: 64,
      fields: [{ name: 'dest', label: '目标目录（相对根目录的路径）', type: 'text', value: '', placeholder: '留空=根目录；例如 archive/2026' }],
      help: '目标目录必须已存在。不能把目录移动到自身内部。',
      onSave: async (v) => {
        const res = movePath(this.store, this.rootId, it.rel, v.dest.trim());
        this._refresh();
        const idx = this.entries.findIndex((e) => e.rel === res.rel);
        if (idx >= 0) this.cursor = idx;
        app.notify(`已移动：${it.name} → /${v.dest.trim() || '（根目录）'}`, 'ok');
      },
    }));
  }

  confirmDelete(app) {
    const it = this.selected();
    if (!it) return;
    const isDir = it.kind === 'dir';
    app.openModal(new ConfirmModal({
      title: '删除并移入回收站', danger: true, confirmLabel: '移入回收站', cancelLabel: '取消',
      message: `将${isDir ? '目录' : '文件'}“${it.name}”移到 life-os 的回收站？\n它不会立即永久删除，可在回收站（9）中恢复。`,
      onConfirm: async () => {
        const res = deletePath(this.store, this.rootId, it.rel);
        this._refresh();
        this.cursor = clamp(this.cursor, 0, Math.max(0, this.entries.length - 1));
        app.notify(`已移入回收站：${it.name}${isDir ? `（含 ${res.entryCount} 个条目）` : ''}`, 'info');
      },
    }));
  }

  wantsRawInput() { return this.mode === 'search'; }

  hints() {
    if (this.mode === 'search') return [['输入', '按文件名搜索'], ['Enter', '打开结果'], ['Esc', '结束搜索']];
    if (this.mode === 'preview') return [['↑↓', '滚动'], ['PgUp/PgDn', '翻页'], ['Esc', '返回']];
    if (!this.rootId) return [['a', '添加根目录'], ['0', '设置'], ['?', '帮助']];
    return [['Enter', '打开/预览'], ['n', '新建文件'], ['N', '新建目录'], ['d', '删除'], ['/', '搜索'], ['a', '添加根'], ['?', '帮助']];
  }

  getHelp() {
    return [
      '根目录由你显式添加（a），可添加多个；R 在根目录之间切换。Backspace 返回上一级。',
      '预览为只读：支持常见文本编码自动识别与 GB18030 回退；超过大小上限的文件会给出提示而不加载。',
      'd 删除只是移入应用回收站（数据目录 files-trash），回收站中可恢复；清空回收站会先确认。',
      '安全：不会跟随符号链接，不提供任意路径输入框用于读取文件，根目录本身不能删除。',
    ];
  }

  render(app, screen, rect) {
    const theme = app.theme;
    const roots = ROOT_BASE(this.store);
    const root = roots.find((r) => r.id === this.rootId) || null;
    const padX = rect.w >= 56 ? 2 : 1;
    const x0 = rect.x + padX;
    const w0 = Math.max(4, rect.w - padX * 2);
    let y = rect.y;
    if (this.mode === 'preview' && this.preview) {
      const p = this.preview;
      const meta = `${p.type ? p.type.label : ''} · ${formatBytes(p.size || 0)}${p.encoding ? ` · ${p.encoding}` : ''}`;
      y = PageHeader(screen, { x: rect.x, y, w: rect.w, h: 1 }, {
        theme, title: `预览：${p.name}`, icon: theme.unicode ? '◇' : '#', meta,
      });
      RichText(screen, x0, y, [
        [`根目录 ${root ? root.name : ''}`, 'online' in {} ? 'muted' : 'info'], [' · 只读预览 · ', 'muted'],
        ['共 ', 'muted'], [String(this.previewLines.length), 'accentWarm'], [' 行', 'muted'],
        [` · /${p.rel}`, 'muted'],
      ], w0, theme);
      y += 1;
      y += 2;
      const visible = Math.max(1, rect.y + rect.h - y);
      this.previewScroll = clamp(this.previewScroll, 0, Math.max(0, this.previewLines.length - 1));
      for (let i = 0; i < visible; i += 1) {
        const line = this.previewLines[this.previewScroll + i];
        if (line === undefined) break;
        Text(screen, x0, y + i, line, w0, theme.style('base'));
      }
      const total = this.previewLines.length;
      const pos = `行 ${Math.min(total, this.previewScroll + 1)}-${Math.min(total, this.previewScroll + visible)} / ${total}`;
      Text(screen, x0, rect.y + rect.h - 1, pos, w0, theme.style('muted'));
      return;
    }
    const title = root ? `根目录：${root.name}` : '文件：尚未添加任何根目录';
    const meta = root ? `${root.path}` : '';
    y = PageHeader(screen, { x: rect.x, y, w: rect.w, h: 1 }, {
      theme, title, icon: theme.unicode ? '▤' : '#', meta,
    });
    if (this.mode === 'search') {
      Text(screen, x0, y, `搜索文件名：${this.query}▏`, w0, theme.style('inputFocus'));
      y += 1;
      RichText(screen, x0, y, this.query.trim()
        ? [['匹配 ', 'muted'], [String(this.hits.length), 'accentWarm'], [' 项（仍只匹配已配置根目录内）', 'muted']]
        : [['输入关键字后开始搜索（空格分词，AND）', 'muted']], w0, theme);
      y += 2;
      const listRect = { x: x0, y, w: w0, h: Math.max(1, rect.y + rect.h - y - 1) };
      drawListWindow(screen, listRect, {
        items: this.hits, cursor: this.cursor, scroll: this.scroll, theme, emptyText: this.query.trim() ? '没有匹配的文件名' : '输入关键字开始搜索',
        renderRow: (h) => `${h.kind === 'dir' ? '[目录]' : '[文件]'} ${h.name}    ${h.rootName}/${h.rel}`,
      });
      this.scroll = ensureVisible(this.cursor, this.scroll, listRect.h, this.hits.length);
      ScrollInfo(screen, listRect, { theme, current: this.cursor, total: this.hits.length });
      return;
    }
    const rootCount = roots.length;
    const pathLine = root ? `路径：/${this.cwd || ''}    共 ${this.entries.length} 项    根目录 ${roots.indexOf(root) + 1}/${rootCount}` : '';
    RichText(screen, x0, y, [[pathLine, 'textMuted']], w0, theme);
    y += 1;
    if (this.message) { Text(screen, x0, y, this.message, w0, theme.style('warning')); }
    y += 1;
    const listRect = { x: x0, y: Math.max(y, rect.y + 4), w: w0, h: Math.max(1, rect.y + rect.h - Math.max(y, rect.y + 4) - 1) };
    if (!this.rootId) {
      EmptyState(screen, { x: listRect.x, y: listRect.y, w: listRect.w, h: listRect.h }, {
        theme, icon: theme.unicode ? '▤' : '?', title: '还没有配置任何工作区根目录。',
        text: '根目录只在你显式添加后才会被读取，应用不会自动扫描磁盘。可以在「设置」中管理根目录。',
      });
      return;
    }
    const items = this.entries;
    const renderRow = (e) => {
      const icon = e.kind === 'dir' ? '[目录]' : e.kind === 'symlink' ? '[链接]' : e.kind === 'file' ? '[文件]' : '[其他]';
      const meta = e.kind === 'file' ? `${String(e.size).padStart(8)}  ${formatBytes(e.size)}  ${e.type ? e.type.label : ''}${e.type && e.type.previewable ? '' : '（不预览）'}` : e.kind === 'symlink' ? '符号链接（不跟随）' : e.kind === 'unreadable' ? '无法读取' : '';
      return `${icon} ${e.name}${' '.repeat(Math.max(1, Math.min(28 - String(e.name).length, 4)))}  ${meta}`;
    };
    drawListWindow(screen, listRect, { items, cursor: this.cursor, scroll: this.scroll, theme, renderRow, emptyText: '（空目录）' });
    this.scroll = ensureVisible(this.cursor, this.scroll, listRect.h, items.length);
    ScrollInfo(screen, listRect, { theme, current: this.cursor, total: items.length });
  }
}

function wrapPlain(line, width) {
  // 简单按显示宽度折行（不拆宽字符），保留原文语义。
  const out = [];
  let cur = '';
  let w = 0;
  for (const ch of String(line)) {
    const cw = ch.charCodeAt(0) > 0x2e7f ? 2 : 1;
    if (w + cw > width && cur) { out.push(cur); cur = ''; w = 0; }
    cur += ch; w += cw;
  }
  if (cur || out.length === 0) out.push(cur);
  return out;
}

export function registerFiles(ctx) {
  const view = new FilesView({ store: ctx.store, bus: ctx.bus, ctx });
  ctx.registerView(view);
  return view;
}
