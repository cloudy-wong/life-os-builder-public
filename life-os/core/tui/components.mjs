// 统一 TUI 设计系统组件层。
// 所有视图只组合这里的组件：Layout（TitleBar/TopMenu/HintBar/StatusBar/PageHeader/SectionHeader）
// 与内容原语（Panel/Text/RichText/Badge/Metric/EmptyState/ScrollList/ButtonHint）。
// 颜色全部来自 theme 的语义角色，尺寸来自传入的 rect，组件内部不写死业务配色或屏幕宽度。
import { truncateToWidth, stringWidth } from './screen.mjs';
import { centeredRect } from './layout.mjs';

export function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

/** 计算滚动起点，保证 cursor 在 [scroll, scroll+height) 内。 */
export function ensureVisible(cursor, scroll, height, count = Infinity) {
  const h = Math.max(1, height);
  let s = scroll;
  const total = Number.isFinite(count) ? count : Infinity;
  if (cursor < s) s = cursor;
  if (cursor >= s + h) s = cursor - h + 1;
  const maxScroll = Math.max(0, total - h);
  s = clamp(s, 0, Number.isFinite(maxScroll) ? maxScroll : Number.MAX_SAFE_INTEGER);
  if (s < 0) s = 0;
  return s;
}

export function role(theme, name) {
  return theme && typeof theme.style === 'function' ? theme.style(name) : {};
}

/** 角色名或样式对象都接受；未指定时回落到 base。 */
export function styleOf(theme, style) {
  if (!style) return role(theme, 'base');
  return typeof style === 'string' ? role(theme, style) : style;
}

/** 单行文本原语：自动截断到 maxWidth，永不越界。 */
export function Text(screen, x, y, text, maxWidth, style) {
  if (!screen || y < 0 || y >= screen.rows || x >= screen.cols) return 0;
  const limit = Math.max(0, Math.min(maxWidth ?? (screen.cols - x), screen.cols - x));
  const s = truncateToWidth(String(text ?? ''), limit, '…');
  if (!s || limit <= 0) return 0;
  screen.put(x, y, s, limit, style || {});
  return stringWidth(s);
}

/**
 * 富文本行：把若干带角色的片段拼成一行，逐段着色且统一按剩余宽度截断。
 * segments: string | [text, role] | { text, style }。
 */
export function RichText(screen, x, y, segments, maxWidth, theme, baseStyle = null) {
  if (!screen || y < 0 || y >= screen.rows) return 0;
  const limit = Math.max(0, Math.min(maxWidth ?? (screen.cols - x), screen.cols - x));
  let cx = x;
  for (const seg of segments || []) {
    if (cx - x >= limit) break;
    let text = '';
    let styleName = null;
    if (typeof seg === 'string') {
      text = seg;
    } else if (Array.isArray(seg)) {
      text = String(seg[0] ?? '');
      styleName = seg[1] ?? null;
    } else if (seg && typeof seg === 'object') {
      text = String(seg.text ?? seg.label ?? '');
      styleName = seg.style ?? seg.role ?? null;
    }
    text = String(text ?? '');
    let style = styleOf(theme, styleName || 'base');
    if (baseStyle) style = { ...baseStyle, ...style };
    const remain = limit - (cx - x);
    const piece = truncateToWidth(text, remain, '…');
    if (!piece) continue;
    screen.put(cx, y, piece, remain, style);
    const w = stringWidth(piece);
    cx += w;
    if (w >= remain) break;
  }
  return cx - x;
}

export function Divider(screen, x, y, width, theme, { char = null, style = 'borderMuted' } = {}) {
  if (!screen || y < 0 || y >= screen.rows) return;
  const w = clamp(Math.floor(width), 0, screen.cols - x);
  if (w <= 0) return;
  const ch = char ?? (theme && theme.unicode ? '─' : '-');
  const line = (theme && theme.unicode) ? ch.repeat(w) : ch.slice(0, 1).repeat(w);
  screen.put(x, y, line, w, role(theme, style));
}

/** 徽标：有色底 + 短文字，文字本身承载语义（不以颜色为唯一信号）。 */
export function Badge(screen, x, y, label, theme, tone = 'accent') {
  const map = {
    accent: 'badge', info: 'badgeInfo', success: 'badgeSuccess', warn: 'badgeWarn', warning: 'badgeWarn',
    danger: 'badgeDanger', alt: 'badgeAlt', neutral: 'badgeNeutral',
  };
  const s = ` ${label} `;
  if (!screen || x + stringWidth(s) > screen.cols) return 0;
  const style = role(theme, map[tone] || tone);
  screen.put(x, y, s, stringWidth(s), style);
  return stringWidth(s);
}

/** 面板：填充表面色、边框与标题；返回内部内容矩形。 */
export function Panel(screen, rect, { theme, title = '', tone = 'surface', border = 'border', padding = 1 } = {}) {
  const r = { x: Math.max(0, rect.x), y: Math.max(0, rect.y), w: Math.max(0, rect.w), h: Math.max(0, rect.h) };
  if (r.w < 2 || r.h < 2) return { x: r.x, y: r.y, w: Math.max(1, r.w), h: Math.max(1, r.h) };
  screen.fill(r.x, r.y, r.w, r.h, ' ', role(theme, tone));
  screen.box(r.x, r.y, r.w, r.h, { style: role(theme, border), titleStyle: role(theme, 'modalTitle') });
  if (title) Text(screen, r.x + 2, r.y, truncateToWidth(` ${title} `, Math.max(1, r.w - 4)), r.w - 4, role(theme, 'modalTitle'));
  const p = Math.max(0, Math.min(padding, Math.floor((r.w - 2) / 2)));
  return { x: r.x + 1 + p, y: r.y + 1, w: Math.max(0, r.w - 2 - p * 2), h: Math.max(0, r.h - 2) };
}

export function ModalShell(screen, parent, { theme, title = '', width = 60, height = 10, danger = false } = {}) {
  const maxW = Math.max(4, parent.w - 2);
  const maxH = Math.max(4, parent.h - 1);
  const r = centeredRect(parent, clamp(width, Math.min(20, maxW), maxW), clamp(height, Math.min(4, maxH), maxH));
  screen.fill(r.x, r.y, r.w, r.h, ' ', role(theme, 'surfaceRaised'));
  screen.box(r.x, r.y, r.w, r.h, { style: role(theme, danger ? 'danger' : 'borderFocus'), titleStyle: role(theme, 'modalTitle') });
  if (title) {
    // 标题挂在边框上：清除拐角后的边框字符，用标题徽标式前景替代。
    Text(screen, r.x + 2, r.y, truncateToWidth(` ${title} `, Math.max(0, r.w - 4)), Math.max(0, r.w - 4), role(theme, 'modalTitle'));
  }
  return { x: r.x + 1, y: r.y + 1, w: r.w - 2, h: r.h - 2 };
}

/** 滚动列表：矩形驱动，选中行整行高亮并用箭头前缀（不依赖颜色）。 */
export function ScrollList(screen, rect, { items = [], cursor = 0, scroll = 0, theme, renderRow, emptyText = '（空）', selectedStyle = 'selected', rowTone = null } = {}) {
  const { x, y, w, h } = rect;
  screen.erase(x, y, w, h);
  if (!items.length) {
    EmptyState(screen, rect, { theme, text: emptyText });
    return scroll;
  }
  const s = ensureVisible(clamp(cursor, 0, items.length - 1), scroll, h, items.length);
  for (let i = 0; i < h; i += 1) {
    const idx = s + i;
    if (idx >= items.length) break;
    const selected = idx === cursor;
    const baseStyle = selected ? role(theme, selectedStyle) : role(theme, rowTone && idx % 2 === 1 ? 'surface' : 'base');
    const marker = selected ? (theme.symbols ? theme.symbols.selected : '>') : ' ';
    if (selected) screen.fill(x, y + i, w, 1, ' ', baseStyle);
    screen.put(x, y + i, `${marker} `, 2, baseStyle);
    const text = typeof renderRow === 'function' ? renderRow(items[idx], idx, selected) : String(items[idx] ?? '');
    Text(screen, x + 2, y + i, text, Math.max(0, w - 2), baseStyle);
  }
  return s;
}

/** 空状态：图标/标题/提示，纵向居中在给定矩形内，保证不越界。 */
export function EmptyState(screen, rect, { theme, icon = '◇', title = '', text = '', hint = '' } = {}) {
  const { x, y, w, h } = rect;
  if (h <= 0) return;
  const lines = [];
  if (title) lines.push([`${icon ? `${icon} ` : ''}${title}`, 'sectionTitle']);
  if (text) lines.push([text, 'muted']);
  if (hint) lines.push([hint, 'muted']);
  if (!lines.length) return;
  const start = y + Math.max(0, Math.floor((h - lines.length) / 2));
  for (let i = 0; i < lines.length && i < h; i += 1) {
    const [t, r] = lines[i];
    const safe = truncateToWidth(t, w > 4 ? w - 2 : w);
    const tx = x + (w > stringWidth(safe) ? Math.floor((w - stringWidth(safe)) / 2) : 0);
    Text(screen, tx, start + i, safe, w, role(theme, r));
  }
}

export function ButtonHint(screen, x, y, { key, label, theme, maxWidth }) {
  const k = String(key ?? '');
  const l = ` ${label ?? ''}`;
  const total = stringWidth(k) + stringWidth(l);
  if (total > maxWidth || x + total > screen.cols) return 0;
  screen.put(x, y, k, stringWidth(k), role(theme, 'key'));
  screen.put(x + stringWidth(k), y, l, stringWidth(l), role(theme, 'muted'));
  return total;
}

/** 顶栏：品牌/配置名 + 当前视图/主题/版本。 */
export function TitleBar(screen, layout, { theme, brand = 'life-os', profile = '', right = '' } = {}) {
  const row = layout.title.y;
  const gutter = layout.gutter ?? 1;
  screen.fill(0, row, layout.cols, 1, ' ', role(theme, 'header'));
  const left = [
    ['◆ ', 'heroAlt'], ['life-os', 'hero'], [`  ·  ${profile}`, 'heroMeta'],
  ];
  const rightW = Math.min(stringWidth(right), Math.max(0, Math.floor(layout.cols * 0.55)));
  const rightX = layout.cols - rightW - gutter;
  const leftW = Math.max(1, rightW ? rightX - gutter - 1 : layout.cols - gutter * 2);
  RichText(screen, gutter, row, left, leftW, theme);
  if (right && (rightW > 0)) Text(screen, rightX, row, right, rightW, role(theme, 'heroMeta'));
}

/**
 * 顶部标签栏：编号 + 标题。空间不足时不换行、不硬截断到看不见当前项：
 * 显示一个包含 active 的滑动窗口，并用 ‹ › 指示两侧还有未显示的菜单。
 */
export function TopMenu(screen, layout, tabs, activeIndex, theme) {
  const row = layout.menu.y;
  const cols = layout.cols;
  const gutter = layout.gutter ?? 1;
  screen.fill(0, row, cols, 1, ' ', role(theme, 'surface'));
  const build = (compact) => tabs.map((t, i) => {
    const active = i === activeIndex;
    const key = t.key ? `${t.key} ` : '';
    const body = `${key}${t.title}`;
    const text = active ? `[${body}]` : compact ? body : ` ${body} `;
    return { ...t, active, text, width: stringWidth(text) };
  });
  let labels = build(false);
  if (!labels.length) return;
  const sep = 1;
  const sumWidth = (list) => list.reduce((sum, l) => sum + l.width, 0) + sep * (list.length - 1);
  let total = sumWidth(labels);
  const available = cols - gutter * 2;
  if (total > available) { labels = build(true); total = sumWidth(labels); }
  if (total <= available) {
    let x = gutter;
    for (const l of labels) {
      Text(screen, x, row, l.text, l.width, role(theme, l.active ? 'tabActive' : 'tab'));
      x += l.width + sep;
    }
    return;
  }
  // 预留左右指示符各 1 列；在剩余预算内找出包含 active 的最大连续窗口。
  const budget = Math.max(1, available - 2);
  const active = clamp(activeIndex, 0, labels.length - 1);
  let start = Math.max(0, Math.min(active, labels.length - 1));
  let end = start;
  let used = labels[start].width;
  // 先向前填满，再向后扩展；若 active 右侧空间多而左侧空着，会优先保留 active 前后的上下文。
  const fits = (s, e) => {
    let sum = 0;
    for (let i = s; i <= e; i += 1) sum += labels[i].width + (i > s ? sep : 0);
    return sum <= budget;
  };
  // 初始锚点：让 active 出现在窗口前 1/3 附近，便于看到后续菜单。
  start = Math.min(active, Math.max(0, labels.length - 1));
  end = start;
  while (end + 1 < labels.length && fits(start, end + 1)) end += 1;
  while (start > 0 && fits(start - 1, end)) start -= 1;
  // 如果后方还有空余，再向前移动窗口以显示更多后续项并保持 active 可见。
  while (end + 1 < labels.length && start < active && fits(start + 1, end + 1)) { start += 1; end += 1; }
  const leftHidden = start > 0;
  const rightHidden = end < labels.length - 1;
  if (leftHidden) Text(screen, gutter - 1, row, '‹', 1, role(theme, 'accentAlt'));
  if (rightHidden) Text(screen, cols - gutter, row, '›', 1, role(theme, 'accentAlt'));
  let x = gutter + (leftHidden ? 1 : 0);
  for (let i = start; i <= end; i += 1) {
    const l = labels[i];
    if (x + l.width > cols - gutter - (rightHidden ? 1 : 0)) break;
    Text(screen, x, row, l.text, l.width, role(theme, l.active ? 'tabActive' : 'tab'));
    x += l.width + sep;
  }
}

export function StatusBar(screen, layout, { left = '', right = '', level = 'info', theme }) {
  const row = layout.status.y;
  const gutter = layout.gutter ?? 1;
  const base = role(theme, 'statusBar');
  screen.fill(0, row, layout.cols, 1, ' ', base);
  const tone = level === 'error' ? 'statusError' : level === 'warn' ? 'statusWarn' : level === 'ok' ? 'statusInfo' : 'statusBar';
  const msgStyle = role(theme, tone);
  const rightW = layout.minimal ? 0 : Math.min(stringWidth(right), Math.floor(layout.cols * 0.42));
  const leftW = Math.max(4, layout.cols - rightW - gutter * 2 - (rightW ? 2 : 0));
  Text(screen, gutter, row, left, leftW, msgStyle);
  if (right && !layout.minimal) {
    Text(screen, layout.cols - rightW - gutter, row, right, rightW, base);
  }
}

export function HintBar(screen, layout, hints, theme) {
  if (!layout.hint) return;
  const row = layout.hint.y;
  const gutter = layout.gutter ?? 1;
  screen.fill(0, row, layout.cols, 1, ' ', role(theme, 'surface'));
  let x = gutter;
  for (let i = 0; i < hints.length; i += 1) {
    const [key, label] = hints[i];
    const used = ButtonHint(screen, x, row, { key, label, theme, maxWidth: layout.cols - gutter - x });
    if (!used) break;
    x += used + 1;
    if (i < hints.length - 1 && x + 1 < layout.cols - gutter) {
      Text(screen, x, row, theme.unicode ? '│' : '|', 1, role(theme, 'borderMuted'));
      x += 2;
    }
  }
}

/**
 * 页面标题带：统一“图标 + 标题 + 徽标 + 右侧元信息”的层级，返回主体起始行。
 * 只占用一行，保持 80x24 下内容空间；宽度按 rect 自适应。
 */
export function PageHeader(screen, rect, { theme, title = '', icon = '◆', badge = '', meta = '', subtitle = '' } = {}) {
  if (!rect || rect.w <= 0 || rect.h <= 0) return rect ? rect.y : 0;
  const y = rect.y;
  // 页面标题带与一级菜单、二级工具栏、底栏共用同一条左右安全边线；
  // 只在页面级矩形上做内缩，模态框内部的标题仍贴合自己的容器。
  const fullPage = rect.x === 0 && rect.w >= screen.cols;
  const gutter = fullPage ? (screen.cols >= 84 ? 2 : 1) : 0;
  const x = rect.x + gutter;
  const w = Math.min(rect.w - gutter * 2, screen.cols - x - gutter);
  if (w >= 1) screen.put(x, y, '▌', 1, role(theme, 'accentAlt'));
  const badgeText = badge ? ` ${badge} ` : '';
  const badgeW = stringWidth(badgeText);
  const metaW = Math.min(stringWidth(meta), Math.max(0, Math.floor(w * 0.42)));
  const titleRaw = `${icon ? `${icon} ` : ''}${title}`;
  const titleX = x + 2;
  const padRight = fullPage ? 0 : (screen.cols >= 84 ? 2 : 1);
  const badgeRoom = badge && w > stringWidth(titleRaw) + badgeW + 6 ? badgeW : 0;
  const titleMax = Math.max(0, w - 2 - (badgeRoom ? badgeRoom + 1 : 0) - (metaW ? metaW + 2 : 0));
  const shownTitle = truncateToWidth(titleRaw, titleMax, '…');
  Text(screen, titleX, y, shownTitle, titleMax, role(theme, 'title'));
  let cursor = titleX + stringWidth(shownTitle);
  if (badgeRoom) {
    Text(screen, cursor + 1, y, badgeText, badgeRoom, role(theme, 'badge'));
  }
  if (meta && metaW > 0 && cursor + 3 + metaW <= x + w - padRight - 1) {
    Text(screen, x + w - metaW - padRight, y, meta, metaW, role(theme, 'textMuted'));
  }
  return y + 1;
}

/** 区块标题：统一的前缀符号 + 标题 + 可选计数/说明。返回下一行 y。 */
export function SectionHeader(screen, x, y, w, { theme, title = '', meta = '', tone = 'sectionTitle' } = {}) {
  if (w <= 0) return y;
  const prefix = theme.unicode ? '▎ ' : '| ';
  const metaW = meta ? Math.min(stringWidth(meta), Math.max(0, w - 12)) : 0;
  const titleW = Math.max(0, w - stringWidth(prefix) - (metaW ? metaW + 2 : 0));
  Text(screen, x, y, prefix, stringWidth(prefix), role(theme, 'accentAlt'));
  Text(screen, x + stringWidth(prefix), y, truncateToWidth(title, titleW, '…'), titleW, role(theme, tone));
  if (meta && metaW > 0) Text(screen, x + w - metaW, y, truncateToWidth(meta, metaW), metaW, role(theme, 'muted'));
  return y + 1;
}

/**
 * 指标条：一行内展示 [标签 数值] 的若干组指标，数值用语义色强化、标签保持可读。
 * items: [{ label, value, tone? }]
 */
export function MetricStrip(screen, x, y, w, { theme, items = [], separator = null } = {}) {
  if (w <= 0) return 0;
  const sep = separator ?? (theme.unicode ? ' │ ' : ' | ');
  const segs = [];
  items.forEach((m, i) => {
    if (i > 0) segs.push([sep, 'borderMuted']);
    segs.push([`${m.label} `, m.labelTone || 'textMuted']);
    segs.push([String(m.value), m.tone || 'accent']);
  });
  return RichText(screen, x, y, segs, w, theme);
}

/**
 * 三级导航：视图内的可移动入口列表（不是只读说明）。
 * 与二级菜单分工：一级切视图、二级执行命令、三级进入某个数据分类或子页面。
 * items: [{ id, label, parts: [[text, styleRole], ...] }]；cursor=-1 时没有高亮行。
 */
export function QuickNav(screen, x, y, w, { theme, title = '', items = [], cursor = -1 } = {}) {
  if (w <= 0) return y;
  if (title) y = SectionHeader(screen, x, y, w, { theme, title });
  const labelW = items.reduce((max, it) => Math.max(max, stringWidth(it.label)), 0);
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    const selected = i === cursor;
    // 只改变文字层级与箭头，不铺整行背景色块：入口与正文共享同一画布。
    const base = null;
    const arrow = selected ? (theme.unicode ? '▸ ' : '> ') : (theme.unicode ? '  ' : '  ');
    const label = it.label + ' '.repeat(Math.max(0, labelW - stringWidth(it.label)));
    const segs = [[arrow, selected ? 'accentAlt' : 'muted'], [label, selected ? 'title' : 'base'], ['  ', 'base']];
    for (const [text, styleRole] of it.parts || []) segs.push([text, styleRole]);
    RichText(screen, x + 1, y, segs, Math.max(0, w - 2), theme, base);
    y += 1;
  }
  return y;
}

/** 筛选器/模式切换条：左侧标签 + 一组可选项，激活项反显，返回占用宽度。 */
export function FilterBar(screen, x, y, maxWidth, { theme, label = '', items = [], activeIndex = 0, gapAfterLabel = 1 } = {}) {
  let cx = x;
  const end = x + maxWidth;
  if (label) {
    const labelText = `${label}`;
    const lw = Math.min(stringWidth(labelText), Math.max(0, end - cx));
    Text(screen, cx, y, labelText, lw, role(theme, 'textMuted'));
    cx += Math.min(stringWidth(labelText), Math.max(0, end - cx)) + Math.max(1, gapAfterLabel);
  }
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    const active = i === activeIndex;
    const text = typeof it === 'string' ? it : `${active ? '[' : ' '}${it.label}${it.count !== undefined ? ` ${it.count}` : ''}${active ? ']' : ' '}`;
    const width = stringWidth(text);
    if (cx + width > end) break;
    Text(screen, cx, y, text, width, role(theme, active ? 'tabActive' : 'muted'));
    cx += width + 1;
  }
  return cx - x;
}

/**
 * 统一二级菜单栏：每个视图的筛选、排序、模式与常用操作都在这里渲染。
 * - 未聚焦时，激活项用与顶栏/列表一致的 [激活态] 标记；
 * - F2 聚焦后，▸ 光标与反色下划线表示键盘焦点；
 * - 横向溢出由起始窗口保证当前光标始终可见，所有项目都能用 ←→ / Home / End 到达。
 */
export function ViewToolbar(screen, rect, { theme, items = [], cursor = 0, focused = false } = {}) {
  if (!rect || !rect.w) return;
  const label = theme.unicode ? '≡ 菜单 ' : '# 菜单 ';
  const labelW = Text(screen, rect.x, rect.y, label, rect.w, role(theme, 'menuGroup'));
  if (!items.length) {
    Text(screen, rect.x + labelW, rect.y, '此视图暂无二级选项', rect.w - labelW, role(theme, 'menuMuted'));
    return;
  }
  const safe = clamp(cursor, 0, items.length - 1);
  const suffix = ' Ctrl-P 全部菜单';
  const suffixW = Math.min(rect.w, stringWidth(suffix));
  // 起始箭头占 2 列；尾部箭头与菜单项之间再保留 1 列空隙，避免最后一项贴着“›”或被尾部文字覆盖。
  const avail = Math.max(0, rect.w - labelW - suffixW - 4);
  if (avail < 4) return;
  const textOf = (it, i) => {
    const arrow = focused && i === safe ? (theme.unicode ? '▸' : '>') : ' ';
    return `${arrow}${it.active ? '[' : ' '}${it.label}${it.active ? ']' : ' '}`;
  };
  const widths = items.map((it, i) => stringWidth(textOf(it, i)));
  const sep = ' │ ';
  const sepW = stringWidth(sep);
  let start = 0;
  let end = 0;
  for (let guard = 0; guard < items.length + 2; guard += 1) {
    if (safe < start) start = safe;
    let used = 0;
    end = start;
    while (end < items.length) {
      const add = (end === start ? 0 : sepW) + widths[end];
      if (used + add > avail && end > start) break;
      used += add;
      end += 1;
    }
    if (safe >= end && end < items.length) { start += 1; continue; }
    break;
  }
  let x = rect.x + labelW;
  Text(screen, x, rect.y, start > 0 ? '‹' : ' ', 1, role(theme, 'menuMuted'));
  x += 2;
  for (let i = start; i < end; i += 1) {
    if (i > start) {
      Text(screen, x, rect.y, sep, sepW, role(theme, 'menuDivider'));
      x += sepW;
    }
    const it = items[i];
    let style = it.disabled ? role(theme, 'menuMuted') : role(theme, 'menuItem');
    if (it.active) style = role(theme, 'menuItemActive');
    if (focused && i === safe) style = role(theme, it.active ? 'menuFocusActive' : 'menuFocus');
    x += Text(screen, x, rect.y, textOf(it, i), Math.min(widths[i], avail), style);
  }
  const tail = `${end < items.length ? '›' : ' '}${suffix}`;
  Text(screen, Math.max(rect.x + labelW, rect.x + rect.w - stringWidth(tail)), rect.y, tail, rect.w, role(theme, 'menuMuted'));
}

/** 列表底部位置信息（例如 第 3/12 项），右对齐到 rect 内。 */
export function ScrollInfo(screen, rect, { theme, current, total, unit = '项' } = {}) {
  if (!total || total <= 1) return 0;
  const info = `第 ${current + 1}/${total} ${unit}`;
  const w = Math.min(stringWidth(info), rect.w);
  Text(screen, rect.x + rect.w - w, rect.y + rect.h - 1, info, w, role(theme, 'muted'));
  return w;
}

/** 行内键值：label 用弱化色、value 用正文/指定角色，用于详情面板与设置列表。 */
export function KeyValueLine(screen, x, y, w, { theme, label = '', value = '', valueTone = 'base', labelWidth = 0 } = {}) {
  const lw = labelWidth || Math.min(stringWidth(`${label} `), Math.max(0, Math.floor(w / 3)));
  const labelText = truncateToWidth(`${label} `, lw, '');
  RichText(screen, x, y, [[labelText, 'textMuted']], lw, theme);
  const vx = x + lw + 1;
  const vw = Math.max(0, w - lw - 1);
  if (vw > 0) Text(screen, vx, y, value, vw, role(theme, valueTone));
  return y + 1;
}
