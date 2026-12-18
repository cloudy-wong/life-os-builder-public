// 设置视图：外观（主题/Unicode/彩色）、默认视图、扩展管理、备份恢复、导入导出、首次引导入口。
import path from 'node:path';
import { FormModal, ConfirmModal, ListPickerModal, InfoModal } from '../../core/tui/modals.mjs';
import { drawListWindow, ensureVisible, clamp } from '../../core/tui/widgets.mjs';
import { truncateToWidth } from '../../core/tui/screen.mjs';
import { PageHeader, RichText, Divider, Text } from '../../core/tui/components.mjs';
import { THEME_LABELS, THEME_NAMES } from '../../core/tui/theme.mjs';
import { createBackup, listBackups, restoreBackup, exportJson, importJson, exportMarkdown } from '../../core/storage/backup.mjs';
import { listTrash } from '../../core/storage/trash.mjs';

const ONBOARDING_META_ID = 'onboarding';
const EXT_ID_RE = /^[a-z0-9][a-z0-9._-]*$/i;

function fmtSize(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / 1024 / 1024).toFixed(1)} MB`;
}

export class SettingsView {
  constructor({ store, bus, ctx = null }) {
    this.id = 'settings';
    this.title = '设置';
    this.store = store;
    this.bus = bus;
    this.ctx = ctx;
    this.cursor = 0;
    this.scroll = 0;
    this._unregs = [];
    this.message = '';
  }

  activate(app) {
    if (this._unregs.length === 0) this._registerCommands(app);
  }

  reload() {}
  deactivate() {}

  _host() { return (this.ctx && this.ctx.app && this.ctx.app.extHost) || null; }

  _rows(app) {
    const s = this.store.settings();
    const host = this._host();
    let exts = [];
    try { exts = host ? host.list() : []; } catch { exts = []; }
    const enabledExts = exts.filter((e) => e.enabled).length;
    const backups = listBackups(this.store);
    const trashCount = listTrash(this.store).length;
    const viewTitle = (id) => (app && app.views && app.views.get(id) ? app.views.get(id).title : id);
    const defView = s.defaultView && app && app.views && app.views.has(s.defaultView) ? viewTitle(s.defaultView) : '上次停留的视图';
    return [
      { id: 'theme', label: '主题', value: `${THEME_LABELS[s.theme] || s.theme}（可选：${THEME_NAMES.map((n) => THEME_LABELS[n]).join(' / ')}）`, command: 'settings.theme.pick', args: null },
      { id: 'unicode', label: 'Unicode 边框与图标', value: s.unicode === false ? '关闭（ASCII 兼容）' : '开启', command: 'settings.unicode.toggle', args: null },
      { id: 'color', label: '彩色输出', value: s.color === false ? '关闭（单色）' : '开启', command: 'settings.color.toggle', args: null },
      { id: 'defaultView', label: '启动时默认视图', value: defView, command: 'settings.defaultView', args: null },
      { id: 'extensions', label: '扩展管理', value: exts.length ? `${enabledExts} 个已启用 / 共 ${exts.length} 个` : '未发现扩展（extensions/ 目录为空）', command: 'settings.ext.manage', args: null },
      { id: 'backup.create', label: '立即创建备份', value: `已有 ${backups.length} 份备份（含导出与迁移前快照）`, command: 'settings.backup.create', args: null },
      { id: 'backup.restore', label: '从备份恢复…', value: '恢复前会自动创建一份安全备份；恢复后应用会刷新', command: 'settings.backup.restore', args: null },
      { id: 'export.json', label: '导出为 JSON 文件…', value: '完整数据（含校验和）', command: 'settings.export.json', args: null },
      { id: 'import.json', label: '从 JSON 文件导入…', value: '合并导入或覆盖导入（覆盖前自动备份）', command: 'settings.import.json', args: null },
      { id: 'export.md', label: '导出为 Markdown 目录…', value: '按任务/笔记/计划/习惯/项目分文件', command: 'settings.export.md', args: null },
      { id: 'trash', label: '回收站', value: `${trashCount} 项待处理`, command: 'settings.trash', args: null },
      { id: 'onboarding', label: '查看首次引导', value: '重新查看入门导览', command: 'settings.onboarding', args: null },
      { id: 'about', label: '数据位置与版本', value: this.store.home, command: 'settings.about', args: null },
    ];
  }

  _registerCommands(app) {
    const bus = this.bus || app.bus;
    const reg = (def) => this._unregs.push(bus.register(def));
    const V = ['settings'];
    const regCmd = (id, title, opts) => reg({ id, title, keys: [], group: '设置', views: V, ...opts });
    regCmd('settings.theme.pick', '切换主题', {
      keys: ['t'], description: '在五套主题间循环切换（与 Ctrl-t 等效，会持久化设置）',
      run: async (a) => { await a.toggleTheme(); a.notify(`主题：${THEME_LABELS[this.store.settings().theme] || this.store.settings().theme}`, 'ok'); },
    });
    regCmd('settings.unicode.toggle', '切换 Unicode 边框与图标', {
      keys: ['u'], description: '关闭后使用 ASCII 边框与图标，适合不支持的终端字体',
      run: async (a) => {
        const cur = this.store.settings();
        const next = cur.unicode === false;
        this.store.updateSettings({ unicode: next });
        a.unicode = next;
        a.notify(`Unicode 边框与图标已${next ? '开启' : '关闭'}`, 'ok');
        a.dirty = true;
      },
    });
    regCmd('settings.color.toggle', '切换彩色输出', {
      keys: ['c'], description: '关闭后所有界面使用单色（仍可依靠文本前缀区分状态）',
      run: async (a) => {
        const cur = this.store.settings();
        const next = cur.color === false;
        this.store.updateSettings({ color: next });
        a.color = next;
        if (typeof a._applyTheme === 'function') a._applyTheme();
        a.notify(`彩色输出已${next ? '开启' : '关闭'}`, 'ok');
        a.dirty = true;
      },
    });
    regCmd('settings.defaultView', '设置启动时默认视图', {
      keys: ['v'], description: '选择应用启动后首先显示的视图',
      run: async (a) => {
        const items = [{ label: '上次停留的视图（默认）', value: '', hint: '记住退出时的视图' }];
        for (const v of a.views.values()) {
          if (v.id === 'settings' && false) continue;
          items.push({ label: v.title, value: v.id, hint: `视图：${v.id}` });
        }
        a.openModal(new ListPickerModal({
          title: '启动时默认视图', items,
          onSelect: (value) => {
            this.store.updateSettings({ defaultView: value || null });
            a.notify(`启动默认视图已设为：${value ? (a.views.get(value)?.title || value) : '上次停留的视图'}`, 'ok');
          },
        }));
      },
    });
    regCmd('settings.ext.manage', '扩展管理', {
      keys: ['x'], description: '查看已发现的扩展并启用/停用（启用会立即加载；停用会立即卸载）',
      run: async (a) => this.openExtensions(a),
    });
    regCmd('settings.backup.create', '立即创建备份', {
      keys: ['b'], description: '在数据目录 backups/ 下创建带校验和的完整备份',
      run: async (a) => {
        a.openModal(new FormModal({
          title: '创建备份', width: 62, submitLabel: '创建备份',
          fields: [{ name: 'label', label: '备份标签（可选）', type: 'text', value: '', placeholder: '例如：整理前' }],
          onSave: async (v) => {
            try {
              const r = createBackup(this.store, { label: String(v.label || '').trim() });
              a.notify(`已创建备份：${r.name}（${fmtSize(r.bytes)}）→ ${r.path}`, 'ok');
            } catch (err) { a.showError(err); }
          },
        }));
      },
    });
    regCmd('settings.backup.restore', '从备份恢复…', {
      keys: ['R'], description: '列出可用的备份/导出/快照并恢复；恢复前自动创建安全备份',
      run: async (a) => {
        let backups;
        try { backups = listBackups(this.store); } catch (err) { a.showError(err); return; }
        if (backups.length === 0) { a.notify('还没有任何备份。请先“立即创建备份”。', 'info'); return; }
        const items = backups.map((b) => ({
          label: `${b.name}`,
          value: b.name,
          hint: `${b.valid ? '有效' : '无效'}${b.kind ? ` · ${b.kind}` : ''} · ${fmtSize(b.size)} · ${b.mtime ? String(b.mtime).slice(0, 19).replace('T', ' ') : ''}`,
        }));
        a.openModal(new ListPickerModal({
          title: '选择要恢复的备份', items, height: 16,
          onSelect: (name) => {
            const meta = backups.find((b) => b.name === name);
            if (meta && meta.valid === false) { a.notify(`该备份无效，无法恢复：${meta.error || '校验失败'}`, 'error'); return; }
            a.openModal(new ConfirmModal({
              title: '从备份恢复', danger: true, confirmLabel: '恢复', cancelLabel: '取消',
              message: `用备份 ${name} 覆盖当前全部数据？\n\n· 恢复前会自动先创建一份安全备份（backup-...）\n· 恢复后当前数据将被替换为备份中的内容\n· 若备份来自旧版本，会自动执行数据迁移\n\n此操作不可撤销，但可通过刚创建的安全备份回退。`,
              onConfirm: async () => {
                try {
                  const r = restoreBackup(this.store, name);
                  if (typeof a._applyTheme === 'function') a._applyTheme();
                  a.refreshAll();
                  a.notify(`已从备份恢复：${name}（数据版本 ${r.revision}，安全备份 ${r.backupCreated || '无'}）`, 'ok');
                } catch (err) { a.showError(err); }
              },
            }));
          },
        }));
      },
    });
    regCmd('settings.export.json', '导出为 JSON 文件', {
      keys: ['E'], description: '导出完整数据到指定 JSON 文件（含格式标识与校验和）',
      run: async (a) => {
        a.openModal(new FormModal({
          title: '导出为 JSON', width: 68, submitLabel: '导出',
          fields: [{ name: 'file', label: '目标文件路径（绝对路径，或相对当前工作目录）', type: 'text', required: true, value: 'life-os-export.json' }],
          onSave: async (v) => {
            try {
              const target = path.resolve(String(v.file || '').trim());
              const r = exportJson(this.store, target);
              a.notify(`已导出到：${r.path}（${fmtSize(r.bytes)}，校验和 ${String(r.checksum).slice(0, 12)}…）`, 'ok');
            } catch (err) { a.showError(err); }
          },
        }));
      },
    });
    regCmd('settings.import.json', '从 JSON 文件导入', {
      keys: ['I'], description: '从导出的 JSON 文件导入：合并（保留现有记录，同 id 以导入为准）或替换（覆盖前自动备份）',
      run: async (a) => {
        a.openModal(new FormModal({
          title: '从 JSON 导入', width: 70, submitLabel: '导入',
          fields: [
            { name: 'file', label: '源 JSON 文件路径（绝对路径，或相对当前工作目录）', type: 'text', required: true, value: '' },
            { name: 'mode', label: '导入方式', type: 'select', value: 'merge', options: [{ label: '合并导入（保留现有记录，同 id 以文件为准）', value: 'merge' }, { label: '覆盖导入（用文件内容替换全部数据；先自动备份）', value: 'replace' }] },
          ],
          help: '导入前会校验文件格式与校验和；任何校验失败都不会修改现有数据。',
          onSave: async (v) => {
            try {
              const file = path.resolve(String(v.file || '').trim());
              const mode = v.mode === 'replace' ? 'replace' : 'merge';
              if (mode === 'replace') {
                a.openModal(new ConfirmModal({
                  title: '确认覆盖导入', danger: true, confirmLabel: '覆盖导入', cancelLabel: '取消',
                  message: `用 ${file} 覆盖当前全部数据？\n导入前会自动创建一份安全备份。`,
                  onConfirm: async () => { this._doImport(a, file, mode); },
                }));
                return;
              }
              this._doImport(a, file, mode);
            } catch (err) { a.showError(err); }
          },
        }));
      },
    });
    regCmd('settings.export.md', '导出为 Markdown 目录', {
      keys: ['M'], description: '按任务、笔记、计划、习惯、项目等生成 Markdown 文件目录',
      run: async (a) => {
        a.openModal(new FormModal({
          title: '导出为 Markdown', width: 68, submitLabel: '导出',
          fields: [{ name: 'dir', label: '目标目录（不存在会自动创建）', type: 'text', required: true, value: 'life-os-export' }],
          onSave: async (v) => {
            try {
              const dir = path.resolve(String(v.dir || '').trim());
              const r = exportMarkdown(this.store, dir);
              const n = r && Array.isArray(r.files) ? r.files.length : (r && r.count) || 0;
              a.notify(`已导出 Markdown 到：${r.dir || dir}${n ? `（${n} 个文件）` : ''}`, 'ok');
            } catch (err) { a.showError(err); }
          },
        }));
      },
    });
    regCmd('settings.trash', '打开回收站', {
      keys: [], enabled: () => a.views.has('trash'),
      run: async (a) => { await a.activateView('trash'); },
    });
    regCmd('settings.onboarding', '查看首次引导', {
      keys: [], description: '重新打开入门导览（不会重置已看过的标记，但会再次显示指南）',
      run: async (a) => { await this.ctx.openOnboarding?.(a, { manual: true }); },
    });
    regCmd('settings.about', '数据位置与版本', {
      keys: [], description: '显示数据目录、配置目录、存储版本与记录数量',
      run: async (a) => {
        const s = this.store.settings();
        const doc = this.store.exportDocument();
        const counts = Object.entries(doc.collections || {}).map(([k, v]) => `${k}：${Array.isArray(v) ? v.length : 0}`).join('\n');
        a.openModal(new InfoModal({
          title: '数据位置与版本', width: 74,
          lines: [
            `应用：life-os v${(doc.collections.meta.find((m) => m.id === 'meta') || {}).appVersion || '?'}`,
            `数据目录：${this.store.home}`,
            `存储结构版本：schemaVersion ${doc.schemaVersion}（当前程序 ${this.store.schemaVersion ?? ''}）`,
            `记录总数：${Object.values(doc.collections || {}).reduce((n, v) => n + (Array.isArray(v) ? v.length : 0), 0)}`,
            '', '集合记录数：', ...counts.split('\n').map((l) => `  ${l}`),
            '',
            '所有数据仅保存在本机，不会上传到网络。',
          ],
        }));
      },
    });
    regCmd('settings.extension.dirs', '扩展目录', {
      keys: [], hidden: true,
      run: async (a) => {
        const host = this._host();
        const dirs = host ? host.dirs : [];
        a.openModal(new InfoModal({ title: '扩展搜索目录', width: 78, lines: dirs.length ? ['扩展从以下目录发现（子目录内需有 extension.json）：', ...dirs.map((d) => `  ${d}`)] : ['没有配置扩展目录。'] }));
      },
    });
  }

  _doImport(a, file, mode) {
    try {
      const r = importJson(this.store, file, { mode });
      if (typeof a._applyTheme === 'function') a._applyTheme();
      a.refreshAll();
      const cx = r && r.counts ? `；当前共 ${Object.values(r.counts).reduce((n, v) => n + (Number(v) || 0), 0)} 条记录` : '';
      a.notify(`已${mode === 'replace' ? '覆盖' : '合并'}导入：${file}${r && r.backupCreated ? `（已先备份 ${r.backupCreated}）` : ''}${cx}`, 'ok');
    } catch (err) { a.showError(err); }
  }

  openExtensions(a) {
    const host = this._host();
    if (!host) { a.notify('扩展宿主尚未初始化', 'warn'); return; }
    try { host.discover(); } catch (err) { a.showError(err); return; }
    const all = host.list();
    if (all.length === 0) {
      a.openModal(new InfoModal({
        title: '扩展管理', width: 72,
        lines: [
          '没有发现任何扩展。',
          '',
          '扩展搜索目录：', ...host.dirs.map((d) => `  ${d}`),
          '',
          '内置示例扩展位于项目的 extensions/example-hello，默认未启用；',
          '可在“设置 → 扩展管理”中查看并启用（如果该目录存在）。',
          '第三方扩展同理由 extension.json + index.mjs 组成，启用后立即加载其命令、视图与数据迁移。',
        ],
      }));
      return;
    }
    const items = all.map((e) => ({
      label: `${e.enabled ? '[已启用]' : '[未启用]'} ${e.name || e.id} v${e.version || '?'}`,
      value: e.id,
      hint: `${e.description || e.manifest?.description || ''}`,
    }));
    a.openModal(new ListPickerModal({
      title: '扩展管理（Enter 启用/停用）', items, height: 14,
      onSelect: async (id) => {
        const cur = all.find((e) => e.id === id);
        if (!cur) return;
        try {
          if (cur.enabled) {
            await host.disable(id, { persist: true });
          } else {
            await host.enable(id, { persist: true });
            try { host.runDataMigrations(); } catch (err) { a.notify(`扩展数据迁移失败：${err && err.message ? err.message : err}`, 'error'); }
            const rec = host.list().find((e) => e.id === id);
            if (!(rec && rec.enabled)) a.notify(`启用扩展失败：${id}${rec && rec.error ? `：${rec.error}` : ''}`, 'error');
            else if (rec.error) a.notify(`扩展已启用但激活时出现错误：${rec.error}`, 'warn');
          }
        } catch (err) { a.showError(err); }
        a.refreshAll();
      },
    }));
  }

  hints() {
    return [['Enter', '执行'], ['t', '主题'], ['u', 'Unicode'], ['c', '彩色'], ['v', '默认视图'], ['x', '扩展'], ['b', '备份'], ['R', '恢复'], ['?', '帮助']];
  }

  getHelp() {
    return [
      '设置会立即保存到数据目录中的 settings 记录（与 config 文件中的可覆盖项相互配合）。',
      '主题：默认 / 高对比（高对比同时使用不同前缀符号，不只依赖颜色）；Unicode 关闭时使用 ASCII 边框。',
      '备份/导出/导入均为本机文件操作；恢复与覆盖导入会先自动备份当前数据。',
      '扩展：内置扩展默认全部停用；启用后立即加载其命令、视图和一次性的数据迁移，停用后立即卸载。',
    ];
  }

  async handleKey(key, app) {
    const rows = this._rows(app);
    if (key === 'Down' || key === 'ArrowDown' || key === 'j') { this.cursor = clamp(this.cursor + 1, 0, rows.length - 1); return true; }
    if (key === 'Up' || key === 'ArrowUp' || key === 'k') { this.cursor = clamp(this.cursor - 1, 0, rows.length - 1); return true; }
    if (key === 'Home') { this.cursor = 0; return true; }
    if (key === 'End') { this.cursor = rows.length - 1; return true; }
    if (key === 'Enter') {
      const row = rows[this.cursor];
      if (row) { await app.runCommand(row.command, row.args); }
      return true;
    }
    return false;
  }

  render(app, screen, rect) {
    const theme = app.theme;
    const rows = this._rows(app);
    this.cursor = clamp(this.cursor, 0, rows.length - 1);
    const padX = rect.w >= 56 ? 2 : 1;
    const x0 = rect.x + padX;
    const w0 = Math.max(4, rect.w - padX * 2);
    let y = PageHeader(screen, { x: rect.x, y: rect.y, w: rect.w, h: 1 }, {
      theme, icon: theme.unicode ? '⚙' : '#', title: '设置 · 外观、数据与扩展', meta: '本机保存 · 立即生效',
    });
    RichText(screen, x0, y, [['所有改动立即保存，数据仅保存在本机。', 'muted']], w0, theme);
    y += 2;
    Divider(screen, x0, y - 1, w0, theme, { style: 'borderMuted' });
    const listRect = { x: x0, y, w: w0, h: Math.max(1, rect.y + rect.h - y - 2) };
    drawListWindow(screen, listRect, {
      items: rows, cursor: this.cursor, scroll: this.scroll, theme,
      renderRow: (r) => `${r.label}：${r.value}`,
      emptyText: '（无设置项）',
    });
    this.scroll = ensureVisible(this.cursor, this.scroll, listRect.h, rows.length);
    Text(screen, x0, rect.y + rect.h - 1, `数据目录：${this.store.home}`, w0, theme.style('muted'));
  }
}

export function registerSettings(ctx) {
  const view = new SettingsView({ store: ctx.store, bus: ctx.bus, ctx });
  ctx.registerView(view);
  return view;
}

export { ONBOARDING_META_ID, EXT_ID_RE };
