// 笔记服务：笔记/日记/随手笔记的增删改查、标签、搜索、筛选与编辑器草稿。
import { validationError, notFound } from '../core/storage/errors.mjs';
import { localDateKey, isValidDateKey } from '../core/storage/datetime.mjs';
import { softDelete, restoreFromTrash } from '../core/storage/trash.mjs';
import { newId } from '../core/storage/schema.mjs';

export const NOTE_TYPES = Object.freeze(['note', 'journal', 'quick']);
export const NOTE_TYPE_LABELS = Object.freeze({ note: '笔记', journal: '日记', quick: '随手笔记' });
export const NOTE_TITLE_MAX = 200;
export const NOTE_CONTENT_MAX = 500000;
export const NOTE_TAG_MAX_COUNT = 30;
export const NOTE_TAG_MAX_LEN = 30;

function has(o, k) { return o && Object.prototype.hasOwnProperty.call(o, k); }
function day(store) { return localDateKey(store.now()); }

export function parseTags(input) {
  let parts;
  if (input === undefined || input === null) parts = [];
  else if (Array.isArray(input)) {
    parts = [];
    for (const x of input) {
      if (typeof x !== 'string') throw validationError('标签必须是文本');
      parts.push(...x.split(/[,，;；\n]+/));
    }
  } else if (typeof input === 'string') parts = input.split(/[,，;；\n]+/);
  else throw validationError('标签必须是文本或用逗号分隔的文本');
  const out = [];
  const seen = new Set();
  for (const raw of parts) {
    let tag = raw.trim().replace(/^#+/, '').trim();
    if (!tag) continue;
    tag = tag.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, NOTE_TAG_MAX_LEN);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length > NOTE_TAG_MAX_COUNT) throw validationError(`标签最多 ${NOTE_TAG_MAX_COUNT} 个`);
  }
  return out;
}

export function cleanNoteDate(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !isValidDateKey(v.trim())) throw validationError('日期格式应为 YYYY-MM-DD');
  return v.trim();
}

function cleanType(v) {
  if (!NOTE_TYPES.includes(v)) throw validationError('笔记类型非法（应为 note/journal/quick）');
  return v;
}

function cleanContent(v) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw validationError('正文必须是文本');
  if (v.length > NOTE_CONTENT_MAX) throw validationError(`正文过长（最多 ${NOTE_CONTENT_MAX} 字）`);
  return v.replace(/\r\n?/g, '\n');
}

export function deriveTitle(title, type, content, date) {
  if (title !== undefined && title !== null && typeof title !== 'string') throw validationError('标题必须是文本');
  const trimmed = (title || '').trim();
  if (trimmed) return trimmed.slice(0, NOTE_TITLE_MAX);
  if (type === 'journal') return `日记 ${date || ''}`.trim();
  const first = (content || '').split('\n').map((l) => l.trim()).find(Boolean);
  if (first) {
    const plain = first.replace(/^#{1,6}\s+/, '').replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, '').replace(/^>\s+/, '').slice(0, 40);
    if (plain) return plain;
  }
  return '未命名笔记';
}

function cleanProjectId(store, v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw validationError('项目编号必须是文本');
  const p = store.find('projects', v);
  if (!p || p.deletedAt) throw notFound('项目', v);
  return p.id;
}

/** 新建笔记。journal 未指定日期时默认今天；标题缺省时从首行内容派生。 */
export function createNote(store, input = {}) {
  const type = cleanType(input.type ?? 'note');
  let date = cleanNoteDate(input.date);
  if (type === 'journal' && !date) date = day(store);
  const content = cleanContent(input.content);
  const title = deriveTitle(input.title, type, content, date);
  const tags = parseTags(input.tags);
  const projectId = cleanProjectId(store, input.projectId);
  const pinned = input.pinned === true;
  return store.transaction((tx) => tx.put('notes', { type, date, title, content, tags, pinned, projectId })).result;
}

export function getNote(store, id) {
  const note = store.find('notes', id);
  if (!note || note.deletedAt) throw notFound('笔记', id);
  return note;
}

export function updateNote(store, id, patch = {}) {
  const existing = getNote(store, id);
  const type = has(patch, 'type') ? cleanType(patch.type) : existing.type;
  let date = has(patch, 'date') ? cleanNoteDate(patch.date) : existing.date;
  if (type === 'journal' && !date) date = day(store);
  const content = has(patch, 'content') ? cleanContent(patch.content) : existing.content;
  const title = has(patch, 'title') ? deriveTitle(patch.title, type, content, date) : existing.title;
  const tags = has(patch, 'tags') ? parseTags(patch.tags) : existing.tags;
  const projectId = has(patch, 'projectId') ? cleanProjectId(store, patch.projectId) : existing.projectId;
  const pinned = has(patch, 'pinned') ? patch.pinned === true : existing.pinned;
  return store.transaction((tx) => tx.put('notes', { ...existing, type, date, title, content, tags, pinned, projectId, id })).result;
}

export function deleteNote(store, id) {
  const note = getNote(store, id);
  return softDelete(store, 'notes', id, { label: `笔记：${note.title}` });
}

export function restoreNote(store, trashId) {
  return restoreFromTrash(store, trashId);
}

export function togglePin(store, id) {
  const note = getNote(store, id);
  return updateNote(store, id, { pinned: !note.pinned });
}

export function listDeletedNotes(store) {
  return store.list('trash').filter((t) => t.collection === 'notes').sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
}

/** 列表与筛选：query 匹配标题/正文/标签，type/date/tag/projectId 精确过滤；置顶优先，其次日期倒序、更新时间倒序。 */
export function listNotes(store, options = {}) {
  const { query = '', type = 'all', date = null, tag = null, projectId = undefined } = options;
  const q = String(query || '').trim().toLowerCase();
  const out = store.list('notes').filter((n) => {
    if (n.deletedAt) return false;
    if (type && type !== 'all' && n.type !== type) return false;
    if (date && n.date !== date) return false;
    if (tag && !(n.tags || []).includes(tag)) return false;
    if (projectId !== undefined && n.projectId !== projectId) return false;
    if (q) {
      const hay = `${n.title}\n${n.content}\n${(n.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  out.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const d = String(b.date || '0000-00-00').localeCompare(String(a.date || '0000-00-00'));
    if (d !== 0) return d;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
  return out.map((n) => ({ ...n }));
}

export function listNoteTags(store) {
  const set = new Set();
  for (const n of store.list('notes')) {
    if (n.deletedAt) continue;
    for (const t of n.tags || []) set.add(t);
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function listNoteDates(store) {
  const set = new Set();
  for (const n of store.list('notes')) {
    if (!n.deletedAt && n.date) set.add(n.date);
  }
  return [...set].sort().reverse();
}

export function noteCounts(store) {
  const counts = { all: 0, note: 0, journal: 0, quick: 0 };
  for (const n of store.list('notes')) {
    if (n.deletedAt) continue;
    counts.all += 1;
    if (counts[n.type] !== undefined) counts[n.type] += 1;
  }
  return counts;
}

/** 编辑器的写入入口：有 noteId 且笔记仍存在则更新，否则新建。 */
export function saveEditorNote(store, editor) {
  const fields = {
    title: editor.title,
    content: editor.content,
    type: editor.type,
    date: editor.date,
    tags: editor.tags,
    pinned: editor.pinned === true,
    projectId: editor.projectId ?? null,
  };
  if (editor.noteId) {
    const existing = store.find('notes', editor.noteId);
    if (existing && !existing.deletedAt) return updateNote(store, editor.noteId, fields);
  }
  return createNote(store, fields);
}

// ---------- 草稿（自动保存与恢复） ----------
export function buildDraftFields(draft = {}) {
  const type = NOTE_TYPES.includes(draft.type) ? draft.type : 'note';
  const date = draft.date && isValidDateKey(draft.date) ? draft.date : null;
  return {
    kind: 'note',
    noteId: typeof draft.noteId === 'string' && draft.noteId ? draft.noteId : null,
    title: typeof draft.title === 'string' ? draft.title : '',
    content: typeof draft.content === 'string' ? draft.content : '',
    type,
    date,
    tags: parseTags(draft.tags),
    projectId: typeof draft.projectId === 'string' && draft.projectId ? draft.projectId : null,
    pinned: draft.pinned === true,
    savedAt: store_now_iso(draft),
  };
}
function store_now_iso(d) { return typeof d.savedAt === 'string' && d.savedAt ? d.savedAt : new Date().toISOString(); }

export function newDraftId() { return `draft-${newId()}`; }

/** 同步写入草稿（每次键入都会调用）；返回草稿记录。 */
export function saveDraft(store, draft) {
  const id = draft.id || newDraftId();
  const fields = { ...buildDraftFields(draft), savedAt: store.now().toISOString(), id };
  if (draft.createdAt) fields.createdAt = draft.createdAt;
  return store.transaction((tx) => tx.put('drafts', fields)).result;
}

export function getDraft(store, id) {
  return store.find('drafts', id) || null;
}

export function listDrafts(store, { kind = 'note' } = {}) {
  return store.list('drafts').filter((d) => d.kind === kind).sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt))).map((d) => ({ ...d }));
}

export function removeDraft(store, id) {
  if (!id) return false;
  return store.transaction((tx) => {
    if (!tx.get('drafts', id)) return false;
    tx.remove('drafts', id);
    return true;
  }).result;
}

export function clearNoteDrafts(store, noteId) {
  const ids = store.list('drafts').filter((d) => d.noteId === noteId).map((d) => d.id);
  if (!ids.length) return 0;
  return store.transaction((tx) => {
    for (const id of ids) tx.remove('drafts', id);
    return ids.length;
  }).result;
}

export function draftAsEditorState(draft) {
  return {
    noteId: draft.noteId || null,
    draftId: draft.id,
    title: draft.title || '',
    content: draft.content || '',
    type: draft.type || 'note',
    date: draft.date || '',
    tagsText: (draft.tags || []).join(', '),
    projectId: draft.projectId || null,
    pinned: draft.pinned === true,
  };
}
