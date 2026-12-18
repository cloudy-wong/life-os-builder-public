// 项目管理视图：项目列表（状态/搜索筛选）、新建/编辑/删除、项目详情（里程碑、关联任务/笔记、文件入口、进度汇总）。
import { clamp, truncateToWidth, stringWidth, ensureVisible } from '../../core/tui/widgets.mjs';
import { drawListWindow } from '../../core/tui/widgets.mjs';
import { PageHeader, FilterBar, RichText, Divider, EmptyState, Text } from '../../core/tui/components.mjs';
import { FormModal, ConfirmModal, ListPickerModal, modalFrame } from '../../core/tui/modals.mjs';
import { sanitizeText, wrapText } from '../../core/tui/screen.mjs';
import { validationError } from '../../core/storage/errors.mjs';
import { isValidDateKey, localDateKey } from '../../core/storage/datetime.mjs';
import {
  PROJECT_STATUSES, PROJECT_STATUS_LABELS, PROJECT_STATUS_MARKS,
  createProject, updateProject, deleteProject, listProjects, getProject,
  addMilestone, updateMilestone, toggleMilestone, deleteMilestone, listMilestones,
  addProjectFileLink, removeProjectFileLink, linkNoteToProject, linkTaskToProject,
  projectOverview, projectProgress, projectCounts, toggleDone as toggleProjectTaskDone, normalizeFilePaths,
} from '../../services/projects.mjs';
import { listNotes } from '../../services/notes.mjs';
import { MarkdownViewerModal } from '../markdown/viewer.mjs';

const FILTERS = ['all', ...PROJECT_STATUSES];
const FILTER_LABELS = { all: '全部', ...PROJECT_STATUS_LABELS };

function progressBar(percent, width = 10) {
  const filled = Math.max(0, Math.min(width, Math.round((Number(percent) || 0) / 100 * width)));
  return `[${'█'.repeat(filled)}${'░'.repeat(width - filled)}]`;
}

function colorValid(color) {
  const c = String(color || '').trim();
  if (!c) return true;
  return /^#[0-9a-fA-F]{6}$/.test(c) || /^[a-z]{1,20}$/i.test(c);
}

export class ProjectDetailModal {
  constructor({ store, projectId, onChanged = null } = {}) {
    this.kind = 'project-detail';
    this.store = store;
    this.projectId = projectId;
    this.onChanged = typeof onChanged === 'function' ? onChanged : null;
    this.cursor = 0;
    this.scroll = 0;
    this._rows = [];
    this._entries = [];
    this._visibleRows = 10;
    this.title = '项目详情';
  }

  _emit() { if (this.onChanged) { try { this.onChanged(); } catch { /* 忽略 */ } } }

  _selected() {
    return this._rows[clamp(this.cursor, 0, Math.max(0, this._rows.length - 1))] || null;
  }

  _move(delta) {
    const n = this._rows.length;
    if (!n) return;
    this.cursor = clamp(this.cursor + delta, 0, n - 1);
  }

  _moveTo(edge) {
    const n = this._rows.length;
    if (!n) return;
    this.cursor = edge === 'first' ? 0 : n - 1;
  }

  async _act(app) {
    const row = this._selected();
    if (!row) return;
    try {
      if (row.type === 'milestone') {
        const updated = toggleMilestone(this.store, row.item.id);
        app.notify(updated.done ? `里程碑已完成：${updated.title}` : `里程碑重新打开：${updated.title}`, 'ok');
      } else if (row.type === 'task') {
        const updated = toggleProjectTaskDone(this.store, row.item.id);
        app.notify(updated.status === 'done' ? `任务已完成：${updated.title}` : `任务重新打开：${updated.title}`, 'ok');
      } else if (row.type === 'note') {
        const meta = `项目笔记${row.item.date ? ` · ${row.item.date}` : ''}${row.item.tags && row.item.tags.length ? ` · #${row.item.tags.join(' #')}` : ''}`;
        app.openModal(new MarkdownViewerModal({ title: `Markdown 预览 · ${sanitizeText(row.item.title)}`, source: `> ${meta}\n\n${row.item.content || '（正文为空）'}` }));
        return;
      } else if (row.type === 'file') {
        app.notify(`文件入口：${row.item}（仅登记路径，不读取文件内容）`, 'info');
        return;
      }
      this._emit();
    } catch (err) { app.notify(err.message || String(err), 'error'); }
  }

  _addMilestoneForm(app) {
    app.openModal(new FormModal({
      title: '添加里程碑',
      fields: [
        { name: 'title', label: '标题', type: 'text', value: '', required: true, placeholder: '例如：完成初版设计稿' },
        { name: 'dueDate', label: '截止日期', type: 'text', value: '', placeholder: 'YYYY-MM-DD（可选）' },
      ],
      help: '里程碑用于跟踪项目中的关键节点；完成后会自动计入项目进度。',
      onSave: async (values) => {
        const title = values.title.trim();
        if (!title) throw validationError('里程碑标题不能为空');
        const due = values.dueDate.trim();
        if (due && !isValidDateKey(due)) throw validationError('截止日期格式应为 YYYY-MM-DD（或留空）');
        try {
          addMilestone(this.store, this.projectId, { title, dueDate: due || null });
          app.notify(`已添加里程碑：${title}`, 'ok');
          this._emit();
        } catch (err) { throw new Error(err.message || String(err)); }
      },
    }));
  }

  _editMilestoneForm(app, milestone) {
    app.openModal(new FormModal({
      title: '编辑里程碑',
      fields: [
        { name: 'title', label: '标题', type: 'text', value: milestone.title, required: true },
        { name: 'dueDate', label: '截止日期', type: 'text', value: milestone.dueDate || '', placeholder: 'YYYY-MM-DD（可选）' },
      ],
      onSave: async (values) => {
        const title = values.title.trim();
        if (!title) throw validationError('里程碑标题不能为空');
        const due = values.dueDate.trim();
        if (due && !isValidDateKey(due)) throw validationError('截止日期格式应为 YYYY-MM-DD（或留空）');
        try {
          updateMilestone(this.store, milestone.id, { title, dueDate: due || null });
          app.notify(`已更新里程碑：${title}`, 'ok');
          this._emit();
        } catch (err) { throw new Error(err.message || String(err)); }
      },
    }));
  }

  _deleteMilestone(app, milestone) {
    app.openModal(new ConfirmModal({
      title: '删除里程碑',
      message: `删除里程碑「${milestone.title}」？它会移入回收站，可在回收站恢复。`,
      confirmLabel: '删除', cancelLabel: '取消', danger: true,
      onConfirm: async () => {
        try {
          deleteMilestone(this.store, milestone.id);
          app.notify(`已删除里程碑：${milestone.title}（已移入回收站）`, 'ok');
          this._emit();
        } catch (err) { app.notify(err.message || String(err), 'error'); }
      },
    }));
  }

  _linkNotePicker(app) {
    const notes = listNotes(this.store).filter((n) => n.projectId !== this.projectId);
    if (!notes.length) { app.notify('没有可关联的笔记：先到笔记视图新建，或所有笔记都已关联到本项目', 'info'); return; }
    app.openModal(new ListPickerModal({
      title: '关联已有笔记到项目',
      items: notes.map((n) => ({ label: n.title, value: n.id, hint: `${n.date || '未日期'} · ${(n.tags || []).map((t) => `#${t}`).join(' ')}` })),
      emptyText: '没有可关联的笔记',
      onSelect: async (noteId) => {
        try {
          const note = this.store.find('notes', noteId);
          linkNoteToProject(this.store, noteId, this.projectId);
          app.notify(`已关联笔记：${note ? note.title : noteId}`, 'ok');
          this._emit();
        } catch (err) { app.notify(err.message || String(err), 'error'); }
      },
    }));
  }

  _addFileForm(app) {
    app.openModal(new FormModal({
      title: '添加文件入口',
      fields: [
        { name: 'path', label: '路径', type: 'text', value: '', required: true, placeholder: '例如 docs/设计说明.md 或 D:\\资料\\计划.pdf' },
      ],
      help: '只登记文件位置作为入口，不会读取或修改文件内容；路径最长 500 字符。',
      onSave: async (values) => {
        try {
          addProjectFileLink(this.store, this.projectId, values.path);
          app.notify(`已添加文件入口：${values.path.trim()}`, 'ok');
          this._emit();
        } catch (err) { throw new Error(err.message || String(err)); }
      },
    }));
  }

  async handleKey(app, key) {
    if (key === 'Escape' || key === 'q') { app.closeModal(this); return; }
    const n = this._rows.length;
    switch (key) {
      case 'Up': case 'k': this._move(-1); return;
      case 'Down': case 'j': this._move(1); return;
      case 'PageUp': this._move(-Math.max(3, this._visibleRows - 1)); return;
      case 'PageDown': this._move(Math.max(3, this._visibleRows - 1)); return;
      case 'Home': case 'g': this._moveTo('first'); return;
      case 'End': case 'G': this._moveTo('last'); return;
      case ' ': case 'Space': case 'Enter': await this._act(app); return;
      case 'a': this._addMilestoneForm(app); return;
      case 'o': this._addFileForm(app); return;
      case 'l': this._linkNotePicker(app); return;
      case 'e': {
        const row = this._selected();
        if (row && row.type === 'milestone') this._editMilestoneForm(app, row.item);
        else app.notify('请先选中一个里程碑（↑↓ 移动光标）再按 e 编辑', 'info');
        return;
      }
      case 'd': {
        const row = this._selected();
        if (!row) return;
        if (row.type === 'milestone') this._deleteMilestone(app, row.item);
        else if (row.type === 'file') {
          try {
            removeProjectFileLink(this.store, this.projectId, row.item);
            app.notify(`已移除文件入口：${row.item}`, 'ok');
            this._emit();
          } catch (err) { app.notify(err.message || String(err), 'error'); }
        } else if (row.type === 'task') app.notify('解除任务关联：按 u，或在任务视图中编辑任务把“项目”清空', 'info');
        else if (row.type === 'note') app.notify('解除笔记关联：按 u', 'info');
        return;
      }
      case 'u': {
        const row = this._selected();
        if (!row) return;
        try {
          if (row.type === 'task') { linkTaskToProject(this.store, row.item.id, null); app.notify(`已解除任务关联：${row.item.title}（任务本身保留）`, 'ok'); this._emit(); }
          else if (row.type === 'note') { linkNoteToProject(this.store, row.item.id, null); app.notify(`已解除笔记关联：${row.item.title}（笔记本身保留）`, 'ok'); this._emit(); }
          else app.notify('只有任务或笔记可以解除关联', 'info');
        } catch (err) { app.notify(err.message || String(err), 'error'); }
        return;
      }
      default: return;
    }
  }

  render(app, screen) {
    const theme = app.theme;
    const ov = projectOverview(this.store, this.projectId);
    if (!ov || !ov.project) { app.closeModal(this); return; }
    const p = ov.project;
    const prog = ov.progress;
    const w = Math.max(20, Math.min(screen.cols - 2, 104));
    const h = Math.max(6, Math.min(screen.rows - 1, Math.max(12, screen.rows - 2)));
    this.title = `项目详情 · ${sanitizeText(p.name)}`;
    const rect = modalFrame(app, screen, { title: this.title, width: w, height: h });
    const cw = rect.w;
    let y = rect.y;
    const put = (text, styleName) => {
      Text(screen, rect.x, y, sanitizeText(text), cw, theme.style(styleName));
      y += 1;
    };
    const due = p.dueDate || '未设置';
    const late = p.dueDate && p.status !== 'done' && p.dueDate < localDateKey(this.store.now());
    put(`状态: ${PROJECT_STATUS_MARKS[p.status] || ''} ${PROJECT_STATUS_LABELS[p.status] || p.status}    截止: ${due}${late ? '（已过期）' : ''}    颜色: ${p.color || '默认'}`, 'base');
    put(`进度: ${progressBar(prog.percent)} ${prog.percent}%   · 任务 ${prog.tasks.done}/${prog.tasks.total} 完成（进行中 ${prog.tasks.open}）  · 里程碑 ${prog.milestones.done}/${prog.milestones.total} 完成`, 'accent');
    if (p.description) {
      const dl = wrapText(sanitizeText(p.description), cw);
      const maxD = 3;
      for (let i = 0; i < Math.min(dl.length, maxD); i++) put(i === maxD - 1 && dl.length > maxD ? `${dl[i]}…` : dl[i], 'quote');
    } else put('描述: （无）', 'muted');
    Divider(screen, rect.x, y, cw, theme, { style: 'border' });
    y += 1;

    const entries = [];
    const rows = [];
    const addRow = (row, buildEntries) => { rows.push(row); buildEntries(rows.length - 1); };
    entries.push({ header: `里程碑（${ov.progress.milestones.done}/${ov.progress.milestones.total} 已完成）  a 添加` });
    if (!ov.milestones.length) entries.push({ empty: '  （暂无里程碑；按 a 添加）' });
    for (const m of ov.milestones) {
      const row = { type: 'milestone', item: m };
      rows.push(row);
      const idx = rows.length - 1;
      entries.push({ rowIndex: idx, text: `  ${m.done ? '[x]' : '[ ]'} ${m.title}${m.dueDate ? `  · 截止 ${m.dueDate}` : ''}`, style: m.done ? 'muted' : 'base' });
    }
    entries.push({ header: `关联任务（${ov.progress.tasks.done}/${ov.progress.tasks.total} 完成 · 未完成 ${ov.progress.tasks.open}）` });
    if (!ov.tasks.length) entries.push({ empty: '  （暂无关联任务：在任务视图新建/编辑任务时选择“项目”）' });
    for (const t of ov.tasks) {
      rows.push({ type: 'task', item: t });
      const idx = rows.length - 1;
      const mark = t.status === 'done' ? '[x]' : (t.status === 'cancelled' ? '[-]' : '[ ]');
      entries.push({ rowIndex: idx, text: `  ${mark} ${t.title}${t.dueDate ? `  · 截止 ${t.dueDate}` : ''}${t.status === 'cancelled' ? '  · 已取消' : ''}`, style: t.status === 'done' ? 'muted' : 'base' });
    }
    entries.push({ header: `关联笔记（${ov.notes.length}）  l 关联已有笔记` });
    if (!ov.notes.length) entries.push({ empty: '  （暂无关联笔记；按 l 选择一篇笔记关联到本项目）' });
    for (const n of ov.notes) {
      rows.push({ type: 'note', item: n });
      const idx = rows.length - 1;
      entries.push({ rowIndex: idx, text: `  [${n.type === 'journal' ? '日记' : n.type === 'quick' ? '随手笔记' : '笔记'}] ${n.title}${n.date ? `  · ${n.date}` : ''}${n.pinned ? '  ★' : ''}`, style: 'base' });
    }
    entries.push({ header: `文件入口（${ov.filePaths.length}）  o 添加` });
    if (!ov.filePaths.length) entries.push({ empty: '  （暂无文件入口；按 o 登记路径）' });
    for (const f of ov.filePaths) {
      rows.push({ type: 'file', item: f });
      const idx = rows.length - 1;
      entries.push({ rowIndex: idx, text: `  ${f}`, style: 'base' });
    }
    this._rows = rows;
    this.cursor = clamp(this.cursor, 0, Math.max(0, rows.length - 1));
    this._entries = entries;
    // 找到当前光标行对应的条目下标
    let cursorEntry = -1;
    for (let i = 0; i < entries.length; i++) if (entries[i].rowIndex === this.cursor) { cursorEntry = i; break; }
    const footer = '↑↓ 选择 · Enter/Space 完成/预览 · a 里程碑 · e 编辑里程碑 · d 删除 · l 关联笔记 · o 文件 · u 解除关联 · Esc 返回';
    const footerY = rect.y + rect.h - 1;
    const listTop = y;
    const listH = Math.max(1, footerY - listTop);
    if (cursorEntry >= 0) {
      if (cursorEntry < this.scroll) this.scroll = cursorEntry;
      if (cursorEntry >= this.scroll + listH) this.scroll = cursorEntry - listH + 1;
    }
    this.scroll = clamp(this.scroll, 0, Math.max(0, entries.length - listH));
    this._visibleRows = Math.max(1, rows.length);
    for (let i = 0; i < listH; i++) {
      const e = entries[this.scroll + i];
      if (!e) break;
      const ly = listTop + i;
      if (e.header !== undefined) { RichText(screen, rect.x, ly, [[theme.unicode ? '▎ ' : '| ', 'accentAlt'], [sanitizeText(e.header), 'sectionTitle']], cw, theme); continue; }
      if (e.empty !== undefined) { Text(screen, rect.x, ly, sanitizeText(e.empty), cw, theme.style('muted')); continue; }
      const selected = e.rowIndex === this.cursor;
      const prefix = selected ? '> ' : '  ';
      const text = prefix + sanitizeText(e.text.replace(/^ {2}/, ''));
      Text(screen, rect.x, ly, text, cw, selected ? theme.style('selected') : theme.style(e.style || 'base'));
    }
    Text(screen, rect.x, footerY, footer, cw, theme.style('muted'));
  }
}

export class ProjectsView {
  constructor({ store, bus, ctx = null }) {
    this.id = 'projects';
    this.title = '项目';
    this.store = store;
    this.bus = bus;
    this.ctx = ctx;
    this.statusFilter = 'all';
    this.query = '';
    this.searching = false;
    this.cursor = 0;
    this.scroll = 0;
    this._lastList = [];
    this._unregs = [];
  }

  activate(app) {
    if (this._unregs.length === 0) this._registerCommands(app);
  }

  deactivate() { this.searching = false; }

  _resetCursor() { this.cursor = 0; this.scroll = 0; }

  _registerCommands(app) {
    const bus = this.bus || app.bus;
    const reg = (def) => this._unregs.push(bus.register(def));
    const V = ['projects'];
    reg({ id: 'project.new', title: '新建项目', keys: ['n'], group: '项目', views: V, description: '创建项目：名称、描述、状态、颜色、截止日期、文件入口', enabled: () => !this.searching, run: async (a) => this.openForm(a, null) });
    reg({ id: 'project.edit', title: '编辑项目', keys: ['e'], group: '项目', views: V, description: '编辑选中项目的元数据', enabled: () => !!this.selected() && !this.searching, run: async (a) => { const p = this.selected(); if (p) this.openForm(a, p); } });
    reg({ id: 'project.details', title: '查看项目详情', keys: ['Enter'], group: '项目', views: V, description: '查看进度、里程碑、关联任务/笔记与文件入口，并可在此管理', enabled: () => !!this.selected() && !this.searching, run: async (a) => this.openDetail(a) });
    reg({ id: 'project.delete', title: '删除项目（移入回收站）', keys: ['d'], group: '项目', views: V, description: '仅删除项目本身，关联任务与笔记保留；可恢复', enabled: () => !!this.selected() && !this.searching, run: async (a) => this.deleteSelected(a) });
    reg({ id: 'project.search', title: '搜索项目', keys: ['/'], group: '项目', views: V, description: '按名称 / 描述过滤', enabled: () => !this.searching, run: async () => { this.searching = true; } });
    reg({ id: 'project.filter.status', title: '按状态筛选项目', keys: ['f'], group: '项目', views: V, description: '循环切换 全部 / 进行中 / 已暂停 / 已完成 / 已归档', enabled: () => !this.searching, run: async (a) => { const i = FILTERS.indexOf(this.statusFilter); this.statusFilter = FILTERS[(i + 1) % FILTERS.length]; this._resetCursor(); a.notify(`项目筛选：${FILTER_LABELS[this.statusFilter]}`, 'info'); } });
    reg({ id: 'project.filter.clear', title: '清除项目搜索与筛选', keys: ['Backspace'], group: '项目', views: V, hidden: true, run: async () => { this.query = ''; this.statusFilter = 'all'; this._resetCursor(); } });
  }

  _visible() {
    this._lastList = listProjects(this.store, { status: this.statusFilter, query: this.query });
    return this._lastList;
  }

  selected() {
    const list = this._visible();
    return list[clamp(this.cursor, 0, Math.max(0, list.length - 1))] || null;
  }

  hints() {
    if (this.searching) return [['输入', '搜索项目名称/描述'], ['Enter/Esc', '结束搜索'], ['Backspace', '删除字符']];
    return [['n', '新建项目'], ['Enter', '详情'], ['e', '编辑'], ['d', '删除'], ['f', '状态筛选'], ['/', '搜索'], ['?', '帮助']];
  }

  getHelp() {
    return [
      '项目字段：名称、描述、状态（进行中/已暂停/已完成/已归档）、颜色（#RRGGBB 或颜色名，可留空）、截止日期（YYYY-MM-DD，可选）、文件入口（每行一个路径，仅登记位置）。',
      '项目详情（Enter）：↑↓ 选择条目；Enter 或 Space：里程碑/任务切换完成、笔记打开 Markdown 预览、文件入口显示路径；a 添加里程碑；e 编辑选中的里程碑；d 删除选中的里程碑或移除选中的文件入口；l 关联已有笔记；o 添加文件入口；u 解除选中任务或笔记的关联。',
      '进度 = 已完成里程碑数 / 里程碑总数（百分比取整）；任务完成数统计已关联且未删除的任务（已取消的不计入总数）。修改任务完成状态或里程碑后进度即时更新；也可在任务/习惯等视图变更后回来查看。',
      '删除项目只把项目移入回收站，不会删除关联的任务、笔记或桌面上任何文件；恢复项目后关联关系原样恢复。按 / 搜索名称与描述，f 切换状态筛选，Backspace 清除。',
    ];
  }

  toolbar() {
    const counts = projectCounts(this.store);
    return [
      ...FILTERS.map((f) => ({
        id: `project-status-${f}`, label: `${FILTER_LABELS[f]} ${counts[f] ?? 0}`, group: '筛选', active: this.statusFilter === f,
        run: () => { this.statusFilter = f; this.searching = false; this._resetCursor(); },
      })),
      { id: 'project-search', label: '搜索', group: '筛选', command: 'project.search' },
      { id: 'project-new', label: '新建项目', group: '操作', command: 'project.new' },
      { id: 'project-details', label: '详情', group: '操作', command: 'project.details' },
      { id: 'project-edit', label: '编辑', group: '操作', command: 'project.edit' },
      { id: 'project-delete', label: '删除', group: '操作', command: 'project.delete' },
    ];
  }

  wantsRawInput() { return this.searching; }

  async handleKey(key, app) {
    if (this.searching) {
      if (key === 'Escape' || key === 'Enter') { this.searching = false; this._resetCursor(); return true; }
      if (key === 'Backspace') { this.query = Array.from(this.query).slice(0, -1).join(''); this._resetCursor(); return true; }
      if (key === 'Space' || key === ' ') { this.query += ' '; this._resetCursor(); return true; }
      if (typeof key === 'string' && key.length === 1 && !/^[\x00-\x1f]$/.test(key)) { this.query += key; this._resetCursor(); return true; }
      return true;
    }
    const n = this._visible().length;
    switch (key) {
      case 'Down': if (n) this.cursor = clamp(this.cursor + 1, 0, n - 1); return true;
      case 'Up': case 'k': if (n) this.cursor = clamp(this.cursor - 1, 0, n - 1); return true;
      case 'PageDown': if (n) this.cursor = clamp(this.cursor + Math.max(3, (app ? app.rows : 30) - 14), 0, n - 1); return true;
      case 'PageUp': if (n) this.cursor = clamp(this.cursor - Math.max(3, (app ? app.rows : 30) - 14), 0, n - 1); return true;
      case 'Home': case 'g': this.cursor = 0; this.scroll = 0; return true;
      case 'End': case 'G': this.cursor = Math.max(0, n - 1); return true;
      case 'Escape': if (this.query || this.statusFilter !== 'all') { this.query = ''; this.statusFilter = 'all'; this._resetCursor(); return true; } return false;
      default: return false;
    }
  }

  openForm(app, project) {
    const editing = Boolean(project);
    app.openModal(new FormModal({
      title: editing ? '编辑项目' : '新建项目',
      width: 76,
      fields: [
        { name: 'name', label: '名称', type: 'text', value: editing ? project.name : '', required: true, placeholder: '例如：个人网站改版' },
        { name: 'description', label: '描述', type: 'textarea', value: editing ? project.description : '', placeholder: '目标、范围、备注（可选）', height: 4 },
        { name: 'status', label: '状态', type: 'select', value: editing ? project.status : 'active', options: PROJECT_STATUSES.map((s) => ({ label: `${PROJECT_STATUS_MARKS[s]} ${PROJECT_STATUS_LABELS[s]}`, value: s })) },
        { name: 'color', label: '颜色', type: 'text', value: editing ? project.color : '', placeholder: '#4a90d9 或 blue（可留空）' },
        { name: 'dueDate', label: '截止日期', type: 'text', value: editing ? (project.dueDate || '') : '', placeholder: 'YYYY-MM-DD（可选）' },
        { name: 'filePaths', label: '文件入口', type: 'textarea', value: editing ? (project.filePaths || []).join('\n') : '', placeholder: '每行一个路径（可留空）；仅登记入口，不读取文件', height: 3 },
      ],
      help: '名称必填；截止日期格式 YYYY-MM-DD 或留空；文件入口每行一个路径（最多 50 条、每条最长 500 字符）。',
      onSave: async (values) => {
        const name = values.name.trim();
        if (!name) throw validationError('项目名称不能为空');
        const status = PROJECT_STATUSES.includes(values.status) ? values.status : 'active';
        const due = values.dueDate.trim();
        if (due && !isValidDateKey(due)) throw validationError('截止日期格式应为 YYYY-MM-DD（或留空）');
        const color = values.color.trim();
        if (!colorValid(color)) throw validationError('颜色格式应为 #RRGGBB 或颜色名（如 blue），或留空');
        const lines = String(values.filePaths || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        let filePaths;
        try { filePaths = lines.length ? normalizeFilePaths(lines) : []; } catch (err) { throw new Error(err.message || String(err)); }
        try {
          if (editing) {
            updateProject(this.store, project.id, { name, description: values.description, status, color: color || '#4a90d9', dueDate: due || null, filePaths });
            app.notify(`已更新项目：${name}`, 'ok');
          } else {
            createProject(this.store, { name, description: values.description, status, color: color || '#4a90d9', dueDate: due || null, filePaths });
            app.notify(`已新建项目：${name}`, 'ok');
          }
          this._resetCursor();
        } catch (err) { throw new Error(err.message || String(err)); }
      },
    }));
  }

  openDetail(app) {
    const p = this.selected();
    if (!p) return;
    app.openModal(new ProjectDetailModal({ store: this.store, projectId: p.id, onChanged: () => { /* 列表每次渲染实时计算 */ } }));
  }

  deleteSelected(app) {
    const p = this.selected();
    if (!p) return;
    const prog = projectProgress(this.store, p.id);
    app.openModal(new ConfirmModal({
      title: '删除项目',
      message: `把项目「${p.name}」移入回收站？关联的 ${prog.tasks.total} 个任务、${this.store.list('notes').filter((n) => !n.deletedAt && n.projectId === p.id).length} 篇笔记不会被删除，磁盘上的文件也不会被改动。可在回收站恢复项目，关联关系随之恢复。`,
      confirmLabel: '移入回收站', cancelLabel: '取消', danger: true,
      onConfirm: async () => {
        try {
          deleteProject(this.store, p.id);
          app.notify(`已移入回收站：项目「${p.name}」（关联数据保留）`, 'ok');
          this._resetCursor();
        } catch (err) { app.notify(err.message || String(err), 'error'); }
      },
    }));
  }

  render(app, screen, rect) {
    const theme = app.theme;
    const counts = projectCounts(this.store);
    const list = this._visible();
    this.cursor = clamp(this.cursor, 0, Math.max(0, list.length - 1));
    const padX = rect.w >= 56 ? 2 : 1;
    const x = rect.x + padX;
    const w = Math.max(20, rect.w - padX * 2);
    // 统一页面标题带 + 状态筛选条
    let y = PageHeader(screen, { x: rect.x, y: rect.y, w: rect.w, h: 1 }, {
      theme, title: '项目', icon: theme.unicode ? '▣' : '#', meta: `共 ${list.length} 个项目`,
    });
    if (this.searching) {
      Text(screen, x, y, `搜索: ${sanitizeText(this.query)}▏  （Enter 或 Esc 结束）`, w, theme.style('inputFocus'));
    } else {
      RichText(screen, x, y, [
        [`共 ${list.length} 个项目`, 'accentAlt'],
        ...(this.query ? [[` · 搜索“${sanitizeText(this.query)}”`, 'warning']] : []),
      ], w, theme);
    }
    y += 1;
    Divider(screen, x, y, w, theme, { style: 'borderMuted' });
    y += 1;
    const listH = Math.max(1, rect.y + rect.h - y);
    if (list.length === 0) {
      const empty = this.query || this.statusFilter !== 'all'
        ? '没有匹配的项目'
        : '还没有项目';
      EmptyState(screen, { x, y, w, h: listH }, { theme, icon: theme.unicode ? '▣' : '?', title: empty });
      return;
    }
    const cur = this.cursor;
    if (cur < this.scroll) this.scroll = cur;
    if (cur >= this.scroll + listH) this.scroll = cur - listH + 1;
    this.scroll = clamp(this.scroll, 0, Math.max(0, list.length - listH));
    drawListWindow(screen, { x, y, w, h: listH }, {
      items: list, cursor: cur, scroll: this.scroll, theme,
      renderRow: (p) => {
        const prog = projectProgress(this.store, p.id);
        const mark = PROJECT_STATUS_MARKS[p.status] || '·';
        const name = sanitizeText(p.name);
        const dueText = p.dueDate ? `截止 ${p.dueDate}` : '无截止';
        return sanitizeText(`${mark} ${name}  [${PROJECT_STATUS_LABELS[p.status] || p.status}]  ${progressBar(prog.percent, 6)} ${String(prog.percent).padStart(3)}%  任务 ${prog.tasks.done}/${prog.tasks.total}（进行中 ${prog.tasks.open}） · 里程碑 ${prog.milestones.done}/${prog.milestones.total} · 笔记 ${this.store.list('notes').filter((n) => !n.deletedAt && n.projectId === p.id).length} · 文件 ${(p.filePaths || []).length}  ·  ${dueText}`);
      },
    });
  }
}

export function registerProjects(ctx) {
  const view = new ProjectsView({ store: ctx.store, bus: ctx.bus, ctx });
  ctx.registerView(view);
  return view;
}

export { PROJECT_STATUSES, PROJECT_STATUS_LABELS, PROJECT_STATUS_MARKS };
