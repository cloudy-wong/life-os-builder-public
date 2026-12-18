// 设计令牌：颜色语义由主题提供；这里只定义与平台无关的密度、间距、圆角/边框与排版等级。
// 任何视图都不应再写死行号或宽度：尺寸一律来自 layout.mjs 的区域矩形。

export const SPACING = Object.freeze({ none: 0, xs: 1, sm: 2, md: 3, lg: 4, xl: 6 });
export const DENSITY = Object.freeze({
  compact: { rowHeight: 1, sectionGap: 0, padX: 1, padY: 0 },
  comfortable: { rowHeight: 1, sectionGap: 1, padX: 2, padY: 1 },
});
export const EMPHASIS = Object.freeze({
  display: 'title', section: 'sectionTitle', item: 'base', meta: 'muted', action: 'key', status: 'statusBar',
});
export const BORDER = Object.freeze({ none: 'none', normal: 'border', focus: 'borderFocus', subtle: 'borderMuted' });
export const COLOR_ROLES = Object.freeze([
  'canvas', 'surface', 'surfaceRaised', 'text', 'textMuted', 'title', 'accent', 'accentAlt',
  'border', 'borderFocus', 'borderMuted', 'selection', 'success', 'warning', 'danger', 'info',
]);

export function padRect(rect, { x = 0, y = 0 } = {}) {
  return { x: rect.x + x, y: rect.y + y, w: Math.max(0, rect.w - x * 2), h: Math.max(0, rect.h - y * 2) };
}

export function insetRect(rect, left = 1, right = 1, top = 0, bottom = 0) {
  return {
    x: rect.x + left,
    y: rect.y + top,
    w: Math.max(0, rect.w - left - right),
    h: Math.max(0, rect.h - top - bottom),
  };
}
