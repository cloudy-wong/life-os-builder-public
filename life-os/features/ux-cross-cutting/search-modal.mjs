// 全局搜索模态：跨任务、习惯、笔记、项目（含里程碑）、文件名/文本内容搜索；多关键词 AND 匹配，实时结果（防抖由按键节奏自然形成）。
// 确认结果后切换到对应视图；文件结果会直接定位到所在目录并预览（若视图支持 openPath）。
import { modalFrame } from '../../core/tui/modals.mjs';
import { drawListWindow, ensureVisible, clamp } from '../../core/tui/widgets.mjs';
import { truncateToWidth } from '../../core/tui/screen.mjs';
import { Text, RichText, FilterBar, Divider, EmptyState } from '../../core/tui/components.mjs';
import { searchAll } from '../../services/search.mjs';

export const SEARCH_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'task', label: '任务' },
  { id: 'habit', label: '习惯' },
  { id: 'note', label: '笔记' },
  { id: 'project', label: '项目' },
  { id: 'file', label: '文件' },
];
const LIMIT = 30;

export class GlobalSearchModal {
  constructor({ store, app, initialQuery = '', onNavigate = null }) {
    this.kind = 'search';
    this.store = store;
    this.appRef = app;
    this.query = String(initialQuery || '');
    this.filter = 0;
    this.cursor = 0;
    this.scroll = 0;
    this.results = null;
    this.error = '';
    this.onNavigate = onNavigate;
    this._recompute();
  }

  _recompute() {
    this.error = '';
    const f = SEARCH_FILTERS[this.filter];
    try {
      this.results = searchAll(this.store, this.query, { limit: LIMIT, types: f.id === 'all' ? undefined : [f.id] });
    } catch (err) {
      this.results = null;
      this.error = `搜索失败：${err && err.message ? err.message : err}`;
    }
    const n = this.results ? this.results.items.length : 0;
    this.cursor = clamp(this.cursor, 0, Math.max(0, n - 1));
    this.scroll = 0;
  }

  _selected() {
    if (!this.results || this.results.items.length === 0) return null;
    return this.results.items[clamp(this.cursor, 0, this.results.items.length - 1)] || null;
  }

  async _open(app) {
    const item = this._selected();
    if (!item) return;
    const viewId = item.view || (item.type === 'file' ? 'files' : item.type === 'task' ? 'tasks' : item.type === 'habit' ? 'habits' : item.type === 'note' ? 'notes' : item.type === 'project' ? 'projects' : null);
    app.closeModal(this);
    if (!viewId || !app.views.has(viewId)) { app.notify(`无法定位到“${item.title}”所在的视图`, 'warn'); return; }
    try {
      await app.activateView(viewId);
      const view = app.views.get(viewId);
      if (item.type === 'file' && view && typeof view.openPath === 'function') {
        view.openPath(app, item.rootId, item.rel, item.fileKind || 'file');
      } else if (view && typeof view.openSearchHit === 'function') {
        await view.openSearchHit(app, item);
      }
      if (this.onNavigate) this.onNavigate(item);
      const where = (view && view.title) || viewId;
      app.notify(`已打开“${where}”：${item.title}${item.snippet ? ` — ${String(item.snippet).slice(0, 60)}` : ''}`, 'info');
    } catch (err) { app.showError(err); }
  }

  render(app, screen) {
    const theme = app.theme;
    const w = Math.max(20, Math.min(Math.max(20, screen.cols - 6), 88));
    const h = Math.max(6, Math.min(Math.max(6, screen.rows - 4), 22));
    const rect = modalFrame(app, screen, { title: '全局搜索', width: w, height: h });
    let y = rect.y;
    const innerW = rect.w - 2;
    // 输入行
    const text = truncateToWidth(this.query === '' ? '输入关键词（多个词用空格分隔，需全部匹配）…' : this.query, innerW - 12);
    screen.fill(rect.x + 1, y, innerW, 1, ' ', theme.style('inputFocus'));
    Text(screen, rect.x + 2, y, theme.unicode ? '⌕ 搜索：' : '搜索：', Math.min(9, innerW), theme.style('accentAlt'));
    Text(screen, rect.x + 10, y, text + (this.query ? '▏' : ''), Math.max(1, innerW - 9), this.query ? theme.style('inputFocus') : theme.style('muted'));
    y += 1;
    // 类型筛选行
    const used = FilterBar(screen, rect.x + 2, y, innerW, {
      theme, label: '范围:', items: SEARCH_FILTERS.map((f) => f.label), activeIndex: this.filter,
    });
    if (used + 10 < innerW) Text(screen, rect.x + 2 + used, y, '（Tab 切换）', innerW - used, theme.style('muted'));
    y += 1;
    Divider(screen, rect.x + 1, y, rect.w - 2, theme, { style: 'borderMuted' });
    y += 1;
    const listH = Math.max(1, rect.y + rect.h - y - 2);
    const listRect = { x: rect.x + 1, y, w: rect.w - 2, h: listH };
    if (this.error) {
      RichText(screen, rect.x + 2, y, [[`${theme.unicode ? '✕' : '!'} `, 'danger'], [this.error, 'danger']], innerW, theme);
    } else if (!this.query.trim()) {
      RichText(screen, rect.x + 2, y, [[theme.unicode ? '⌕ ' : '? ', 'accentAlt'], ['输入关键词开始搜索…', 'textMuted']], innerW, theme);
      RichText(screen, rect.x + 2, y + 1, [['可搜索：', 'muted'], ['任务标题/备注/标签/子任务', 'info'], [' · ', 'muted'], ['习惯', 'success'], [' · ', 'muted'], ['笔记', 'accentWarm'], [' · ', 'muted'], ['项目与里程碑', 'accentAlt'], [' · 已添加根目录下的文件名与文本内容', 'muted']], innerW, theme);
      RichText(screen, rect.x + 2, y + 2, [['示例：输入“周报”查找相关任务与笔记；按 ', 'muted'], ['Tab', 'accentWarm'], [' 可只搜索某一类。', 'muted']], innerW, theme);
    } else if (!this.results || this.results.items.length === 0) {
      EmptyState(screen, { x: rect.x + 2, y, w: innerW, h: listH }, {
        theme, icon: theme.unicode ? '∅' : '-', title: `没有找到与“${this.query}”匹配的结果`, text: `当前范围：${SEARCH_FILTERS[this.filter].label} · 按 Tab 扩大范围`,
      });
    } else {
      drawListWindow(screen, listRect, {
        items: this.results.items, cursor: this.cursor, scroll: this.scroll, theme,
        renderRow: (it) => {
          const tag = `[${it.typeLabel || it.type}]`;
          const sub = [it.subtitle, it.snippet].filter(Boolean).join(' · ');
          return truncateToWidth(`${tag} ${it.title}${sub ? `  — ${sub}` : ''}`, listRect.w - 2);
        },
        emptyText: '',
      });
      this.scroll = ensureVisible(this.cursor, this.scroll, listH, this.results.items.length);
      if (this.results.items.length > listH) {
        Text(screen, rect.x + 2, rect.y + rect.h - 1, `第 ${this.cursor + 1}/${this.results.items.length} 条`, innerW, theme.style('muted'));
      }
    }
    const footerY = rect.y + rect.h - 1;
    let footer;
    if (this.results && this.query.trim()) {
      footer = `共 ${this.results.total} 条结果${this.results.truncated ? `（仅显示前 ${this.results.items.length} 条）` : ''} · 第 ${this.results.items.length ? this.cursor + 1 : 0}/${this.results.items.length} 条 · Enter 打开 · ↑↓ 选择 · Tab 范围 · Esc 关闭`;
    } else {
      footer = 'Enter 打开 · ↑↓ 选择 · Tab 切换范围 · Backspace 删除字符 · Esc 关闭';
    }
    Text(screen, rect.x + 2, footerY, footer, innerW, theme.style('muted'));
  }

  async handleKey(app, key) {
    if (key === 'Escape') { app.closeModal(this); return; }
    if (key === 'Down' || key === 'ArrowDown') { this.cursor = clamp(this.cursor + 1, 0, Math.max(0, (this.results?.items.length || 0) - 1)); return; }
    if (key === 'Up' || key === 'ArrowUp') { this.cursor = clamp(this.cursor - 1, 0, Math.max(0, (this.results?.items.length || 0) - 1)); return; }
    if (key === 'PageDown') { this.cursor = clamp(this.cursor + 8, 0, Math.max(0, (this.results?.items.length || 0) - 1)); return; }
    if (key === 'PageUp') { this.cursor = clamp(this.cursor - 8, 0, Math.max(0, (this.results?.items.length || 0) - 1)); return; }
    if (key === 'Tab') { this.filter = (this.filter + 1) % SEARCH_FILTERS.length; this.cursor = 0; this._recompute(); return; }
    if (key === 'Enter') { await this._open(app); return; }
    if (key === 'Backspace') { if (this.query.length > 0) { this.query = this.query.slice(0, -1); this.cursor = 0; this._recompute(); } return; }
    if (key === 'Ctrl-u') { this.query = ''; this.cursor = 0; this._recompute(); return; }
    if (key === 'Space' || key === ' ') { if (this.query.length === 0) return; this.query += ' '; this.cursor = 0; this._recompute(); return; }
    if (typeof key === 'string' && Array.from(key).length === 1 && key >= ' ' && key !== '\x7f') {
      this.query += key; this.cursor = 0; this._recompute();
    }
  }
}
