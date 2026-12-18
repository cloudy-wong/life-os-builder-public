// 兼容层：旧的特征模块仍在引用这里的名字；实现已统一委托到 components/layout。
// 新代码请直接使用 core/tui/components.mjs 与 layout.mjs。
import { stringWidth, truncateToWidth, padToWidth } from './screen.mjs';
import { computeLayout } from './layout.mjs';
import {
  clamp, ensureVisible, Text, ScrollList, TopMenu, StatusBar, ButtonHint,
} from './components.mjs';

export { clamp, ensureVisible, stringWidth, truncateToWidth, padToWidth };

/** 旧顶栏入口：等价于 App 顶栏左段（品牌 + 当前视图）。 */
export function drawTitleBar(screen, { cols = screen.cols, title = '', right = '', theme }) {
  const layout = computeLayout(cols, screen.rows);
  screen.fill(0, 0, layout.cols, 1, ' ', theme.style('header'));
  Text(screen, 1, 0, ` life-os · ${title}`, layout.cols - 2, theme.style('title'));
  if (right) {
    const w = Math.min(stringWidth(right), Math.floor(layout.cols * 0.55));
    Text(screen, layout.cols - w - 1, 0, right, w, theme.style('header'));
  }
}

/** 旧标签栏入口：编号、响应式溢出由 TopMenu 负责。 */
export function drawTabBar(screen, row, cols, tabs, activeIndex, theme) {
  const layout = computeLayout(cols, screen.rows);
  layout.menu = { x: 0, y: row, w: cols, h: 1 };
  TopMenu(screen, layout, tabs, activeIndex, theme);
}

export function drawStatusBar(screen, row, cols, { left = '', right = '', level = 'info', theme }) {
  const layout = computeLayout(cols, screen.rows);
  layout.status = { x: 0, y: row, w: cols, h: 1 };
  layout.minimal = false;
  StatusBar(screen, layout, { left, right, level, theme });
}

/** 渲染键值提示行：[[key,label],...]，键名加亮、说明弱化；返回占用宽度。 */
export function drawKeyHints(screen, x, y, maxWidth, hints, theme) {
  let cx = x;
  for (const [key, label] of hints) {
    const used = ButtonHint(screen, cx, y, { key, label, theme, maxWidth: Math.max(0, x + maxWidth - cx) });
    if (!used) break;
    cx += used + 2;
  }
  return cx - x;
}

/** 兼容旧签名：把 items 渲染到 rect，renderRow(item, index, selected) 返回该行文本。 */
export function drawListWindow(screen, rect, { items, cursor, scroll, theme, renderRow, emptyText = '（空）' }) {
  return ScrollList(screen, rect, { items, cursor, scroll, theme, renderRow, emptyText });
}
