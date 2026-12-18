// 首次运行引导：首次启动自动弹出（数据全新且未看过）；关闭后写入 meta.onboarding.done，不再自动出现；可随时从“设置 → 查看首次引导”重看。
import { modalFrame } from '../../core/tui/modals.mjs';
import { truncateToWidth } from '../../core/tui/screen.mjs';
import { Text, RichText, Divider, Badge } from '../../core/tui/components.mjs';

export function hasSeenOnboarding(store) {
  try { const m = store.find('meta', 'meta') || {}; return !!(m.onboarding && m.onboarding.done); } catch { return false; }
}

export function markOnboardingSeen(store) {
  try {
    store.transaction((tx) => {
      const cur = tx.get('meta', 'meta') || { id: 'meta' };
      tx.put('meta', { ...cur, onboarding: { done: true, seenAt: store.now().toISOString() } });
    });
  } catch { /* 记录失败不影响使用 */ }
}

const PAGES = [
  {
    title: '欢迎使用 life-os',
    lines: [
      '一个完全本地、键盘优先的个人效率终端工具。',
      '',
      '· 所有数据只保存在本机的一个数据目录中（默认在用户主目录下 ~/.life-os）',
      '· 不需要账号，不联网，不上传任何内容',
      '· 任务 / 习惯 / 计划 / 笔记 / 项目 / 文件 / 代码 / 闹钟 / 回收站 等视图通过 Tab 切换',
      '· 中文界面；所有内容可用纯键盘完成',
    ],
  },
  {
    title: '常用按键',
    lines: [
      'Tab / Shift-Tab    切换上一个 / 下一个视图',
      '↑ ↓ ← →            在当前视图内移动、展开或切换字段',
      'Enter              打开 / 确认 / 查看详情',
      'n  e  d           在当前视图内新建、编辑、删除（各视图底部会提示可用按键）',
      'Ctrl-p / ?         打开命令面板 / 查看当前可用命令（F1 也可以）',
      'Ctrl-f             全局搜索：任务、习惯、笔记、项目、文件名与文本内容',
      'Ctrl-q             退出（所有修改立即保存）',
    ],
  },
  {
    title: '开始使用',
    lines: [
      '1. 在“任务”视图按 n 新建第一个任务，Ctrl-s 保存',
      '2. 在“今日”视图查看今天的待办、打卡与计划时间块',
      '3. 在“习惯”视图按 n 建立习惯，Space 打卡',
      '4. 在“文件”视图按 a 添加一个本地工作目录作为根目录（只读浏览 + 基础编辑操作）',
      '5. 在“设置”里可切换主题（默认 / 高对比）、管理扩展、备份与导入导出',
      '',
      '提示：删除的内容会进入“回收站”，彻底删除前会再次确认。',
    ],
  },
  {
    title: '安全与隐私',
    lines: [
      '· 数据以带校验的本地存储保存，崩溃或异常退出后可自动恢复',
      '· 写入使用原子替换，保留上一版快照；结构升级前自动备份',
      '· 文件视图只能访问你主动添加的根目录，不跟随符号链接',
      '· 闹钟仅在 life-os 运行期间提醒，不会在后台常驻响铃',
      '· 本项目不会替你执行系统级修改；导出与备份也只写入你指定的路径',
      '',
      '准备好了：按 Enter 或 Esc 关闭本引导。',
    ],
  },
];

export class GuidedOnboardingModal {
  constructor({ store, onClose = null, page = 0 }) {
    this.kind = 'onboarding';
    this.store = store;
    this.page = Math.max(0, Math.min(PAGES.length - 1, page));
    this.onClose = onClose;
    this.done = false;
  }

  render(app, screen) {
    const theme = app.theme;
    const page = PAGES[this.page];
    const w = Math.min(Math.max(20, screen.cols - 10), 88);
    const lines = [];
    for (const l of page.lines) {
      if (l === '') { lines.push(''); continue; }
      // 保留原文，渲染时按内容宽度截断即可（窗口宽度足够放下主要文字）
      lines.push(l);
    }
    const h = Math.max(6, Math.min(screen.rows - 4, lines.length + 7));
    const rect = modalFrame(app, screen, { title: `首次引导（${this.page + 1}/${PAGES.length}）`, width: w, height: h });
    let y = rect.y;
    const x0 = rect.x + 2;
    const innerW = Math.max(1, rect.w - 4);
    RichText(screen, x0, y, [[theme.unicode ? '◆ ' : '# ', 'accentAlt'], [page.title, 'title']], innerW, theme);
    Badge(screen, Math.max(x0, x0 + innerW - 11), y, `${this.page + 1} / ${PAGES.length}`, theme, 'info');
    y += 1;
    Divider(screen, x0, y, innerW, theme, { style: 'borderMuted' });
    y += 1;
    for (const l of lines) {
      if (y >= rect.y + rect.h - 2) break;
      const isHeading = /^[一二三四五六七八九十0-9]+[、.]/.test(l) || /^[【\[].+[】\]]$/.test(l);
      Text(screen, x0, y, l, innerW, isHeading ? theme.style('sectionTitle') : theme.style('base'));
      y += 1;
    }
    // 进度点
    const dots = PAGES.map((_, i) => (i === this.page ? '●' : '○')).join(' ');
    const dotsY = rect.y + rect.h - 3;
    Text(screen, x0, dotsY, `页面：${dots}`, innerW, theme.style('accentAlt'));
    Text(screen, x0, rect.y + rect.h - 1, '←/→ 或 PgUp/PgDn 翻页 · Enter 下一页 · Esc 关闭（不再自动显示；可随时在设置中重看）', innerW, theme.style('muted'));
  }

  _finish(app) {
    if (this.done) return;
    this.done = true;
    markOnboardingSeen(this.store);
    app.closeModal(this);
    if (this.onClose) { try { this.onClose(this); } catch { /* ignore */ } }
  }

  async handleKey(app, key) {
    if (key === 'Escape') { this._finish(app); return; }
    if (key === 'Right' || key === 'ArrowRight' || key === 'PageDown' || key === 'l') {
      if (this.page < PAGES.length - 1) this.page += 1; else this._finish(app);
      return;
    }
    if (key === 'Left' || key === 'ArrowLeft' || key === 'PageUp' || key === 'h') {
      if (this.page > 0) this.page -= 1;
      return;
    }
    if (key === 'Enter' || key === 'Space' || key === ' ') {
      if (this.page < PAGES.length - 1) this.page += 1; else this._finish(app);
      return;
    }
  }
}

export function maybeShowOnboarding(app, { config = null, auto = true } = {}) {
  if (auto === false) return false;
  const store = app.store;
  if (hasSeenOnboarding(store)) return false;
  // 只要用户还没有关过引导，就在首次启动时显示；config.firstRun 显式为 false 时跳过
  if (config && config.firstRun === false) return false;
  app.openModal(new GuidedOnboardingModal({ store }));
  return true;
}

export { PAGES as ONBOARDING_PAGES };
