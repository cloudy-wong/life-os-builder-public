// 80x24 虚拟终端（最小 ANSI 解释器）：只解释渲染帧所需的控制序列，供各平台冒烟复用。
// 处理：可打印字符（CJK 宽字符占 2 列）、\r \n \b \t、CSI H/f/A/B/C/D/G/J/K、私有模式 1049/25、SS3 F1。
export class VirtualTerminal {
  constructor(cols = 80, rows = 24) {
    this.cols = cols; this.rows = rows;
    this.grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ ch: ' ', wide: 0 })));
    this.r = 0; this.c = 0; this.state = 'normal'; this.csi = ''; this.altScreen = false; this.cursorHidden = false; this.bytesFed = 0;
  }
  clear() { for (let y = 0; y < this.rows; y += 1) for (let x = 0; x < this.cols; x += 1) this.grid[y][x] = { ch: ' ', wide: 0 }; }
  _put(ch, width) {
    if (this.r < 0) this.r = 0;
    if (this.r >= this.rows) this.r = this.rows - 1;
    if (this.c >= this.cols) { this.c = 0; this.r = Math.min(this.rows - 1, this.r + 1); }
    if (this.c + width > this.cols) { this.c = 0; this.r = Math.min(this.rows - 1, this.r + 1); }
    this.grid[this.r][this.c] = { ch, wide: width };
    for (let i = 1; i < width; i += 1) this.grid[this.r][this.c + i] = { ch: '', wide: -1 };
    this.c += width;
  }
  _csi(params, final) {
    const nums = params.replace(/^[?>=!]/, '').split(';').map((p) => (p === '' ? null : Number(p)));
    const n = (i, d) => (Number.isFinite(nums[i]) && nums[i] !== null ? nums[i] : d);
    switch (final) {
      case 'H': case 'f': this.r = Math.max(0, n(0, 1) - 1); this.c = Math.max(0, n(1, 1) - 1); break;
      case 'A': this.r = Math.max(0, this.r - n(0, 1)); break;
      case 'B': this.r = Math.min(this.rows - 1, this.r + n(0, 1)); break;
      case 'C': this.c = Math.min(this.cols - 1, this.c + n(0, 1)); break;
      case 'D': this.c = Math.max(0, this.c - n(0, 1)); break;
      case 'G': this.c = Math.max(0, n(0, 1) - 1); break;
      case 'J': {
        const mode = n(0, 0);
        if (mode === 2 || mode === 3) this.clear();
        else if (mode === 0) {
          for (let x = this.c; x < this.cols; x += 1) this.grid[this.r][x] = { ch: ' ', wide: 0 };
          for (let y = this.r + 1; y < this.rows; y += 1) for (let x = 0; x < this.cols; x += 1) this.grid[y][x] = { ch: ' ', wide: 0 };
        }
        break;
      }
      case 'K': {
        const mode = n(0, 0);
        if (mode === 2) { for (let x = 0; x < this.cols; x += 1) this.grid[this.r][x] = { ch: ' ', wide: 0 }; }
        else if (mode === 0) { for (let x = this.c; x < this.cols; x += 1) this.grid[this.r][x] = { ch: ' ', wide: 0 }; }
        break;
      }
      case 'h': if (params.startsWith('?1049')) this.altScreen = true; if (params.startsWith('?25')) this.cursorHidden = false; break;
      case 'l': if (params.startsWith('?1049')) this.altScreen = false; if (params.startsWith('?25')) this.cursorHidden = true; break;
      default: break; // SGR(m) 等忽略：文本内容不依赖颜色
    }
  }
  feed(text) {
    this.bytesFed += Buffer.byteLength(text, 'utf8');
    for (const ch of text) {
      if (this.state === 'normal') {
        if (ch === '\x1b') { this.state = 'esc'; continue; }
        if (ch === '\r') { this.c = 0; continue; }
        if (ch === '\n') { this.r = Math.min(this.rows - 1, this.r + 1); continue; }
        if (ch === '\b') { this.c = Math.max(0, this.c - 1); continue; }
        if (ch === '\t') { this.c = Math.min(this.cols - 1, (Math.floor(this.c / 8) + 1) * 8); continue; }
        const code = ch.codePointAt(0);
        if (code < 0x20 || code === 0x7f) continue;
        const wide = (code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x20000 && code <= 0x3fffd);
        this._put(ch, wide ? 2 : 1);
      } else if (this.state === 'esc') {
        if (ch === '[') { this.state = 'csi'; this.csi = ''; }
        else if (ch === ']') { this.state = 'osc'; }
        else if (ch === 'O') { this.state = 'ss3'; }
        else this.state = 'normal';
      } else if (this.state === 'ss3') {
        this.state = 'normal';
        if (ch === 'P') this._csi('', 'F1');
      } else if (this.state === 'osc') {
        if (ch === '\x07' || ch === '\x1b') this.state = 'normal';
      } else if (this.state === 'csi') {
        if (ch >= '@' && ch <= '~') { this.state = 'normal'; this._csi(this.csi, ch); }
        else this.csi += ch;
      }
    }
  }
  text() {
    return this.grid.map((row) => row.map((cell) => cell.ch).join('').replace(/\s+$/g, '')).join('\n');
  }
  snapshot() { return { text: this.text(), altScreen: this.altScreen, cursorHidden: this.cursorHidden, bytesFed: this.bytesFed }; }
}
