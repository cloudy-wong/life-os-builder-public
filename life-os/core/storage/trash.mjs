// 回收站：删除先进回收站（可恢复），永久清空需显式调用。
import { AppError, ErrorCodes, notFound } from './errors.mjs';
import { newId } from './schema.mjs';

export function trashTitle(rec) {
  if (!rec) return '记录';
  for (const k of ['title', 'name', 'label']) if (typeof rec[k] === 'string' && rec[k].trim()) return rec[k].trim().slice(0, 60);
  if (typeof rec.content === 'string' && rec.content.trim()) return rec.content.trim().slice(0, 30);
  return rec.id || '记录';
}

/** 软删除：把记录从原集合移入 trash 集合，同一事务内完成。 */
export function softDelete(store, collection, id, { label } = {}) {
  return store.transaction((tx) => {
    const rec = tx.get(collection, id);
    if (!rec) throw notFound(collection, id);
    tx.remove(collection, id);
    const t = tx.put('trash', {
      id: newId(),
      collection,
      originalId: id,
      record: rec,
      title: label || trashTitle(rec),
      deletedAt: store.now().toISOString(),
    });
    return t;
  }).result;
}

export function listTrash(store) {
  return store.list('trash').slice().sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
}

/** 从回收站恢复记录（恢复原 id）。若原集合已有同 id 记录则报 CONFLICT。 */
export function restoreFromTrash(store, trashId) {
  return store.transaction((tx) => {
    const t = tx.get('trash', trashId);
    if (!t) throw notFound('trash', trashId);
    if (t.collection === 'trash' || t.collection === 'settings' || t.collection === 'meta') {
      throw new AppError(ErrorCodes.VALIDATION, '回收站记录指向不可恢复的集合');
    }
    if (tx.get(t.collection, t.originalId)) {
      throw new AppError(ErrorCodes.CONFLICT, `原位置已存在相同记录（${t.collection}/${t.originalId}），无法恢复`, { collection: t.collection, id: t.originalId });
    }
    const restored = tx.put(t.collection, { ...t.record, deletedAt: null });
    tx.remove('trash', trashId);
    return restored;
  }).result;
}

export function purgeTrashItem(store, trashId) {
  return store.transaction((tx) => {
    if (!tx.get('trash', trashId)) throw notFound('trash', trashId);
    tx.remove('trash', trashId);
    return { purged: trashId };
  }).result;
}

export function emptyTrash(store) {
  return store.transaction((tx) => {
    const all = tx.all('trash');
    for (const t of all) tx.remove('trash', t.id);
    return { purged: all.length };
  }).result;
}
