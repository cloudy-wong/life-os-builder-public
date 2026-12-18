// 模态层：信息/帮助、确认、表单、命令面板。所有模态共享 App 的尺寸与主题，键盘可达（含 Esc 取消）。
import { stringWidth, truncateToWidth, wrapText, sanitizeText } from './screen.mjs';
import { ensureVisible, clamp, drawKeyHints } from './widgets.mjs';
import { ModalShell, Text, RichText, Divider, EmptyState } from './components.mjs';

const SPECIAL_KEYS = new Set([
  'Up', 'Down', 'Left', 'Right', 'PageUp', 'PageDown', 'Home', 'End', 'Delete', 'Backspace', 'Tab', 'Shift-Tab', 'Enter', 'Escape', 'Insert', 'Ctrl-s',
]);

function isPrintableKey(key) {
  if (typeof key !== 'string' || key.length === 0) return false;
  if (SPECIAL_KEYS.has(key)) return false;
  if (/^(Ctrl|Alt|Shift|Ctrl-Alt|Ctrl-Shift|Alt-Shift|Ctrl-Alt-Shift)-/.test(key)) return false;
  if (/^F\d{1,2}$/.test(key)) return false;
  // 单个可打印码点（可能带组合符）
  return !/^[\u0000-\u001f\u007f]$/.test(key);
}

function popCodePoint(str) {
  if (!str) return '';
  const arr = Array.from(str);
  arr.pop();
  return arr.join('');
}

/** 画居中模态框，返回内容区矩形。 */
export function modalFrame(app, screen, { title, width, height }) {
  // 真实屏幕是模态框的硬边界：宽度/高度先限制到屏幕内，再由 ModalShell 居中。
  const cols = Math.max(20, screen.cols);
  const rows = Math.max(6, screen.rows);
  const maxW = Math.max(4, cols - 2);
  const maxH = Math.max(4, rows - 1);
  const wantW = Math.max(4, Math.floor(width ?? Math.min(cols - 4, 64)));
  const wantH = Math.max(4, Math.floor(height ?? 8));
  const w = clamp(wantW, Math.min(20, maxW), maxW);
  const h = clamp(wantH, Math.min(4, maxH), maxH);
  // ModalShell 已按主题填充不透明表面、边框与标题，无需再擦除或重画。
  const inner = ModalShell(screen, { x: 0, y: 0, w: cols, h: rows }, {
    theme: app.theme, title, width: w, height: h, danger: false,
  });
  // ModalShell 返回边框内矩形；调用方约定内容区左右再缩进 1 列。
  const frameX = inner.x - 1;
  const frameY = inner.y - 1;
  const frameW = inner.w + 2;
  const frameH = inner.h + 2;
  return {
    x: frameX + 2, y: frameY + 1, w: Math.max(0, frameW - 4), h: Math.max(0, frameH - 2),
    frameX, frameY, frameW, frameH,
  };
}

export class InfoModal {
  constructor({ title = '信息', text = '', lines = null, footer = 'Esc / Enter 关闭', onClose = null } = {}) {
    this.kind = 'info';
    this.title = title;
    this.rawLines = lines ? lines.map((l) => sanitizeText(l)) : null;
    this.text = text;
    this.footer = footer;
    this.scroll = 0;
    this.onClose = onClose;
  }

  _wrapped(width) {
    if (this.rawLines) {
      // 已提供的行仍按宽度折行，避免溢出。
      const out = [];
      for (const l of this.rawLines) for (const part of wrapText(l, width)) out.push(part);
      return out;
    }
    return wrapText(this.text, width);
  }

  render(app, screen) {
    const theme = app.theme;
    const w = Math.max(20, Math.min(screen.cols - 4, 72));
    const lines = this._wrapped(Math.max(8, w - 4 - 4));
    const boxH = Math.max(6, Math.min(screen.rows - 2, 18));
    const rect = modalFrame(app, screen, { title: this.title, width: w, height: boxH });
    const visible = Math.max(0, rect.h - 2);
    this.scroll = clamp(this.scroll, 0, Math.max(0, lines.length - visible));
    for (let i = 0; i < visible; i += 1) {
      const line = lines[this.scroll + i];
      if (line === undefined) break;
      const isHead = /^[一二三四五六七八九十]+、|^[0-9]+[.)、]|^【.+】$|^\*\*.+\*\*$/.test(line);
      Text(screen, rect.x, rect.y + i, line, rect.w, theme.style(isHead ? 'sectionTitle' : 'base'));
    }
    Divider(screen, rect.x, rect.y + rect.h - 2, rect.w, theme, { style: 'borderMuted' });
    const pos = lines.length > visible ? ` ${this.scroll + 1}-${Math.min(lines.length, this.scroll + visible)}/${lines.length}` : '';
    RichText(screen, rect.x, rect.y + rect.h - 1, [[`${theme.unicode ? '↕' : '^v'} `, 'accentAlt'], [this.footer, 'muted'], [pos ? `  ↓ 滚动${pos}` : '', 'info']], rect.w, theme);
  }

  async handleKey(app, key) {
    const visible = Math.max(4, Math.min(screenRows(app) - 2, 18) - 3);
    if (key === 'Up' || key === 'k') this.scroll = Math.max(0, this.scroll - 1);
    else if (key === 'Down' || key === 'j') this.scroll += 1;
    else if (key === 'PageUp') this.scroll = Math.max(0, this.scroll - visible);
    else if (key === 'PageDown') this.scroll += visible;
    else if (key === 'Home') this.scroll = 0;
    else if (key === 'End') this.scroll = 100000;
    else if (key === 'Escape' || key === 'Enter' || key === 'q' || key === ' ') {
      app.closeModal(this);
      if (this.onClose) this.onClose();
    }
  }
}

function screenRows(app) {
  return app.lastRows || 24;
}

export class ConfirmModal {
  constructor({ title = '确认', message = '', confirmLabel = '确认', cancelLabel = '取消', danger = false, onConfirm, onCancel }) {
    this.kind = 'confirm';
    this.title = title;
    this.message = message;
    this.confirmLabel = confirmLabel;
    this.cancelLabel = cancelLabel;
    this.danger = danger;
    this.onConfirm = onConfirm;
    this.onCancel = onCancel;
    this.focus = danger ? 1 : 0;
    this.error = null;
    this.busy = false;
  }

  render(app, screen) {
    const theme = app.theme;
    const w = Math.max(20, Math.min(screen.cols - 4, 60));
    const msgLines = wrapText(this.message, Math.max(8, w - 8));
    const h = msgLines.length + 6 + (this.error ? 1 : 0);
    const rect = modalFrame(app, screen, { title: this.title, width: w, height: h });
    let y = rect.y;
    RichText(screen, rect.x, y, [[theme.unicode ? '⚠ ' : '! ', this.danger ? 'danger' : 'warning'], [this.danger ? '此操作不可撤销' : '请确认操作', this.danger ? 'danger' : 'warning']], rect.w, theme);
    y += 1;
    for (const line of msgLines) {
      Text(screen, rect.x, y, line, rect.w, theme.style('base'));
      y += 1;
    }
    y += 1;
    const buttons = [this.confirmLabel, this.cancelLabel];
    let bx = rect.x;
    for (let i = 0; i < buttons.length; i += 1) {
      const focused = i === this.focus;
      const label = `[ ${buttons[i]} ]`;
      const style = focused ? theme.style(i === 0 && this.danger ? 'badgeDanger' : 'button') : theme.style('muted');
      Text(screen, bx, y, focused ? `${theme.symbols.selected} ${label}` : `  ${label}`, stringWidth(label) + 2, style);
      bx += stringWidth(label) + 5;
    }
    if (this.error) {
      y += 2;
      RichText(screen, rect.x, y, [[theme.unicode ? '✗ ' : '! ', 'danger'], [`错误：${this.error}`, 'danger']], rect.w, theme);
    }
    Divider(screen, rect.x, rect.y + rect.h - 2, rect.w, theme, { style: 'borderMuted' });
    Text(screen, rect.x, rect.y + rect.h - 1, '←/→ 选择  Enter 执行  y 确认  n/Esc 取消', rect.w, theme.style('muted'));
  }

  async handleKey(app, key) {
    if (this.busy) return;
    if (key === 'Escape' || key === 'n') {
      app.closeModal(this);
      if (this.onCancel) this.onCancel();
      return;
    }
    if (key === 'y') {
      await this._activate(app, 0);
      return;
    }
    if (key === 'Left' || key === 'Right' || key === 'Tab' || key === 'Shift-Tab') {
      this.focus = 1 - this.focus;
      return;
    }
    if (key === 'Enter') await this._activate(app, this.focus);
  }

  async _activate(app, index) {
    if (index === 1) {
      app.closeModal(this);
      if (this.onCancel) this.onCancel();
      return;
    }
    this.busy = true;
    try {
      if (this.onConfirm) await this.onConfirm();
      app.closeModal(this);
    } catch (err) {
      this.error = err && err.message ? err.message : String(err);
      app.notify(this.error, 'error');
    } finally {
      this.busy = false;
    }
  }
}

export class FormModal {
  /**
   * fields: [{name,label,type:'text'|'number'|'textarea'|'select'|'checkbox',value,options?,required?,placeholder?,help?}]
   * onSave(values) 可异步；抛错时模态保持打开并显示错误。成功后默认关闭模态（可返回 false 保持打开）。
   */
  constructor({ title = '编辑', fields = [], onSave, onCancel, width, submitLabel = '保存', help = '', initialFocus = 0 }) {
    this.kind = 'form';
    this.title = title;
    this.width = width;
    this.submitLabel = submitLabel;
    this.help = help;
    this.onSave = onSave;
    this.onCancel = onCancel;
    this.fields = fields.map((f) => ({
      name: f.name,
      label: f.label || f.name,
      type: f.type || 'text',
      value: f.type === 'checkbox' ? f.value === true : f.value === undefined || f.value === null ? '' : String(f.value),
      options: (f.options || []).map((o) => (typeof o === 'string' ? { label: o, value: o } : o)),
      required: f.required === true,
      placeholder: f.placeholder || '',
      help: f.help || '',
      hint: f.hint || '',
      name_: f.name,
    }));
    for (const f of this.fields) {
      if (f.type === 'select' && f.options.length && !f.options.some((o) => o.value === f.value)) f.value = f.options[0].value;
      if (f.type === 'checkbox' && typeof f.value !== 'boolean') f.value = false;
      f.cursor = Array.from(String(f.value ?? '')).length;
    }
    // 初始焦点：可传字段序号，或字段 name（找不到时回落到 0）。
    const byName = typeof initialFocus === 'string' ? this.fields.findIndex((f) => f.name === initialFocus) : initialFocus;
    this.focus = clamp(Number.isInteger(byName) && byName >= 0 && byName < this.fields.length ? byName : 0, 0, Math.max(0, this.fields.length - 1));
    this.error = null;
    this.scroll = 0;
    this.busy = false;
  }

  _label(f, focused, theme) {
    const marks = focused ? `${theme.symbols.selected} ` : '  ';
    const required = f.required ? ' *' : '';
    let extra = '';
    if (f.type === 'select') extra = '  (←/→ 切换)';
    else if (f.type === 'checkbox') extra = '  (Space 切换)';
    return `${marks}${f.label}${required}${extra}`;
  }

  _valueLines(f, focused, theme, width) {
    const inner = Math.max(8, width - 4);
    if (f.type === 'checkbox') {
      return [`[${f.value ? 'x' : ' '}] ${f.value ? '已启用' : '未启用'}`];
    }
    if (f.type === 'select') {
      const idx = Math.max(0, f.options.findIndex((o) => o.value === f.value));
      const opt = f.options[idx] || { label: f.value, value: f.value };
      const pos = f.options.length > 1 ? ` (${idx + 1}/${f.options.length})` : '';
      return [truncateToWidth(`${focused ? '‹' : ' '} ${opt.label} ${focused ? '›' : ' '}${pos}`, inner)];
    }
    if (f.type === 'textarea') {
      const chars = Array.from(String(f.value ?? ''));
      const cur = clamp(Number.isInteger(f.cursor) ? f.cursor : chars.length, 0, chars.length);
      const beforeLines = chars.slice(0, cur).join('').split('\n');
      const afterLines = chars.slice(cur).join('').split('\n');
      const marked = [
        ...beforeLines.slice(0, -1),
        beforeLines[beforeLines.length - 1] + (focused ? '▏' : '') + afterLines[0],
        ...afterLines.slice(1),
      ];
      const wrapped = [];
      const caretLines = [];
      for (let li = 0; li < marked.length; li += 1) {
        const line = marked[li];
        const parts = wrapText(line, inner);
        for (const p of parts) {
          if (li === beforeLines.length - 1) caretLines.push(wrapped.length);
          wrapped.push(p);
        }
      }
      if (focused && caretLines.length === 0) caretLines.push(Math.max(0, wrapped.length - 1));
      if (marked.length === 1 && marked[0] === '' && wrapped.length === 0) wrapped.push(' ');
      const maxShow = 6;
      let start = Math.max(0, wrapped.length - maxShow);
      if (focused && caretLines.length) {
        // 光标行尽量保持在可见窗口内；在末尾输入时贴近底部。
        const caret = caretLines[caretLines.length - 1];
        if (caret < start) start = caret;
        if (caret >= start + maxShow) start = caret - maxShow + 1;
      }
      return wrapped.slice(start, start + maxShow).map((line) => (line === '' ? ' ' : line));
    }
    // text / number
    const val = String(f.value);
    if (!focused) {
      const shown = truncateToWidth(val === '' ? (f.placeholder ? f.placeholder : '') : val, inner);
      return [shown === '' ? ' ' : shown];
    }
    const chars = Array.from(val);
    const cur = clamp(Number.isInteger(f.cursor) ? f.cursor : chars.length, 0, chars.length);
    // 横向滚动：▏始终可见；优先保留光标左侧文本，右侧只填剩余宽度。
    const room = Math.max(1, inner - 1);
    let left = '';
    const rightChars = chars.slice(cur, cur + room);
    let rightWidth = 0;
    for (const ch of rightChars) rightWidth += stringWidth(ch);
    if (rightWidth < room) {
      // 右侧较短时，左侧最多占用其余空间；否则左侧也压缩到 0，优先显示光标后内容。
      const availLeft = room - rightWidth;
      for (let i = cur - 1; i >= 0; i -= 1) {
        const next = chars[i] + left;
        if (stringWidth(next) > availLeft) break;
        left = next;
      }
    } else {
      rightWidth = 0;
    }
    let right = '';
    let used = stringWidth(left) + 1;
    for (let i = cur; i < chars.length; i += 1) {
      const ch = chars[i];
      const w = stringWidth(ch);
      if (used + w > inner) break;
      right += ch;
      used += w;
    }
    return [`${left}▏${right}`];
  }

  _buildLines(theme, width) {
    const lines = [];
    for (let i = 0; i < this.fields.length; i += 1) {
      const f = this.fields[i];
      const focused = i === this.focus;
      lines.push({ text: this._label(f, focused, theme), style: focused ? 'inputLabel' : 'base', field: i });
      for (const v of this._valueLines(f, focused, theme, width)) {
        lines.push({ text: `  ${v}`, style: focused ? 'inputFocus' : 'input', field: i });
      }
      if (f.hint) lines.push({ text: `  ${f.hint}`, style: 'muted', field: i, noWrap: false });
      if (f.help) lines.push({ text: `  ${f.help}`, style: 'muted', field: i });
    }
    if (this.help) lines.push({ text: this.help, style: 'muted', field: -1 });
    if (this.error) lines.push({ text: `✗ ${this.error}`, style: 'danger', field: -1 });
    return lines;
  }

  render(app, screen) {
    const theme = app.theme;
    const w = Math.max(20, Math.min(screen.cols - 4, this.width || 64));
    const contentW = Math.max(8, w - 4);
    const lines = this._buildLines(theme, contentW);
    // 若内容超长，按聚焦字段定位滚动窗口。
    const boxH = Math.max(6, Math.min(screen.rows - 2, lines.length + 4));
    const rect = modalFrame(app, screen, { title: this.title, width: w, height: boxH });
    const hintRow = rect.y + rect.h - 1;
    const visible = Math.max(0, rect.h - 2); // 预留底部提示行
    // 保证聚焦字段可见
    const focusLines = lines.map((l, i) => (l.field === this.focus ? i : -1)).filter((i) => i >= 0);
    const firstF = focusLines[0] ?? 0;
    const lastF = focusLines[focusLines.length - 1] ?? firstF;
    if (firstF < this.scroll) this.scroll = firstF;
    if (lastF >= this.scroll + visible) this.scroll = lastF - visible + 1;
    this.scroll = clamp(this.scroll, 0, Math.max(0, lines.length - visible));
    this._lastVisible = visible;
    for (let i = 0; i < visible; i += 1) {
      const line = lines[this.scroll + i];
      if (!line) break;
      let style = theme.style(line.style || 'base');
      if (line.style === 'inputFocus') style = { ...theme.style('input'), underline: true };
      Text(screen, rect.x, rect.y + i, line.text, rect.w, style);
    }
    screen.fill(rect.x - 2, hintRow, rect.w + 4, 1, ' ', theme.style('base'));
    const hint = 'Tab/↑↓ 字段  Enter 下一项  Ctrl-S 保存  Esc 取消';
    Divider(screen, rect.x, hintRow - 1, rect.w, theme, { style: 'borderMuted' });
    Text(screen, rect.x, hintRow, hint, rect.w, theme.style('muted'));
  }

  async _save(app) {
    // 必填校验
    for (let i = 0; i < this.fields.length; i += 1) {
      const f = this.fields[i];
      if (f.required && f.type !== 'checkbox' && String(f.value).trim() === '') {
        this.error = `请填写：${f.label}`;
        this.focus = i;
        return;
      }
    }
    const values = {};
    for (const f of this.fields) values[f.name] = f.type === 'checkbox' ? Boolean(f.value) : String(f.value);
    this.busy = true;
    try {
      if (this.onSave) {
        const keep = await this.onSave(values);
        if (keep === false) return;
      }
      app.closeModal(this);
    } catch (err) {
      this.error = err && err.message ? err.message : String(err);
      app.notify(this.error, 'error');
    } finally {
      this.busy = false;
    }
  }

  _moveFocus(delta) {
    const n = this.fields.length;
    if (n === 0) return;
    this.focus = (this.focus + delta + n) % n;
    this.error = null;
  }

  _cycleSelect(dir) {
    const f = this.fields[this.focus];
    if (!f || f.type !== 'select' || f.options.length === 0) return false;
    let idx = f.options.findIndex((o) => o.value === f.value);
    if (idx < 0) idx = 0;
    idx = (idx + dir + f.options.length) % f.options.length;
    f.value = f.options[idx].value;
    return true;
  }

  async handleKey(app, key) {
    if (this.busy) return;
    if (key === 'Escape') {
      app.closeModal(this);
      if (this.onCancel) this.onCancel();
      return;
    }
    if (key === 'Ctrl-s') {
      await this._save(app);
      return;
    }
    if (key === 'Tab' || key === 'Down') {
      this._moveFocus(1);
      return;
    }
    if (key === 'Shift-Tab' || key === 'Up') {
      this._moveFocus(-1);
      return;
    }
    const f = this.fields[this.focus];
    if (!f) return;
    if (f.type === 'select') {
      if (key === 'Left' || key === 'Right') {
        this._cycleSelect(key === 'Left' ? -1 : 1);
        return;
      }
      if (key === 'Enter') {
        if (this.focus === this.fields.length - 1) await this._save(app);
        else this._moveFocus(1);
        return;
      }
      return;
    }
    if (f.type === 'checkbox') {
      if (key === ' ' || key === 'x' || key === 'X') {
        f.value = !f.value;
        return;
      }
      if (key === 'Enter') {
        if (this.focus === this.fields.length - 1) await this._save(app);
        else this._moveFocus(1);
      }
      return;
    }
    // 文本类字段（text / number / textarea）
    const chars = Array.from(String(f.value ?? ''));
    f.cursor = clamp(Number.isInteger(f.cursor) ? f.cursor : chars.length, 0, chars.length);
    if (key === 'Left') { if (f.cursor > 0) f.cursor -= 1; return; }
    if (key === 'Right') { if (f.cursor < chars.length) f.cursor += 1; return; }
    if (key === 'Home') { f.cursor = 0; return; }
    if (key === 'End') { f.cursor = chars.length; return; }
    if (key === 'Enter') {
      if (f.type === 'textarea') {
        chars.splice(f.cursor, 0, '\n');
        f.cursor += 1;
        f.value = chars.join('');
        return;
      }
      if (this.focus === this.fields.length - 1) await this._save(app);
      else this._moveFocus(1);
      return;
    }
    if (key === 'Backspace') {
      if (f.cursor > 0) {
        chars.splice(f.cursor - 1, 1);
        f.cursor -= 1;
        f.value = chars.join('');
      }
      return;
    }
    if (key === 'Delete') {
      if (f.cursor < chars.length) {
        chars.splice(f.cursor, 1);
        f.value = chars.join('');
      }
      return;
    }
    if (isPrintableKey(key)) {
      // 单行字段不接受换行/制表符
      const inserted = Array.from(key);
      chars.splice(f.cursor, 0, ...inserted);
      f.cursor += inserted.length;
      f.value = chars.join('');
    }
  }
}

export class ListPickerModal {
  /** items: [{label, value, hint?}], onSelect(value, item) 可异步。输入可过滤。 */
  constructor({ title = '选择', items = [], onSelect, emptyText = '没有可选项', width, height = 14, filterable = true }) {
    this.kind = 'picker';
    this.title = title;
    this.items = items;
    this.onSelect = onSelect;
    this.emptyText = emptyText;
    this.width = width;
    this.height = height;
    this.filterable = filterable;
    this.query = '';
    this.cursor = 0;
    this.scroll = 0;
    this.error = null;
  }

  _filtered() {
    const q = this.query.trim().toLowerCase();
    if (!q) return this.items;
    return this.items.filter((it) => `${it.label} ${it.hint || ''}`.toLowerCase().includes(q));
  }

  render(app, screen) {
    const theme = app.theme;
    const w = Math.max(20, Math.min(screen.cols - 4, this.width || 68));
    const h = Math.max(6, Math.min(screen.rows - 2, this.height));
    const rect = modalFrame(app, screen, { title: this.title, width: w, height: h });
    const list = this._filtered();
    this.cursor = clamp(this.cursor, 0, Math.max(0, list.length - 1));
    let y = rect.y;
    let listH;
    if (this.filterable) {
      screen.fill(rect.x, y, rect.w, 1, ' ', theme.style('surfaceRaised'));
      RichText(screen, rect.x, y, [[theme.unicode ? '⌕ ' : '/ ', 'accentAlt'], [`查找: ${this.query}▏`, 'inputFocus']], rect.w, theme);
      y += 1;
      Divider(screen, rect.x, y, rect.w, theme, { style: 'borderMuted' });
      y += 1;
      listH = Math.max(0, rect.h - 4);
    } else {
      listH = Math.max(0, rect.h - 2);
    }
    if (list.length === 0) {
      EmptyState(screen, { x: rect.x, y, w: rect.w, h: Math.max(1, listH) }, { theme, icon: theme.unicode ? '∅' : '-', text: this.emptyText });
    } else {
      this.scroll = ensureVisible(this.cursor, this.scroll, listH, list.length);
      for (let i = 0; i < listH; i += 1) {
        const idx = this.scroll + i;
        if (idx >= list.length) break;
        const it = list[idx];
        const selected = idx === this.cursor;
        const style = selected ? theme.style('selected') : theme.style('base');
        if (selected) screen.fill(rect.x, y + i, rect.w, 1, ' ', theme.style('selected'));
        const hint = it.hint ? `  ${it.hint}` : '';
        Text(screen, rect.x, y + i, `${selected ? theme.symbols.selected : ' '} ${it.label}${hint}`, rect.w, style);
      }
    }
    const errText = this.error ? `  ✗ ${this.error}` : '';
    Divider(screen, rect.x, rect.y + rect.h - 2, rect.w, theme, { style: 'borderMuted' });
    Text(screen, rect.x, rect.y + rect.h - 1, `↑↓ 选择  Enter 确认  Esc 取消${errText}`, rect.w, this.error ? theme.style('danger') : theme.style('muted'));
  }

  async handleKey(app, key) {
    const list = this._filtered();
    if (key === 'Escape') {
      app.closeModal(this);
      return;
    }
    if (key === 'Up') {
      this.cursor = Math.max(0, this.cursor - 1);
      return;
    }
    if (key === 'Down') {
      this.cursor = clamp(this.cursor + 1, 0, Math.max(0, list.length - 1));
      return;
    }
    if (key === 'PageUp') {
      this.cursor = Math.max(0, this.cursor - 8);
      return;
    }
    if (key === 'PageDown') {
      this.cursor = clamp(this.cursor + 8, 0, Math.max(0, list.length - 1));
      return;
    }
    if (key === 'Enter') {
      const it = list[this.cursor];
      if (!it) return;
      try {
        app.closeModal(this);
        if (this.onSelect) await this.onSelect(it.value, it);
      } catch (err) {
        app.showError(err);
      }
      return;
    }
    if (this.filterable) {
      if (key === 'Backspace') {
        this.query = popCodePoint(this.query);
        this.cursor = 0;
        this.scroll = 0;
      } else if (isPrintableKey(key) && key !== ' ') {
        this.query += key;
        this.cursor = 0;
        this.scroll = 0;
      } else if (key === ' ') {
        this.query += ' ';
        this.cursor = 0;
      }
    }
  }
}

export class CommandPaletteModal extends ListPickerModal {
  constructor({ bus, app }) {
    super({ title: '命令面板 · 全部菜单（含进阶命令）', items: [], filterable: true, height: Math.min(18, app.rows - 2), width: 70, emptyText: '没有匹配的命令' });
    this.kind = 'palette';
    this.bus = bus;
    this.app = app;
  }

  _filtered() {
    return this.bus
      .paletteEntries({ view: this.app.activeViewId, app: this.app, query: this.query, includeHidden: true, includeDisabled: true })
      .map((e) => ({ label: `${e.title}`, value: e.id, hint: [e.keys, e.group, e.hidden ? '进阶' : '', e.disabled ? '当前不可用' : ''].filter(Boolean).join(' · ') }));
  }

  async handleKey(app, key) {
    if (key === 'Enter') {
      const list = this._filtered();
      const it = list[this.cursor];
      if (!it) return;
      app.closeModal(this);
      try {
        await app.runCommand(it.value);
      } catch (err) {
        app.showError(err);
      }
      return;
    }
    await super.handleKey(app, key);
  }
}

function appRows(theme) {
  return theme && theme._rows ? theme._rows : 24;
}
