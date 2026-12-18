// 回收站视图：列出可恢复的已删除记录与文件，支持恢复、彻底删除单项（二次确认）与清空（二次确认）。
import { ConfirmModal } from '../../core/tui/modals.mjs';
import { drawListWindow, ensureVisible, clamp } from '../../core/tui/widgets.mjs';
import { truncateToWidth } from '../../core/tui/screen.mjs';
import { PageHeader, RichText, Text } from '../../core/tui/components.mjs';
import { listTrash, trashTitle, restoreFromTrash, purgeTrashItem, emptyTrash } from '../../core/storage/trash.mjs';
import { restoreFilesTrash, purgeFilesTrash } from '../../services/files.mjs';

export const COLLECTION_LABELS = {
  tasks: '任务', habits: '习惯', habitEntries: '打卡', goals: '目标', plans: '计划', notes: '笔记',
  projects: '项目', milestones: '里程碑', alarms: '闹钟', files: '文件',
};

function fmtDeleted(iso) {
  const s = String(iso || '');
  if (!s) return '';
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return s;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export class TrashView {
  constructor({ store, bus, ctx = null }) {
    this.id = 'trash';
    this.title = '回收站';
    this.store = store;
    this.bus = bus;
    this.ctx = ctx;
    this.cursor = 0;
    this.scroll = 0;
    this._unregs = [];
  }

  activate(app) {
    if (this._unregs.length === 0) this._registerCommands(app);
  }

  reload() {
    const n = listTrash(this.store).length;
    this.cursor = clamp(this.cursor, 0, Math.max(0, n - 1));
  }

  deactivate() {}

  selected() {
    const list = listTrash(this.store);
    return list[clamp(this.cursor, 0, Math.max(0, list.length - 1))] || null;
  }

  _label(item) {
    return item.title || trashTitle(item.record || {});
  }

  _registerCommands(app) {
    const bus = this.bus || app.bus;
    const reg = (def) => this._unregs.push(bus.register(def));
    const V = ['trash'];
    reg({ id: 'trash.restore', title: '恢复选中项', keys: ['Enter', 'r'], group: '回收站', views: V, enabled: () => !!this.selected(), description: '把记录或文件恢复到删除前的位置', run: async (a) => this.restoreSelected(a) });
    reg({ id: 'trash.purge', title: '彻底删除选中项…', keys: ['x'], group: '回收站', views: V, enabled: () => !!this.selected(), description: '永久删除，不可恢复（需确认）', run: async (a) => this.confirmPurge(a) });
    reg({ id: 'trash.empty', title: '清空回收站…', keys: ['E'], group: '回收站', views: V, enabled: () => listTrash(this.store).length > 0, description: '永久删除回收站中的全部项目（需确认）', run: async (a) => this.confirmEmpty(a) });
    reg({ id: 'trash.refresh', title: '刷新回收站', keys: ['g'], group: '回收站', views: V, description: '重新读取回收站列表', run: async (a) => { this.reload(); a.notify('回收站已刷新', 'info'); } });
  }

  restoreSelected(app) {
    const cur = this.selected();
    if (!cur) { app.notify('回收站为空', 'info'); return; }
    const title = this._label(cur);
    try {
      if (cur.collection === 'files') restoreFilesTrash(this.store, cur.id);
      else restoreFromTrash(this.store, cur.id);
      this.cursor = clamp(this.cursor, 0, Math.max(0, listTrash(this.store).length - 1));
      app.refreshAll();
      app.notify(`已恢复：${title}（恢复至原位置）`, 'ok');
    } catch (err) {
      app.notify(`恢复失败：${err && err.message ? err.message : err}`, 'error');
    }
  }

  confirmPurge(app) {
    const cur = this.selected();
    if (!cur) return;
    const title = this._label(cur);
    app.openModal(new ConfirmModal({
      title: '彻底删除', danger: true, confirmLabel: '彻底删除', cancelLabel: '取消',
      message: `彻底删除“${title}”？\n\n此操作不可撤销，删除后将无法恢复。`,
      onConfirm: async () => {
        try {
          if (cur.collection === 'files') purgeFilesTrash(this.store, cur.id);
          else purgeTrashItem(this.store, cur.id);
          this.cursor = clamp(this.cursor, 0, Math.max(0, listTrash(this.store).length - 1));
          app.notify(`已彻底删除：${title}`, 'info');
        } catch (err) { app.showError(err); }
      },
    }));
  }

  confirmEmpty(app) {
    const list = listTrash(this.store);
    if (list.length === 0) { app.notify('回收站已经是空的', 'info'); return; }
    app.openModal(new ConfirmModal({
      title: '清空回收站', danger: true, confirmLabel: '全部彻底删除', cancelLabel: '取消',
      message: `清空回收站中的全部 ${list.length} 项？\n\n此操作不可撤销，回收站中的所有记录与已删除文件都将被永久删除。`,
      onConfirm: async () => {
        try {
          const fileItems = list.filter((t) => t.collection === 'files');
          const other = list.filter((t) => t.collection !== 'files');
          for (const t of fileItems) { try { purgeFilesTrash(this.store, t.id); } catch { /* 单项失败不阻塞其余 */ } }
          if (other.length > 0) {
            // 逐项走通用清理，保证与单项删除一致的语义
            for (const t of other) { try { purgeTrashItem(this.store, t.id); } catch { /* 同上 */ } }
          }
          const left = listTrash(this.store).length;
          this.cursor = 0; this.scroll = 0;
          app.refreshAll();
          app.notify(left === 0 ? `回收站已清空（共 ${list.length} 项）` : `已清空大部分，仍有 ${left} 项未能删除`, left === 0 ? 'ok' : 'warn');
        } catch (err) { app.showError(err); }
      },
    }));
  }

  hints() {
    return [['Enter', '恢复'], ['x', '彻底删除'], ['E', '清空'], ['g', '刷新'], ['?', '帮助']];
  }

  getHelp() {
    return [
      '回收站保存被删除的任务、习惯、笔记、计划、项目、目标、里程碑、闹钟，以及通过“文件”视图删除的文件。',
      '恢复：任务/习惯/笔记/计划/项目/目标/里程碑/闹钟 回到原集合；文件回到原根目录下的原路径（或同目录下的恢复副本）。',
      '彻底删除与清空需要二次确认且不可撤销。当前视图不会自动过期清理。',
      '注意：闹钟删除不进回收站；习惯打卡记录随习惯停用保留，不在此处显示。',
    ];
  }

  async handleKey(key, app) {
    const list = listTrash(this.store);
    if (key === 'Down' || key === 'ArrowDown' || key === 'j') { this.cursor = clamp(this.cursor + 1, 0, Math.max(0, list.length - 1)); return true; }
    if (key === 'Up' || key === 'ArrowUp' || key === 'k') { this.cursor = clamp(this.cursor - 1, 0, Math.max(0, list.length - 1)); return true; }
    if (key === 'Home') { this.cursor = 0; return true; }
    if (key === 'End') { this.cursor = Math.max(0, list.length - 1); return true; }
    return false;
  }

  render(app, screen, rect) {
    const theme = app.theme;
    const list = listTrash(this.store);
    this.cursor = clamp(this.cursor, 0, Math.max(0, list.length - 1));
    const padX = rect.w >= 56 ? 2 : 1;
    const x0 = rect.x + padX;
    const w0 = Math.max(4, rect.w - padX * 2);
    let y = PageHeader(screen, { x: rect.x, y: rect.y, w: rect.w, h: 1 }, {
      theme, icon: theme.unicode ? '♻' : '#', title: `回收站 · 共 ${list.length} 项`, badge: '可恢复',
    });
    RichText(screen, x0, y, [
      ['删除的内容会保留在这里，直到被彻底删除。', 'muted'],
    ], w0, theme);
    y += 2;
    const listRect = { x: x0, y, w: w0, h: Math.max(1, rect.y + rect.h - y - 1) };
    drawListWindow(screen, listRect, {
      items: list, cursor: this.cursor, scroll: this.scroll, theme,
      renderRow: (t) => {
        const kind = COLLECTION_LABELS[t.collection] || t.collection;
        const when = fmtDeleted(t.deletedAt);
        const extra = t.collection === 'files' ? ' · 文件已移入托管回收区' : '';
        return `[${kind}] ${this._label(t)}  · 删除于 ${when}${extra}`;
      },
      emptyText: '（回收站是空的）',
    });
    this.scroll = ensureVisible(this.cursor, this.scroll, listRect.h, list.length);
    Text(screen, x0, rect.y + rect.h - 1, '提示：彻底删除与清空不可撤销；恢复文件时会写回原根目录。', w0, theme.style('muted'));
  }
}

export function registerTrash(ctx) {
  const view = new TrashView({ store: ctx.store, bus: ctx.bus, ctx });
  ctx.registerView(view);
  return view;
}

export { emptyTrash };
