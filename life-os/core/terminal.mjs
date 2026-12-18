// 终端适配器：把真实 TTY（stdin/stdout）包裹为 enter/leave/write/onData/onResize 接口。
// 零第三方依赖；不分配 PTY、不启动 shell。测试使用等价的虚拟终端适配器驱动同一个 App。
const ENTER_ALT = '\x1b[?1049h\x1b[?25l\x1b[2J';
const LEAVE_ALT = '\x1b[?25h\x1b[0m\x1b[?1049l';

export class TerminalAdapter {
  /**
   * @param {object} opts
   * @param {NodeJS.ReadStream} [opts.stdin]
   * @param {NodeJS.WriteStream} [opts.stdout]
   * @param {boolean} [opts.interactive=true] 是否设置 raw mode（false 时仅监听数据，适合管道）
   * @param {boolean} [opts.altScreen=true] 是否使用备用屏幕
   */
  constructor({ stdin = process.stdin, stdout = process.stdout, interactive = true, altScreen = true } = {}) {
    this.stdin = stdin;
    this.stdout = stdout;
    this.interactive = interactive;
    this.altScreen = altScreen;
    this.entered = false;
  }

  get isTTY() { return Boolean(this.stdout && this.stdout.isTTY); }
  get size() {
    let cols = 80; let rows = 24;
    try {
      cols = Number(this.stdout && this.stdout.columns) || 80;
      rows = Number(this.stdout && this.stdout.rows) || 24;
    } catch { cols = 80; rows = 24; }
    return { cols, rows };
  }

  enter() {
    if (this.entered) return;
    this.entered = true;
    if (this.altScreen) this.write(ENTER_ALT);
    if (this.stdin && typeof this.stdin.setRawMode === 'function' && this.interactive) {
      try { this.stdin.setRawMode(true); } catch { /* 非 TTY */ }
    }
    if (this.stdin && typeof this.stdin.resume === 'function') this.stdin.resume();
  }

  leave() {
    if (!this.entered) return;
    this.entered = false;
    if (this.stdin && typeof this.stdin.setRawMode === 'function' && this.interactive) {
      try { this.stdin.setRawMode(false); } catch { /* 忽略 */ }
    }
    if (this.stdin && typeof this.stdin.pause === 'function') { try { this.stdin.pause(); } catch { /* 忽略 */ } }
    if (this.altScreen) this.write(LEAVE_ALT);
  }

  write(text) {
    try {
      if (!this.stdout || this.stdout.destroyed || this.stdout.writableEnded) return false;
      this.stdout.write(text);
      return true;
    } catch { return false; /* 管道可能已关闭 */ }
  }

  onData(cb) { if (this.stdin && typeof this.stdin.on === 'function') this.stdin.on('data', cb); }
  offData(cb) { if (this.stdin && typeof this.stdin.removeListener === 'function') this.stdin.removeListener('data', cb); }
  onResize(cb) { if (this.stdout && typeof this.stdout.on === 'function') this.stdout.on('resize', cb); }
  offResize(cb) { if (this.stdout && typeof this.stdout.removeListener === 'function') this.stdout.removeListener('resize', cb); }
  /** 在 stdout/stdin 上安装错误监听：写入错误、管道关闭等不应升级为未捕获异常。 */
  onError(cb) {
    for (const s of [this.stdout, this.stdin]) {
      if (s && typeof s.on === 'function') s.on('error', cb);
    }
    for (const s of [this.stdout, this.stdin]) {
      if (s && typeof s.listenerCount === 'function' && s.listenerCount('error') > 0 && s.listeners) {
        const ls = s.listeners('error');
        if (ls.includes(cb)) continue;
      }
    }
  }
  offError(cb) {
    for (const s of [this.stdout, this.stdin]) {
      if (s && typeof s.removeListener === 'function') s.removeListener('error', cb);
    }
  }
}

/** 把 TUI 一帧渲染成带光标归位的 ANSI 字符串（终端与虚拟终端共用）。 */
export function frameToAnsi(screen, { color = true, legacyBottom = false } = {}) {
  return `\x1b[H${screen.toAnsi({ color, legacyBottom })}\x1b[0m`;
}

/** 标出屏幕尚未被任何字符占据的单元格（终端的“空白”其实是有状态的空格）。 */
export function snapshotFrame(screen) {
  return { cols: screen.width, rows: screen.height, text: screen.toText() };
}
