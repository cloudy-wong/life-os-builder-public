// 终端屏幕缓冲：cell buffer + 宽字符(CJK)处理 + ANSI 输出 + 文本净化（防 ANSI/控制字符/双向覆盖注入）。
// TUI 渲染与真实终端解耦：同一 Screen 可用于真实终端、虚拟终端测试与离线文本帧导出。

const ANSI_PATTERN = new RegExp(
  [
    '[\\u001B\\u009B][[\\]()#;?]*(?:(?:(?:[a-zA-Z\\d]*(?:;[-a-zA-Z\\d/#&.:=?%@~_]+)*)?\\u0007)|(?:(?:\\d{1,4}(?:;\\d{0,4})*)?[\\dA-PR-TZcf-nq-uy=><~]))',
  ].join('|'),
  'g',
);

export function stripAnsi(str) {
  return String(str ?? '').replace(ANSI_PATTERN, '');
}

/** 净化任意展示文本：去 ANSI 序列、C0/C1 控制字符、双向覆盖控制符；\n 保留由调用方处理。 */
export function sanitizeText(input, { keepNewlines = false } = {}) {
  let s = stripAnsi(String(input ?? ''));
  // 去掉双向文本控制与零宽方向标记（防视觉欺骗）
  s = s.replace(/[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g, '');
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (ch === '\n') {
      out += keepNewlines ? '\n' : ' ';
    } else if (ch === '\t') {
      out += '  ';
    } else if (ch === '\r') {
      continue;
    } else if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) {
      continue;
    } else {
      out += ch;
    }
  }
  return out;
}

const WIDE_RANGES = [
  [0x1100, 0x115f],
  [0x2329, 0x232a],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x1f900, 0x1f9ff],
  [0x20000, 0x3fffd],
];

const ZERO_WIDTH_RANGES = [
  [0x0300, 0x036f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0xfe00, 0xfe0f],
  [0xfe20, 0xfe2f],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x20d0, 0x20ff],
];

/**
 * 旧式 Windows 控制台（conhost）是否可能把部分“东亚宽度不明确”的字符画成两列。
 * Windows Terminal / VS Code / ConEmu / mintty 等现代终端有自己的环境标记，不启用兼容裁剪。
 * DSH_LIFEOS_LEGACY_CONSOLE=1/0 可显式覆盖（用于真控制台回归和跨平台测试）。
 */
export function isLegacyWindowsConsole(env = process.env, stdout = process.stdout, platform = process.platform) {
  const forced = env && env.DSH_LIFEOS_LEGACY_CONSOLE;
  if (forced === '1') return true;
  if (forced === '0') return false;
  if (platform !== 'win32' || !stdout || !stdout.isTTY) return false;
  const e = env || {};
  return !(e.WT_SESSION || e.TERM_PROGRAM || e.ConEmuANSI === 'ON' || e.ANSICON);
}

/** 单个码点的终端列宽（0 组合符 / 1 半角 / 2 全角）。 */
export function charWidth(cpOrChar) {
  const cp = typeof cpOrChar === 'number' ? cpOrChar : String(cpOrChar).codePointAt(0);
  if (!Number.isFinite(cp) || cp === 0) return 0;
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return 0;
  for (const [a, b] of ZERO_WIDTH_RANGES) if (cp >= a && cp <= b) return 0;
  if (cp === 0x200d) return 0;
  for (const [a, b] of WIDE_RANGES) if (cp >= a && cp <= b) return 2;
  return 1;
}

export function stringWidth(str) {
  let w = 0;
  for (const ch of String(str ?? '')) w += charWidth(ch);
  return w;
}

/** 按终端列宽折行（保留换行）；返回纯文本行数组。 */
export function wrapText(text, width, { keepAnsi = false } = {}) {
  const maxW = Math.max(1, Math.floor(width));
  const clean = keepAnsi ? String(text ?? '') : sanitizeText(text, { keepNewlines: true });
  const paragraphs = clean.split('\n');
  const out = [];
  for (const para of paragraphs) {
    if (para === '') {
      out.push('');
      continue;
    }
    let line = '';
    let lineW = 0;
    for (const ch of para) {
      const w = charWidth(ch);
      if (lineW + w > maxW) {
        out.push(line);
        line = '';
        lineW = 0;
      }
      if (w === 0) {
        line += ch;
      } else {
        line += ch;
        lineW += w;
      }
    }
    out.push(line);
  }
  return out.length ? out : [''];
}

export function padToWidth(str, width) {
  const s = String(str ?? '');
  const w = stringWidth(s);
  return w >= width ? s : s + ' '.repeat(width - w);
}

export function truncateToWidth(str, width, ellipsis = '…') {
  const s = String(str ?? '');
  if (width <= 0) return '';
  if (stringWidth(s) <= width) return s;
  const ellW = stringWidth(ellipsis);
  const limit = Math.max(0, width - ellW);
  let out = '';
  let w = 0;
  for (const ch of s) {
    const cw = charWidth(ch);
    if (w + cw > limit) break;
    out += ch;
    w += cw;
  }
  return ellipsis ? out + ellipsis : out;
}

export const COLORS = {
  fg: { black: 30, red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, cyan: 36, white: 37, gray: 90, brightRed: 91, brightGreen: 92, brightYellow: 93, brightBlue: 94, brightMagenta: 95, brightCyan: 96, brightWhite: 97 },
  bg: { black: 40, red: 41, green: 42, yellow: 43, blue: 44, magenta: 45, cyan: 46, white: 47, gray: 100, brightRed: 101, brightGreen: 102, brightYellow: 103, brightBlue: 104, brightMagenta: 105, brightCyan: 106, brightWhite: 107 },
};

export function styleToSgr(style = {}) {
  const codes = [];
  if (style.bold) codes.push(1);
  if (style.dim) codes.push(2);
  if (style.underline) codes.push(4);
  if (style.inverse) codes.push(7);
  for (const [key, base] of [['fg', 38], ['bg', 48]]) {
    const v = style[key];
    if (v === undefined || v === null) continue;
    let hex = null;
    if (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) {
      hex = parseInt(v.slice(1), 16);
    } else if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 255) {
      codes.push(`${base};5;${v}`);
      continue;
    }
    if (hex !== null) codes.push(`${base};2;${(hex >> 16) & 255};${(hex >> 8) & 255};${hex & 255}`);
    else if (key === 'fg' && COLORS.fg[v]) codes.push(COLORS.fg[v]);
    else if (key === 'bg' && COLORS.bg[v]) codes.push(COLORS.bg[v]);
  }
  return codes.join(';');
}

const EMPTY_STYLE = Object.freeze({});

export class Screen {
  constructor(cols = 80, rows = 24, { unicode = true } = {}) {
    this.cols = Math.max(20, Math.floor(cols));
    this.rows = Math.max(6, Math.floor(rows));
    this.unicode = unicode;
    this.cells = [];
    for (let y = 0; y < this.rows; y += 1) this.cells.push(this._blankRow());
  }

  _blankRow() {
    const row = new Array(this.cols);
    for (let x = 0; x < this.cols; x += 1) row[x] = { ch: ' ', width: 1, style: EMPTY_STYLE };
    return row;
  }

  clear(style = EMPTY_STYLE) {
    for (let y = 0; y < this.rows; y += 1) {
      for (let x = 0; x < this.cols; x += 1) this.cells[y][x] = { ch: ' ', width: 1, style };
    }
  }

  _set(x, y, cell) {
    if (y < 0 || y >= this.rows || x < 0 || x >= this.cols) return;
    this.cells[y][x] = cell;
  }

  /** 写入单行文本（自动净化），返回结束列。 */
  put(x, y, text, maxWidth = Infinity, style = EMPTY_STYLE) {
    if (y < 0 || y >= this.rows) return x;
    const limit = Math.min(this.cols, x + (Number.isFinite(maxWidth) ? Math.max(0, Math.floor(maxWidth)) : this.cols - x));
    const clean = sanitizeText(text);
    let cx = x;
    let prevCell = null;
    for (const ch of clean) {
      const w = charWidth(ch);
      if (w === 0) {
        if (prevCell && prevCell.width === 1) prevCell.ch += ch;
        continue;
      }
      if (cx + w > limit) break;
      // 只指定前景/属性的样式继承落点单元格已有背景（面板、标题带、选中条），
      // 避免重绘文字时把底色“挖”回终端默认色。
      const under = this.cells[y][cx] ? this.cells[y][cx].style : EMPTY_STYLE;
      const cellStyle = (style && Object.keys(style).length)
        ? (under && Object.keys(under).length ? { ...under, ...style } : style)
        : (under || EMPTY_STYLE);
      if (w === 2) {
        if (cx + 1 >= this.cols) break;
        // 若覆盖到宽字符的右半格，先清理孤儿。
        const existing = this.cells[y][cx];
        if (existing && existing.width === 0 && cx > 0) {
          this.cells[y][cx - 1] = { ch: ' ', width: 1, style: EMPTY_STYLE };
        }
        const cell = { ch, width: 2, style: cellStyle };
        this._set(cx, y, cell);
        this._set(cx + 1, y, { ch: '', width: 0, style: cellStyle });
        prevCell = cell;
        cx += 2;
      } else {
        const existing = this.cells[y][cx];
        if (existing && existing.width === 0 && cx > 0) {
          this.cells[y][cx - 1] = { ch: ' ', width: 1, style: EMPTY_STYLE };
        }
        const cell = { ch, width: 1, style: cellStyle };
        this._set(cx, y, cell);
        prevCell = cell;
        cx += 1;
      }
    }
    return cx;
  }

  fill(x, y, w, h, ch = ' ', style = EMPTY_STYLE) {
    const single = stringWidth(ch) <= 1;
    for (let yy = y; yy < y + h; yy += 1) {
      if (yy < 0 || yy >= this.rows) continue;
      for (let xx = x; xx < x + w; xx += 1) {
        if (xx < 0 || xx >= this.cols) continue;
        this.cells[yy][xx] = { ch: single ? ch : ' ', width: 1, style };
      }
    }
  }

  /** 在指定区域填满空格并清除样式（用于滚动区域重绘前清理）。 */
  erase(x, y, w, h) {
    this.fill(x, y, w, h, ' ', EMPTY_STYLE);
  }

  box(x, y, w, h, { title = '', style = EMPTY_STYLE, titleStyle = style } = {}) {
    if (w < 2 || h < 2) return;
    const u = this.unicode;
    const hz = u ? '─' : '-';
    const vt = u ? '│' : '|';
    const tl = u ? '┌' : '+';
    const tr = u ? '┐' : '+';
    const bl = u ? '└' : '+';
    const br = u ? '┘' : '+';
    this.put(x, y, tl + hz.repeat(Math.max(0, w - 2)) + tr, w, style);
    for (let yy = y + 1; yy < y + h - 1; yy += 1) {
      this.put(x, yy, vt, 1, style);
      this.put(x + w - 1, yy, vt, 1, style);
    }
    this.put(x, y + h - 1, bl + hz.repeat(Math.max(0, w - 2)) + br, w, style);
    if (title) this.put(x + 2, y, ` ${title} `, w - 4, titleStyle);
  }

  /** 每行的纯文本（去尾随空白）——测试与终端帧用。 */
  toText() {
    const out = [];
    for (let y = 0; y < this.rows; y += 1) {
      let line = '';
      for (let x = 0; x < this.cols; x += 1) {
        const c = this.cells[y][x];
        if (c.width === 0) continue;
        line += c.ch;
        // 宽字符占两格，跳过续格。
      }
      out.push(line.replace(/\s+$/g, ''));
    }
    return out.join('\n');
  }

  /**
   * 渲染为 ANSI：逐行定位写入 + 样式；color=false 时仅输出纯文本。
   * legacyBottom=true 时，最后一行按旧式 Windows 控制台的保守宽度排布：
   * 光标签(U+00B7)、部分箭头/符号在中文代码页下实际占两列，而 charWidth 按通用宽度计一列。
   * 若这类字符让底行超出 cols，控制台会把整屏上滚一行，顶栏标题随之消失。
   * 因此只对底行预留这部分宽度：优先舍弃末尾的无样式填充空格，必要时截掉底行尾部。
   * 其他行最多溢出到下一行并被后续定位覆盖；正常终端不启用此兼容模式，保持原样。
   */
  toAnsi({ color = true, legacyBottom = false } = {}) {
    let out = '';
    for (let y = 0; y < this.rows; y += 1) {
      out += `\x1b[${y + 1};1H`;
      let currentSgr = null;
      let buf = '';
      let remaining = this.cols;
      for (let x = 0; x < this.cols; x += 1) {
        const c = this.cells[y][x];
        if (c.width === 0) continue;
        if (legacyBottom && y === this.rows - 1) {
          // 保守上界：单列的非 ASCII 字符（包括歧义宽度字符与普通重音字母）都按两列计。
          const worst = charWidth(c.ch) === 1 && /[^\x00-\x7f]/.test(c.ch) ? 2 : charWidth(c.ch);
          if (worst > remaining) break;
          remaining -= worst;
        }
        const sgr = color ? styleToSgr(c.style) : '';
        if (sgr !== currentSgr) {
          buf += `\x1b[0${sgr ? `;${sgr}` : ''}m`;
          currentSgr = sgr;
        }
        buf += c.ch;
      }
      buf += '\x1b[0m';
      out += buf;
    }
    out += '\x1b[0m\x1b[J';
    return out;
  }
}
