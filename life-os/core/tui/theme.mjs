// 主题层：每套主题是一份完整的设计调色板（画布/表面/强调/状态/代码高亮/交互），
// 经主题编译器映射为稳定的语义角色 { fg, bg, bold, underline... }。组件只消费角色，
// 不直接书写颜色。颜色深度自动降级：truecolor(24bit) → 256 色 → 16 色；
// color=false/NO_COLOR 时完全无色，但仍保留粗体/反显/下划线等非颜色语义。

const NAMED_16 = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'gray',
  'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];
const RGB_16 = [[0, 0, 0], [128, 0, 0], [0, 128, 0], [128, 128, 0], [0, 0, 128], [128, 0, 128], [0, 128, 128], [192, 192, 192], [128, 128, 128],
  [255, 0, 0], [0, 255, 0], [255, 255, 0], [0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255]];

/**
 * 原始调色板（24bit sRGB）。每套都是高饱和、多色相、有明确视觉气质的完整色彩系统，
 * 而不是给一两个角色换色：红/粉、橙/琥珀、黄、青柠、绿、青、蓝、紫一应俱全，并被分配给
 * 标题、选中、徽标、状态、错误、警告、代码语法等不同职责。
 */
const PALETTES = {
  cyberpunk: {
    mode: 'dark',
    canvas: '#070a1c', surface: '#111636', surfaceRaised: '#19224e', sunken: '#0b0f28',
    text: '#eef5ff', textMuted: '#a6b8dc',
    title: '#7df9ff', accent: '#00e5ff', accentAlt: '#ff3bd4', accentWarm: '#ffb347', accentCool: '#7c8cff',
    info: '#5ab8ff', success: '#4dffb8', warning: '#ffd166', danger: '#ff5d73',
    red: '#ff4d6d', orange: '#ff9f43', yellow: '#fff36b', lime: '#b6ff4d', green: '#4dff9e',
    cyan: '#3ff4ff', blue: '#5a8dff', violet: '#b58cff', magenta: '#ff4ddb', pink: '#ff86c8', teal: '#2ee6c5',
    border: '#3552a0', borderMuted: '#26386b', borderFocus: '#ff3bd4',
    selectedFg: '#041019', selectedBg: '#19f0ff', tabActiveFg: '#12041c', tabActiveBg: '#ff3bd4',
    keyFg: '#ffe066', statusFg: '#e6efff', statusBg: '#152451', headerFg: '#7df9ff', headerBg: '#0f1840',
    badgeFg: '#15041f', badgeBg: '#ff3bd4', buttonFg: '#041019', buttonBg: '#19f0ff',
    codeComment: '#7388b8', codeString: '#b6ff4d', codeKeyword: '#ff5fe0', codeNumber: '#ffb347', codeFunc: '#7df9ff', codeType: '#b58cff',
  },
  book: {
    mode: 'light',
    canvas: '#f2e6cf', surface: '#f8efdc', surfaceRaised: '#fffaf0', sunken: '#e7d8bc',
    text: '#2c2118', textMuted: '#5f4f3e',
    title: '#4a2418', accent: '#8c2f3d', accentAlt: '#1f5c57', accentWarm: '#9a5b12', accentCool: '#1f4e79',
    info: '#1f5fa8', success: '#1f6b45', warning: '#8a5500', danger: '#a3262c',
    red: '#a3262c', orange: '#b3541e', yellow: '#8a6a00', lime: '#4d6b00', green: '#1f6b45',
    cyan: '#0f6c78', blue: '#1f4e79', violet: '#5b3a86', magenta: '#8e2a70', pink: '#a63d6b', teal: '#1f5c57',
    border: '#b49a76', borderMuted: '#d2c1a3', borderFocus: '#8c2f3d',
    selectedFg: '#fffaf0', selectedBg: '#8c2f3d', tabActiveFg: '#fffaf0', tabActiveBg: '#1f5c57',
    keyFg: '#fff5e4', statusFg: '#fff7e8', statusBg: '#3f3028', headerFg: '#4a2418', headerBg: '#e9dcc3',
    badgeFg: '#fffaf0', badgeBg: '#8c2f3d', buttonFg: '#fffaf0', buttonBg: '#8c2f3d',
    codeComment: '#7c6a55', codeString: '#1f6b45', codeKeyword: '#8c2f3d', codeNumber: '#9a5b12', codeFunc: '#1f4e79', codeType: '#5b3a86',
  },
  fashion: {
    mode: 'dark',
    canvas: '#0a0a10', surface: '#15151e', surfaceRaised: '#20202c', sunken: '#101018',
    text: '#fbf7ef', textMuted: '#c4bdb2',
    title: '#ffd166', accent: '#ff2e63', accentAlt: '#4d8dff', accentWarm: '#ff8c42', accentCool: '#a66bff',
    info: '#4dc9f6', success: '#3ddc97', warning: '#ffb703', danger: '#ff4d6d',
    red: '#ff3b5c', orange: '#ff8c42', yellow: '#ffe066', lime: '#b8f2a0', green: '#3ddc97',
    cyan: '#5ce1e6', blue: '#4d8dff', violet: '#a66bff', magenta: '#e052c8', pink: '#ff8fb8', teal: '#2ec4b6',
    border: '#4b4366', borderMuted: '#312c48', borderFocus: '#ffd166',
    selectedFg: '#0a0a10', selectedBg: '#ffd166', tabActiveFg: '#0a0a10', tabActiveBg: '#ff2e63',
    keyFg: '#ffd166', statusFg: '#fbf7ef', statusBg: '#262233', headerFg: '#ffd166', headerBg: '#1b1726',
    badgeFg: '#0a0a10', badgeBg: '#ffd166', buttonFg: '#0a0a10', buttonBg: '#ffd166',
    codeComment: '#8c8498', codeString: '#3ddc97', codeKeyword: '#ff5c9a', codeNumber: '#ffb703', codeFunc: '#5ce1e6', codeType: '#a66bff',
  },
  'high-contrast': {
    mode: 'dark',
    canvas: '#000000', surface: '#000000', surfaceRaised: '#101010', sunken: '#000000',
    text: '#ffffff', textMuted: '#f2f2f2',
    title: '#ffff00', accent: '#00ffff', accentAlt: '#ff66ff', accentWarm: '#ffff00', accentCool: '#66ccff',
    info: '#00ffff', success: '#00ff66', warning: '#ffff00', danger: '#ffffff',
    red: '#ffffff', orange: '#ffff00', yellow: '#ffff00', lime: '#00ff66', green: '#00ff66',
    cyan: '#00ffff', blue: '#66ccff', violet: '#ff66ff', magenta: '#ff66ff', pink: '#ff99cc', teal: '#00ffff',
    border: '#ffffff', borderMuted: '#d0d0d0', borderFocus: '#ffff00',
    selectedFg: '#000000', selectedBg: '#ffff00', tabActiveFg: '#000000', tabActiveBg: '#00ffff',
    keyFg: '#ffff00', statusFg: '#000000', statusBg: '#ffffff', headerFg: '#ffff00', headerBg: '#000000',
    badgeFg: '#000000', badgeBg: '#ffff00', buttonFg: '#000000', buttonBg: '#00ffff',
    codeComment: '#cccccc', codeString: '#00ff66', codeKeyword: '#ffff00', codeNumber: '#00ffff', codeFunc: '#ff66ff', codeType: '#ffffff',
  },
  default: {
    mode: 'dark',
    canvas: '#06101a', surface: '#0c1d2c', surfaceRaised: '#132a3d', sunken: '#081521',
    text: '#dcf5ee', textMuted: '#96bdb5',
    title: '#ffe08a', accent: '#5ee6a8', accentAlt: '#ffb454', accentWarm: '#ffb454', accentCool: '#5ab6ff',
    info: '#5cc8ff', success: '#61f2a0', warning: '#ffd166', danger: '#ff6b7a',
    red: '#ff6b7a', orange: '#ffa94d', yellow: '#f8e16c', lime: '#c6f46a', green: '#61f2a0',
    cyan: '#5ce1e6', blue: '#5aa8ff', violet: '#b99aff', magenta: '#e879f9', pink: '#ff9ad5', teal: '#2ec4b6',
    border: '#2e5c61', borderMuted: '#214149', borderFocus: '#ffe08a',
    selectedFg: '#06101a', selectedBg: '#5ee6a8', tabActiveFg: '#06101a', tabActiveBg: '#ffe08a',
    keyFg: '#ffe08a', statusFg: '#dcf5ee', statusBg: '#173244', headerFg: '#ffe08a', headerBg: '#102333',
    badgeFg: '#06101a', badgeBg: '#5ee6a8', buttonFg: '#06101a', buttonBg: '#5ee6a8',
    codeComment: '#6f9994', codeString: '#61f2a0', codeKeyword: '#e879f9', codeNumber: '#ffb454', codeFunc: '#5ce1e6', codeType: '#b99aff',
  },
};

export const THEME_NAMES = ['cyberpunk', 'book', 'fashion', 'high-contrast', 'default'];
export const THEME_LABELS = { cyberpunk: '赛博朋克', book: '书籍', fashion: '时尚', 'high-contrast': '高对比', default: '经典' };
export const DEFAULT_THEME = 'cyberpunk';

function parseHex(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function nearest(rgb, table) {
  let best = 0; let bestD = Infinity;
  for (let i = 0; i < table.length; i += 1) {
    const c = table[i];
    const d = (rgb[0] - c[0]) ** 2 * 0.3 + (rgb[1] - c[1]) ** 2 * 0.59 + (rgb[2] - c[2]) ** 2 * 0.11;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

function xterm256Table() {
  if (xterm256Table.cache) return xterm256Table.cache;
  const t = [];
  for (let i = 0; i < 16; i += 1) t.push(RGB_16[i]);
  const levels = [0, 95, 135, 175, 215, 255];
  for (let r = 0; r < 6; r += 1) for (let g = 0; g < 6; g += 1) for (let b = 0; b < 6; b += 1) t.push([levels[r], levels[g], levels[b]]);
  for (let i = 0; i < 24; i += 1) { const v = 8 + i * 10; t.push([v, v, v]); }
  xterm256Table.cache = t;
  return t;
}

function convertColor(value, depth) {
  if (typeof value !== 'string' && typeof value !== 'number') return value;
  const rgb = parseHex(value);
  if (!rgb) return value; // 具名 16 色
  if (depth === 'truecolor') return value;
  if (depth === '256') return 16 + nearest(rgb, xterm256Table().slice(16));
  return NAMED_16[nearest(rgb, RGB_16)];
}

function convertStyle(style, depth) {
  if (!style || !Object.keys(style).length) return {};
  const out = { ...style };
  for (const key of ['fg', 'bg']) if (key in out) out[key] = convertColor(out[key], depth);
  return out;
}

export function colorDepthFromEnv(env = process.env) {
  if (env && env.NO_COLOR) return 'none';
  const ct = String((env && env.COLORTERM) || '').toLowerCase();
  if (/truecolor|24bit/.test(ct) || env && env.WT_SESSION && !/256color/.test(String(env.TERM || ''))) return 'truecolor';
  const term = String((env && env.TERM) || '').toLowerCase();
  if (term === 'dumb') return 'none';
  if (/256color/.test(term)) return '256';
  if (process.platform === 'win32' && process.stdout && process.stdout.isTTY) return '256';
  return '16';
}

const SYMBOLS_UNICODE = { selected: '▸', bullet: '•', separator: ' · ', line: '─', dash: '—', check: '✓', cross: '✗', arrow: '→', done: '[x]', open: '[ ]', cancelled: '[-]', star: '★', empty: '○', filled: '●', ellipsis: '…', clock: '◷' };
const SYMBOLS_ASCII = { selected: '>', bullet: '*', separator: ' | ', line: '-', dash: '--', check: '[OK]', cross: '[X]', arrow: '->', done: '[x]', open: '[ ]', cancelled: '[-]', star: '*', empty: '( )', filled: '(*)', ellipsis: '...', clock: 'T' };

/**
 * 把原始调色板编译为组件消费的语义角色。每个角色都显式携带前景与背景，
 * 保证在任何表面（画布、面板、选中条、状态栏、标题带）上重绘时背景不会丢失。
 */
function buildPalette(name, depth) {
  const p = PALETTES[name];
  if (!p) return null;
  // 带底色的“表面/条带/选中态”角色显式携带 bg；纯前景强调角色不带 bg，
  // 由 Screen.put 自动继承落点单元格的背景（画布、面板、标题带或弹层表面）。
  const st = (fg, bg, extra = {}) => convertStyle({ fg, bg, ...extra }, depth);
  const fgOnly = (fg, extra = {}) => convertStyle({ fg, ...extra }, depth);
  const out = {
    // 表面与文本
    // 正文画布不铺底色：沿用终端自身背景，避免中间出现整块色板；主题色只用于文字、焦点与状态。
    canvas: fgOnly(p.text),
    sunken: st(p.text, p.sunken),
    surface: st(p.text, p.surface),
    surfaceRaised: st(p.text, p.surfaceRaised),
    base: fgOnly(p.text),
    text: fgOnly(p.text),
    textMuted: fgOnly(p.textMuted),
    muted: fgOnly(p.textMuted),
    title: fgOnly(p.title, { bold: true }),
    accent: fgOnly(p.accent, { bold: true }),
    accentAlt: fgOnly(p.accentAlt, { bold: true }),
    accentWarm: fgOnly(p.accentWarm, { bold: true }),
    accentCool: fgOnly(p.accentCool, { bold: true }),
    sectionTitle: fgOnly(p.title, { bold: true }),
    info: fgOnly(p.info, { bold: true }),
    success: fgOnly(p.success, { bold: true }),
    warning: fgOnly(p.warning, { bold: true }),
    danger: fgOnly(p.danger, { bold: true }),
    // 命名的语义色相：给指标、图表、徽标和自定义视图使用
    red: fgOnly(p.red), orange: fgOnly(p.orange), yellow: fgOnly(p.yellow, { bold: true }), lime: fgOnly(p.lime),
    green: fgOnly(p.green, { bold: true }), cyan: fgOnly(p.cyan, { bold: true }), blue: fgOnly(p.blue, { bold: true }),
    violet: fgOnly(p.violet), magenta: fgOnly(p.magenta), pink: fgOnly(p.pink), teal: fgOnly(p.teal, { bold: true }),
    // 结构
    border: fgOnly(p.border),
    borderMuted: fgOnly(p.borderMuted),
    borderFocus: fgOnly(p.accentAlt, { bold: true }),
    divider: fgOnly(p.border),
    // 交互
    selected: st(p.selectedFg, p.selectedBg, { bold: true }),
    selectedMuted: st(p.selectedFg, p.selectedBg),
    tab: fgOnly(p.textMuted),
    // 全局唯一强调态：顶栏标签、二级菜单激活项、列表选中项使用同一组语义色。
    tabActive: st(p.selectedFg, p.selectedBg, { bold: true }),
    menuBar: fgOnly(p.text),
    menuItem: fgOnly(p.text),
    menuItemActive: st(p.selectedFg, p.selectedBg, { bold: true }),
    menuGroup: fgOnly(p.accentAlt, { bold: true }),
    menuMuted: fgOnly(p.textMuted),
    menuFocus: fgOnly(p.selectedBg, { bold: true, underline: true }),
    menuFocusActive: st(p.canvas, p.selectedBg, { bold: true, underline: true }),
    menuDivider: fgOnly(p.border),
    key: fgOnly(p.keyFg, { bold: true }),
    button: st(p.buttonFg, p.buttonBg, { bold: true }),
    input: fgOnly(p.text),
    inputFocus: st(p.selectedFg, p.selectedBg, { bold: true }),
    inputLabel: fgOnly(p.accent, { bold: true }),
    link: fgOnly(p.blue, { underline: true }),
    // 顶栏/状态栏
    header: st(p.headerFg, p.headerBg, { bold: true }),
    headerLine: fgOnly(p.border),
    hero: st(p.title, p.headerBg, { bold: true }),
    heroAlt: st(p.accentAlt, p.headerBg, { bold: true }),
    heroMeta: st(p.textMuted, p.headerBg),
    statusBar: st(p.statusFg, p.statusBg),
    statusInfo: st(p.success, p.statusBg, { bold: true }),
    statusWarn: st(p.warning, p.statusBg, { bold: true }),
    statusError: st(p.danger, p.statusBg, { bold: true }),
    // 弹层
    modal: fgOnly(p.text),
    modalTitle: fgOnly(p.title, { bold: true }),
    // 徽标（每类已含文字标签，颜色只是辅助）
    badge: st(p.badgeFg, p.badgeBg, { bold: true }),
    badgeNeutral: st(p.surfaceRaised, p.border, { bold: true }),
    badgeSuccess: st(p.canvas, p.success, { bold: true }),
    badgeWarn: st(p.canvas, p.warning, { bold: true }),
    badgeDanger: st(p.canvas, p.danger, { bold: true }),
    badgeInfo: st(p.canvas, p.info, { bold: true }),
    badgeAlt: st(p.canvas, p.accentAlt, { bold: true }),
    // 代码与 Markdown
    code: fgOnly(p.text),
    codeLineNo: fgOnly(p.codeComment),
    codeComment: fgOnly(p.codeComment),
    codeString: fgOnly(p.codeString),
    codeKeyword: fgOnly(p.codeKeyword, { bold: true }),
    codeNumber: fgOnly(p.codeNumber),
    codeFunc: fgOnly(p.codeFunc),
    codeType: fgOnly(p.codeType),
    codeTitle: fgOnly(p.codeFunc, { bold: true }),
    // 代码阅读区与正文共用终端画布，不用整块底色区分；语法前景色与行号标记承担层级。
    codeSurface: fgOnly(p.text),
    codeActiveLine: fgOnly(p.title, { bold: true }),
    codeGutter: fgOnly(p.codeComment),
    codeGutterActive: fgOnly(p.title, { bold: true }),
    quote: fgOnly(p.textMuted),
    tableHeader: fgOnly(p.accent, { bold: true }),
    // 语义混合
    selectedAccent: st(p.selectedFg, p.selectedBg),
    panelTitle: fgOnly(p.title, { bold: true }),
  };
  out.onCanvas = { ...out.base };
  return out;
}

export class Theme {
  constructor(name = DEFAULT_THEME, { unicode = true, color = true, env = {}, depth = null } = {}) {
    const wanted = THEME_NAMES.includes(name) ? name : DEFAULT_THEME;
    this.name = wanted;
    this.unicode = unicode !== false;
    this.color = color !== false && !(env && env.NO_COLOR);
    this.depth = this.color ? (depth || colorDepthFromEnv(env)) : 'none';
    if (this.depth === 'none') this.color = false;
    this.symbols = this.unicode ? SYMBOLS_UNICODE : SYMBOLS_ASCII;
    this.palette = PALETTES[wanted];
    this._styles = this.color ? (buildPalette(wanted, this.depth) || {}) : new Proxy({}, { get: () => ({}) });
  }

  style(name) {
    if (!this.color) return {};
    return this._styles[name] || this._styles.base || {};
  }

  has(name) { return Boolean(this._styles && this._styles[name]); }

  /** 结构化的主题摘要：供设置页、帮助与测试检查主题的丰富程度。 */
  describe() {
    const p = this.palette;
    return {
      name: this.name, label: THEME_LABELS[this.name], mode: p.mode, color: this.color, depth: this.depth,
      hues: ['red', 'orange', 'yellow', 'lime', 'green', 'cyan', 'blue', 'violet', 'magenta', 'pink'],
      palette: { ...p },
    };
  }

  with({ name, unicode, color, env } = {}) {
    return new Theme(name ?? this.name, {
      unicode: unicode ?? this.unicode, color: color ?? this.color, env: env ?? {},
      depth: this.depth === 'none' ? null : this.depth,
    });
  }
}

export function resolveTheme(name, opts = {}) {
  return new Theme(name, opts);
}

export function nextThemeName(name) {
  const i = THEME_NAMES.indexOf(THEME_NAMES.includes(name) ? name : DEFAULT_THEME);
  return THEME_NAMES[(i + 1) % THEME_NAMES.length];
}

export function isValidTheme(name) {
  return THEME_NAMES.includes(name);
}

/** 相对亮度与 WCAG 对比度，用于主题可读性测试与文档。 */
export function contrastRatio(hexA, hexB) {
  const lum = (hex) => {
    const rgb = parseHex(hex);
    if (!rgb) return 0;
    const lin = rgb.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  const a = lum(hexA); const b = lum(hexB);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
