// Markdown 预览模态：自适应宽度、可滚动、纯文本安全渲染（不输出控制序列/HTML）。
import { modalFrame } from '../../core/tui/modals.mjs';
import { truncateToWidth, stringWidth } from '../../core/tui/screen.mjs';
import { renderMarkdown } from './renderer.mjs';
import { Text } from '../../core/tui/components.mjs';

export class MarkdownViewerModal {
  constructor({ title = 'Markdown 预览', source = '', scroll = 0 } = {}) {
    this.kind = 'markdown';
    this.title = title;
    this.source = String(source ?? '');
    this.scroll = Math.max(0, Number(scroll) || 0);
    this._cacheWidth = -1;
    this._lines = [];
    this._meta = null;
    this._visible = 10;
  }

  _ensure(width) {
    if (this._cacheWidth !== width) {
      const rendered = renderMarkdown(this.source, { width });
      this._lines = rendered.lines;
      this._meta = rendered.meta;
      this._cacheWidth = width;
    }
    return this._lines;
  }

  render(app, screen) {
    const theme = app.theme;
    const w = Math.max(20, Math.min(screen.cols - 2, 100));
    const h = Math.max(6, Math.min(screen.rows - 1, screen.rows - 2));
    const rect = modalFrame(app, screen, { title: this.title, width: w, height: h });
    const lines = this._ensure(rect.w);
    const visible = Math.max(1, rect.h - 1);
    this._visible = visible;
    const maxScroll = Math.max(0, lines.length - visible);
    if (this.scroll > maxScroll) this.scroll = maxScroll;
    if (this.scroll < 0) this.scroll = 0;
    for (let i = 0; i < visible; i++) {
      const line = lines[this.scroll + i];
      if (!line) break;
      const style = theme.style(line.style || 'base') || theme.style('base');
      Text(screen, rect.x, rect.y + i, line.text, rect.w, style);
    }
    const pos = lines.length ? `${this.scroll + 1}-${Math.min(lines.length, this.scroll + visible)}/${lines.length}` : '0/0';
    const footer = `↑↓ PgUp PgDn 滚动 · g/G 首尾 · Esc 返回 · 行 ${pos}`;
    Text(screen, rect.x, rect.y + rect.h - 1, footer, rect.w, theme.style('muted'));
  }

  async handleKey(app, key) {
    if (key === 'Escape' || key === 'q') { app.closeModal(this); return; }
    const page = Math.max(1, this._visible - 1);
    if (key === 'Up' || key === 'k') this.scroll = Math.max(0, this.scroll - 1);
    else if (key === 'Down' || key === 'j') this.scroll += 1;
    else if (key === 'PageUp' || key === 'b') this.scroll = Math.max(0, this.scroll - page);
    else if (key === 'PageDown' || key === ' ' || key === 'f') this.scroll += page;
    else if (key === 'Home' || key === 'g') this.scroll = 0;
    else if (key === 'End' || key === 'G') this.scroll = 1e9;
    app.dirty = true;
  }
}

export { renderMarkdown, stringWidth };
