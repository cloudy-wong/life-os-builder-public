// 响应式布局：根据真实终端列/行计算断点与各 chrome 区域；视图只拿 body 矩形。
// 所有坐标都被限制在真实屏幕内；屏幕小于 80x24 时自动进入 minimal，绝不生成比终端更大的帧。
import { SPACING } from './design-tokens.mjs';

export const BREAKPOINTS = Object.freeze({
  full: { minCols: 120, minRows: 32, hintLines: 2 },
  compact: { minCols: 80, minRows: 24, hintLines: 1 },
  minimal: { minCols: 20, minRows: 6, hintLines: 0 },
});

export function clampSize(cols, rows) {
  const c = Number.isFinite(Number(cols)) ? Math.floor(Number(cols)) : 80;
  const r = Number.isFinite(Number(rows)) ? Math.floor(Number(rows)) : 24;
  return { cols: Math.max(BREAKPOINTS.minimal.minCols, c), rows: Math.max(BREAKPOINTS.minimal.minRows, r) };
}

export function breakpointFor(cols, rows) {
  if (cols >= BREAKPOINTS.full.minCols && rows >= BREAKPOINTS.full.minRows) return 'full';
  if (cols >= BREAKPOINTS.compact.minCols && rows >= BREAKPOINTS.compact.minRows) return 'compact';
  return 'minimal';
}

/**
 * @param {number} cols 终端真实列数
 * @param {number} rows 终端真实行数
 * @returns {{cols:number,rows:number,breakpoint:string,full:boolean,dense:boolean,
 *   title:{x:number,y:number,w:number,h:number}, menu:{...}, body:{...}, hint:{...}|null, status:{...}, modal:{...}, spacing:number}}
 */
export function computeLayout(cols, rows, { modal = false } = {}) {
  const size = clampSize(cols, rows);
  const { cols: c, rows: r } = size;
  const breakpoint = breakpointFor(c, r);
  const minimal = breakpoint === 'minimal';
  // 全站统一的左右安全边距：所有栏位、标题、正文、提示与右侧元信息共用同一基准线。
  const gutter = minimal ? 1 : c >= 84 ? 2 : 1;
  // 高度允许时在「一级菜单 → 二级工具栏 → 正文」之间各留一行呼吸空间；
  // 80x24 的紧凑终端不强行留白，保证正文仍有可用行数。
  const airy = !minimal && r >= 30;
  const title = { x: 0, y: 0, w: c, h: 1 };
  const menu = { x: 0, y: 1, w: c, h: 1 };
  const dividerY = 2;
  const toolbarY = dividerY + (airy ? 2 : 1);
  const toolbar = minimal ? null : { x: gutter, y: toolbarY, w: Math.max(1, c - gutter * 2), h: 1 };
  const bodyTop = minimal ? 2 : toolbarY + (airy ? 2 : 1);
  // 状态栏贴住终端最后一行；非最小模式下提示栏紧贴状态栏上方，不留下无用的空白底行。
  const status = { x: 0, y: r - 1, w: c, h: 1 };
  const hint = minimal ? null : { x: gutter, y: r - 2, w: Math.max(1, c - gutter * 2), h: 1 };
  const bodyBottom = hint ? hint.y : status.y;
  const body = {
    x: 0,
    y: bodyTop,
    w: c,
    h: Math.max(1, bodyBottom - bodyTop),
  };
  return {
    ...size,
    breakpoint,
    full: breakpoint === 'full',
    compact: breakpoint === 'compact',
    minimal,
    dense: minimal,
    gutter,
    airy,
    title,
    menu,
    divider: minimal ? null : { x: gutter, y: dividerY, w: Math.max(1, c - gutter * 2), h: 1 },
    toolbar,
    body,
    hint,
    status,
    modal: { x: 0, y: 0, w: c, h: r },
    modalOpen: Boolean(modal),
    spacing: minimal ? SPACING.xs : SPACING.sm,
  };
}

/** 在父矩形内按最大宽高居中放置一个框（用于模态、面板）。始终返回至少 1x1 的合法矩形。 */
export function centeredRect(parent, width, height) {
  const w = Math.max(1, Math.min(parent.w, Math.floor(width)));
  const h = Math.max(1, Math.min(parent.h, Math.floor(height)));
  return {
    x: parent.x + Math.max(0, Math.floor((parent.w - w) / 2)),
    y: parent.y + Math.max(0, Math.floor((parent.h - h) / 2)),
    w, h,
  };
}

export function insideRect(rect, cols, rows) {
  return rect.x >= 0 && rect.y >= 0 && rect.w >= 0 && rect.h >= 0 && rect.x + rect.w <= cols && rect.y + rect.h <= rows;
}
