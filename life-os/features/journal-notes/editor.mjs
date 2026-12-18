// 笔记编辑器模态：边输入边落草稿（同步、抗崩溃），停止输入后自动提交为正式笔记并清理草稿。
// 键盘可达：Tab / ↑↓ 切换字段，←→ 移动光标，Ctrl-S 立即保存，Esc 保存并关闭。
import { modalFrame } from '../../core/tui/modals.mjs';
import { stringWidth, truncateToWidth } from '../../core/tui/screen.mjs';
import { Text, Divider } from '../../core/tui/components.mjs';
import { validationError } from '../../core/storage/errors.mjs';
import { localDateKey, isValidDateKey, localTimeKey } from '../../core/storage/datetime.mjs';
import {
  NOTE_TYPES, NOTE_TYPE_LABELS, parseTags, getDraft, listDrafts, draftAsEditorState,
  saveDraft, removeDraft, saveEditorNote,
} from '../../services/notes.mjs';

const SPECIAL_KEYS = new Set([
  'Up', 'Down', 'Left', 'Right', 'PageUp', 'PageDown', 'Home', 'End', 'Delete', 'Backspace', 'Tab', 'Shift-Tab', 'Enter', 'Escape', 'Insert', 'Ctrl-s',
]);

function isPrintableKey(key) {
  if (typeof key !== 'string' || key.length === 0) return false;
  if (SPECIAL_KEYS.has(key)) return false;
  if (/^(Ctrl|Alt|Shift|Ctrl-Alt|Ctrl-Shift|Alt-Shift|Ctrl-Alt-Shift)-/.test(key)) return false;
  if (/^F\d{1,2}$/.test(key)) return false;
  return !/^[\u0000-\u001f\u007f]$/.test(key);
}

const FIELD_ORDER = ['title', 'type', 'date', 'tags', 'content'];

export class NoteEditorModal {
  constructor({ store, noteId = null, draftId = null, initial = null, autosaveMs = 30, onSaved = null, initialFocus = null } = {}) {
    if (!store) throw new Error('NoteEditorModal 需要 store');
    this.kind = 'note-editor';
    this.title = '笔记编辑';
    this.store = store;
    this.autosaveMs = Math.max(1, Number(autosaveMs) || 30);
    this.onSaved = typeof onSaved === 'function' ? onSaved : null;
    this.noteId = noteId || null;
    this.draftId = null;
    this.pinned = false;
    this.projectId = null;
    this.status = '';
    this.error = null;
    this._dirty = false;
    this._timer = null;
    this._focusIndex = 0;
    this._caret = 0;
    const today = localDateKey(store.now());

    let state = { title: '', content: '', type: 'note', date: '', tagsText: '', projectId: null, pinned: false };

    const existing = this.noteId ? store.find('notes', this.noteId) : null;
    let hadExisting = false;
    if (existing && !existing.deletedAt) {
      state = {
        title: existing.title, content: existing.content, type: existing.type, date: existing.date || '',
        tagsText: (existing.tags || []).join(', '), projectId: existing.projectId || null, pinned: existing.pinned === true,
      };
      this.noteId = existing.id;
      hadExisting = true;
    }

    let draft = null;
    if (draftId) draft = getDraft(store, draftId);
    if (!draft && this.noteId) draft = listDrafts(store).find((d) => d.noteId === this.noteId) || null;
    let recovered = false;
    if (draft) {
      state = { ...state, ...draftAsEditorState(draft) };
      this.draftId = draft.id;
      if (draft.noteId) this.noteId = draft.noteId;
      recovered = true;
    }

    if (initial) {
      const init = initial || {};
      if (init.title !== undefined) state.title = String(init.title);
      if (init.content !== undefined) state.content = String(init.content);
      if (init.type !== undefined && NOTE_TYPES.includes(init.type)) state.type = init.type;
      if (init.date !== undefined) state.date = init.date || '';
      if (init.tagsText !== undefined) state.tagsText = String(init.tagsText);
      else if (init.tags !== undefined) state.tagsText = Array.isArray(init.tags) ? init.tags.join(', ') : String(init.tags || '');
      if (init.projectId !== undefined) state.projectId = init.projectId || null;
      if (init.pinned !== undefined) state.pinned = init.pinned === true;
    }
    if (state.type === 'journal' && !state.date) state.date = today;

    this.fields = { title: state.title, type: state.type, date: state.date || '', tags: state.tagsText || '', content: state.content };
    this.pinned = state.pinned === true;
    this.projectId = state.projectId || null;

    const preferred = initialFocus || ((hadExisting || recovered) ? 'content' : 'title');
    const idx = FIELD_ORDER.indexOf(preferred);
    this._focusIndex = idx >= 0 ? idx : 0;
    this._caret = this.fields[this._field]?.length || 0;
  }

  get _field() { return FIELD_ORDER[this._focusIndex]; }
  get _caretMax() { return this.fields[this._field]?.length || 0; }

  _clearTimer() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
  }

  _hasAny() {
    return Boolean(this.fields.title.trim() || this.fields.content.trim() || this.fields.tags.trim());
  }

  _schedule(app) {
    this._clearTimer();
    this._timer = setTimeout(() => {
      this._timer = null;
      try { this.flush(app, { auto: true }); } catch (err) { this.error = err && err.message ? err.message : String(err); if (app) app.dirty = true; }
    }, this.autosaveMs);
  }

  _persistDraft() {
    try {
      const dateRaw = this.fields.date.trim();
      const draft = saveDraft(this.store, {
        id: this.draftId || undefined,
        noteId: this.noteId || null,
        title: this.fields.title,
        content: this.fields.content,
        type: NOTE_TYPES.includes(this.fields.type) ? this.fields.type : 'note',
        date: isValidDateKey(dateRaw) ? dateRaw : null,
        tags: parseTags(this.fields.tags),
        projectId: this.projectId || null,
        pinned: this.pinned,
      });
      this.draftId = draft.id;
      return true;
    } catch (err) {
      this.error = err && err.message ? err.message : String(err);
      return false;
    }
  }

  _touch(app) {
    this._dirty = true;
    this.error = null;
    this.status = '正在编辑…';
    this._persistDraft();
    this._schedule(app);
    if (app) app.dirty = true;
  }

  _setFocus(app, idx) {
    const n = FIELD_ORDER.length;
    this._focusIndex = ((idx % n) + n) % n;
    this._caret = this.fields[this._field]?.length || 0;
    if (app) app.dirty = true;
  }

  /**
   * 提交当前编辑状态。空内容返回 null（不创建空笔记）。校验失败抛错并保留草稿。
   */
  _commit() {
    const type = NOTE_TYPES.includes(this.fields.type) ? this.fields.type : 'note';
    const dateRaw = this.fields.date.trim();
    if (dateRaw && !isValidDateKey(dateRaw)) throw validationError('日期格式应为 YYYY-MM-DD（或留空）');
    if (!this._hasAny()) return null;
    const note = saveEditorNote(this.store, {
      noteId: this.noteId,
      title: this.fields.title.trim(),
      content: this.fields.content,
      type,
      date: dateRaw || null,
      tags: parseTags(this.fields.tags),
      projectId: this.projectId,
      pinned: this.pinned,
    });
    return note;
  }

  /**
   * 把草稿落为正式笔记并清理草稿。返回 true 表示已处理（或本来无改动）。
   */
  flush(app, { auto = false } = {}) {
    this._clearTimer();
    if (!this._dirty) { this.error = null; return true; }
    let note = null;
    try {
      note = this._commit();
    } catch (err) {
      this.error = err && err.message ? err.message : String(err);
      if (!auto && app && typeof app.notify === 'function') app.notify(this.error, 'error');
      if (app) app.dirty = true;
      return false;
    }
    if (!note) {
      if (this.draftId) { try { removeDraft(this.store, this.draftId); } catch { /* 清理草稿失败不影响关闭 */ } this.draftId = null; }
      this._dirty = false;
      this.status = '内容为空，未保存';
      this.error = null;
      if (app) app.dirty = true;
      return true;
    }
    this.noteId = note.id;
    this.fields.title = note.title;
    if (note.date) this.fields.date = note.date;
    this.pinned = note.pinned === true;
    this.projectId = note.projectId || null;
    this._caret = Math.min(this._caret, this._caretMax);
    if (this.draftId) {
      try { removeDraft(this.store, this.draftId); } catch (err) { this.error = err && err.message ? err.message : String(err); }
      this.draftId = null;
    }
    this._dirty = false;
    this.error = null;
    let hhmm = '';
    try { hhmm = localTimeKey(this.store.now()); } catch { hhmm = ''; }
    this.status = `已自动保存 ${hhmm}`.trim();
    if (this.onSaved) { try { this.onSaved(note); } catch { /* 回调异常不影响保存结果 */ } }
    if (app) app.dirty = true;
    return true;
  }

  /** App 退出时同步落盘，避免丢失已输入内容或未提交草稿。 */
  onAppStop(app) {
    this._clearTimer();
    if (this._dirty) {
      try { this.flush(app, { auto: true }); } catch { /* 退出路径不抛错 */ }
    }
  }

  /** 测试/异常模拟用：取消定时器且不提交（模拟进程突然消失）。 */
  suspendForCrash() {
    this._clearTimer();
    this._dirty = false; // 禁止之后意外触发提交；草稿与正式笔记保持磁盘现状
    return this;
  }

  _insert(app, text) {
    const name = this._field;
    const cur = this.fields[name];
    const pos = Math.max(0, Math.min(this._caret, cur.length));
    this.fields[name] = cur.slice(0, pos) + text + cur.slice(pos);
    this._caret = pos + text.length;
    this._touch(app);
  }

  _backspace(app) {
    const name = this._field;
    const cur = this.fields[name];
    if (this._caret <= 0) return;
    const pos = Math.min(this._caret, cur.length);
    this.fields[name] = cur.slice(0, pos - 1) + cur.slice(pos);
    this._caret = pos - 1;
    this._touch(app);
  }

  _delete(app) {
    const name = this._field;
    const cur = this.fields[name];
    if (this._caret >= cur.length) return;
    this.fields[name] = cur.slice(0, this._caret) + cur.slice(this._caret + 1);
    this._touch(app);
  }

  _cycleType(app, delta) {
    const idx = Math.max(0, NOTE_TYPES.indexOf(this.fields.type));
    const next = NOTE_TYPES[(idx + delta + NOTE_TYPES.length) % NOTE_TYPES.length];
    if (next === this.fields.type) return;
    this.fields.type = next;
    if (next === 'journal' && !this.fields.date.trim()) this.fields.date = localDateKey(this.store.now());
    this._touch(app);
  }

  _contentCaretMoveVertical(app, delta) {
    const lines = this._contentLayout(60); // 临时宽度不影响逻辑行；换行移动按逻辑行处理
    const raw = this.fields.content;
    // 用换行符切分逻辑行，保持在 行内列位置
    const parts = raw.split('\n');
    let offset = 0; let lineIdx = 0; let col = 0;
    for (let i = 0; i < parts.length; i++) {
      if (this._caret <= offset + parts[i].length) { lineIdx = i; col = this._caret - offset; break; }
      offset += parts[i].length + 1;
      lineIdx = i; col = parts[i].length;
    }
    const target = Math.max(0, Math.min(parts.length - 1, lineIdx + delta));
    let start = 0;
    for (let i = 0; i < target; i++) start += parts[i].length + 1;
    this._caret = start + Math.min(col, parts[target].length);
    if (app) app.dirty = true;
  }

  async handleKey(app, key) {
    if (key === 'Ctrl-s') {
      if (this.flush(app, { auto: false })) {
        if (this.noteId) app.notify(`已保存：${this.fields.title || '未命名笔记'}`, 'ok');
      }
      return;
    }
    if (key === 'Escape') {
      const ok = this.flush(app, { auto: false });
      if (ok) { app.closeModal(this); }
      return;
    }
    if (key === 'Tab') { this._setFocus(app, this._focusIndex + 1); return; }
    if (key === 'Shift-Tab') { this._setFocus(app, this._focusIndex - 1); return; }
    const field = this._field;
    if (key === 'Enter') {
      if (field === 'content') { this._insert(app, '\n'); return; }
      if (field === 'type') { this._setFocus(app, this._focusIndex + 1); return; }
      this._setFocus(app, this._focusIndex + 1);
      return;
    }
    if (key === 'Up') {
      if (field === 'content') { this._contentCaretMoveVertical(app, -1); return; }
      this._setFocus(app, this._focusIndex - 1); return;
    }
    if (key === 'Down') {
      if (field === 'content') { this._contentCaretMoveVertical(app, 1); return; }
      this._setFocus(app, this._focusIndex + 1); return;
    }
    if (key === 'Left') {
      if (field === 'type') { this._cycleType(app, -1); return; }
      this._caret = Math.max(0, this._caret - 1); app.dirty = true; return;
    }
    if (key === 'Right') {
      if (field === 'type') { this._cycleType(app, 1); return; }
      this._caret = Math.min(this._caretMax, this._caret + 1); app.dirty = true; return;
    }
    if (key === 'Home') { this._caret = 0; app.dirty = true; return; }
    if (key === 'End') { this._caret = this._caretMax; app.dirty = true; return; }
    if (key === 'Backspace') { if (field !== 'type') this._backspace(app); return; }
    if (key === 'Delete') { if (field !== 'type') this._delete(app); return; }
    if (key === 'PageUp' || key === 'PageDown') { return; }
    if (key === 'Space') key = ' ';
    if (isPrintableKey(key)) {
      if (field === 'type') return;
      this._insert(app, key);
    }
  }

  // ---------- 渲染 ----------
  _contentLayout(width) {
    const raw = this.fields.content;
    const widthSafe = Math.max(4, width);
    const out = [];
    let offset = 0;
    const logical = raw.split('\n');
    for (let li = 0; li < logical.length; li++) {
      const line = logical[li];
      const lineStart = offset;
      let chunk = ''; let chunkStart = lineStart; let w = 0; let i = 0;
      for (const ch of line) {
        const cw = stringWidth(ch);
        if (w + cw > widthSafe && chunk) {
          out.push({ text: chunk, start: chunkStart, end: chunkStart + chunk.length });
          chunk = ''; w = 0; chunkStart = lineStart + i;
        }
        chunk += ch; w += cw; i += ch.length;
      }
      out.push({ text: chunk, start: chunkStart, end: lineStart + line.length });
      offset = lineStart + line.length + 1;
    }
    return out.length ? out : [{ text: '', start: 0, end: 0 }];
  }

  _singleLineWithCaret(text, caret, focused, maxW) {
    if (!focused) return truncateToWidth(text, maxW);
    const marker = '▏';
    const budget = Math.max(1, maxW - 1);
    let start = 0;
    const c = Math.max(0, Math.min(caret, text.length));
    while (start < c && stringWidth(text.slice(start, c)) > budget) start += 1;
    return truncateToWidth(text.slice(start, c) + marker + text.slice(c), maxW);
  }

  render(app, screen) {
    const theme = app.theme;
    const w = Math.max(20, Math.min(screen.cols - 4, 104));
    const h = Math.max(6, Math.min(screen.rows - 1, Math.max(10, screen.rows - 2)));
    const rect = modalFrame(app, screen, { title: this.title, width: w, height: h });
    const cw = rect.w;
    const put = (dx, dy, text, styleName) => {
      Text(screen, rect.x + dx, rect.y + dy, text, Math.max(0, cw - dx), theme.style(styleName));
    };
    const focus = this._field;
    const today = localDateKey(this.store.now());
    const noteTypeLabel = NOTE_TYPE_LABELS[this.fields.type] || this.fields.type;
    // 0 标题
    put(0, 0, '标题: ', 'muted');
    put(6, 0, this._singleLineWithCaret(this.fields.title, this._caret, focus === 'title', cw - 6), focus === 'title' ? 'accent' : 'base');
    // 1 类型 / 日期 / 标签
    const typeStr = `类型: ${focus === 'type' ? '‹' : ' '}${noteTypeLabel}${focus === 'type' ? '›' : ' '}`;
    const dateRaw = this.fields.date;
    const dateStr = `日期: ${focus === 'date' ? this._singleLineWithCaret(dateRaw || 'YYYY-MM-DD', this._caret, true, 14) : (dateRaw || 'YYYY-MM-DD')}`;
    const tagsStr = `标签: ${focus === 'tags' ? this._singleLineWithCaret(this.fields.tags, this._caret, true, Math.max(8, cw - 40)) : (this.fields.tags || '—')}`;
    put(0, 1, typeStr, focus === 'type' ? 'accent' : 'base');
    put(Math.min(16, Math.max(typeStr.length + 2, 16)), 1, dateStr, focus === 'date' ? 'accent' : 'base');
    put(Math.min(40, Math.max(typeStr.length + dateStr.length + 4, 40)), 1, tagsStr, focus === 'tags' ? 'accent' : 'base');
    // 2 项目 / 置顶
    let projectName = '未关联';
    if (this.projectId) { const p = this.store.find('projects', this.projectId); if (p && !p.deletedAt) projectName = p.name; }
    put(0, 2, `项目: ${projectName}    置顶: ${this.pinned ? '是' : '否'}${focus === 'type' ? '    ←/→ 切换类型' : focus === 'date' ? '    YYYY-MM-DD，留空为无' : ''}`, 'muted');
    // 3 分隔线
    Divider(screen, rect.x, rect.y + 3, cw, theme, { style: 'border' });
    // 正文
    const viewH = Math.max(2, rect.h - 6);
    const layout = this._contentLayout(cw - 1);
    let caretLine = 0;
    if (focus === 'content') {
      const c = Math.max(0, Math.min(this._caret, this.fields.content.length));
      caretLine = layout.findIndex((l) => c >= l.start && c <= l.end);
      if (caretLine < 0) caretLine = layout.length - 1;
    }
    const otherVisible = focus === 'content' ? caretLine : 0;
    let start = 0;
    if (layout.length > viewH) {
      if (focus === 'content') start = Math.max(0, Math.min(caretLine - viewH + 1, layout.length - viewH));
      else start = Math.max(0, Math.min(layout.length - viewH, layout.length - viewH));
    }
    for (let r = 0; r < viewH; r++) {
      const line = layout[start + r];
      if (!line) break;
      let text = line.text;
      if (focus === 'content' && start + r === caretLine) {
        const col = Math.max(0, Math.min(this._caret - line.start, text.length));
        text = text.slice(0, col) + '▏' + text.slice(col);
      }
      put(0, 4 + r, text, 'base');
    }
    // 状态行
    const statusY = rect.h - 2;
    if (this.error) put(0, statusY, `错误：${this.error}`, 'danger');
    else put(0, statusY, `${this.status || '修改会即时保存为草稿；停止输入后自动保存为笔记。'}  (${start + 1}-${Math.min(layout.length, start + viewH)}/${layout.length} 行 · 今天 ${today})`, 'muted');
    put(0, rect.h - 1, 'Tab/↑↓ 切换字段 · ←→ 光标 · Ctrl-S 立即保存 · Esc 保存并关闭', 'muted');
  }
}
