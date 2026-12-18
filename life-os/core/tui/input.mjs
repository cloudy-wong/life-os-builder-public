// 键盘输入解码：把终端字节流（UTF-8 字符串）解析为统一的按键名。
// 特殊键：Up/Down/Left/Right/PageUp/PageDown/Home/End/Delete/Backspace/Tab/Shift-Tab/Enter/Escape/Ctrl-a..z；其余可打印字符原样作为键。

const ESC = '\x1b';

function csiKey(params, final) {
  // 形如 params="1;5" final="A" 或 params="5" final="~"
  const parts = params.split(';').map((p) => p.trim());
  const mod = parts[1] ? Number(parts[1]) - 1 : 0;
  const withMod = (name) => {
    const mods = [];
    if (mod & 4) mods.push('Ctrl');
    if (mod & 1) mods.push('Shift');
    if (mod & 2) mods.push('Alt');
    return mods.length ? `${mods.join('-')}-${name}` : name;
  };
  if (final === '~') {
    switch (parts[0]) {
      case '1':
      case '7':
        return withMod('Home');
      case '2':
        return 'Insert';
      case '3':
        return withMod('Delete');
      case '4':
      case '8':
        return withMod('End');
      case '5':
        return withMod('PageUp');
      case '6':
        return withMod('PageDown');
      default:
        return null;
    }
  }
  if (final === 'Z') return 'Shift-Tab';
  const map = { A: 'Up', B: 'Down', C: 'Right', D: 'Left', H: 'Home', F: 'End', P: 'F1', Q: 'F2', R: 'F3', S: 'F4' };
  if (map[final]) return withMod(map[final]);
  return null;
}

export class InputDecoder {
  constructor() {
    this.pending = '';
  }

  /** 推入一段解码后的字符串，返回其中已完整的按键数组。 */
  push(chunk, { final = false } = {}) {
    this.pending += String(chunk ?? '');
    return this._drain(final);
  }

  /** 结束/超时：处理残留字节（单独 ESC 作为 Escape 键）。 */
  flush() {
    return this._drain(true);
  }

  _drain(final) {
    const keys = [];
    let buf = this.pending;
    let i = 0;
    while (i < buf.length) {
      const ch = buf[i];
      if (ch === ESC) {
        const rest = buf.slice(i);
        if (rest.length === 1) {
          if (final) {
            keys.push('Escape');
            i += 1;
            continue;
          }
          break; // 等待更多字节
        }
        const next = buf[i + 1];
        if (next === '[') {
          // CSI：参数字节 0x30-0x3f，中间字节 0x20-0x2f，最终字节 0x40-0x7e
          let j = i + 2;
          while (j < buf.length) {
            const code = buf.charCodeAt(j);
            if (code >= 0x40 && code <= 0x7e) break;
            if (code < 0x20 || code > 0x3f) break;
            j += 1;
          }
          if (j >= buf.length) {
            if (final) {
              // 不完整 CSI：丢弃
              i = buf.length;
            }
            break;
          }
          const code = buf.charCodeAt(j);
          if (code >= 0x40 && code <= 0x7e) {
            const params = buf.slice(i + 2, j);
            const finalCh = buf[j];
            const key = csiKey(params, finalCh);
            if (key) keys.push(key);
            i = j + 1;
            continue;
          }
          // 格式异常：跳过 ESC [
          i += 2;
          continue;
        }
        if (next === 'O') {
          if (i + 2 >= buf.length) {
            if (final) i = buf.length;
            break;
          }
          const finalCh = buf[i + 2];
          const map = { A: 'Up', B: 'Down', C: 'Right', D: 'Left', H: 'Home', F: 'End', P: 'F1', Q: 'F2', R: 'F3', S: 'F4' };
          if (map[finalCh]) keys.push(map[finalCh]);
          i += 3;
          continue;
        }
        // ESC + 其他可打印字符：Alt 组合或单独的 Escape；统一忽略 Alt 前缀为 Escape + 字符?
        keys.push('Escape');
        i += 1;
        continue;
      }
      if (ch === '\r' || ch === '\n') {
        // 合并 \r\n 为一个 Enter
        if (ch === '\r' && buf[i + 1] === '\n') i += 1;
        keys.push('Enter');
        i += 1;
        continue;
      }
      if (ch === '\t') {
        keys.push('Tab');
        i += 1;
        continue;
      }
      if (ch === '\x7f' || ch === '\b') {
        keys.push('Backspace');
        i += 1;
        continue;
      }
      const code = buf.charCodeAt(i);
      if (code >= 1 && code <= 26) {
        keys.push(`Ctrl-${String.fromCharCode(96 + code)}`);
        i += 1;
        continue;
      }
      if (code < 0x20) {
        i += 1; // 其他控制字符忽略
        continue;
      }
      // 可打印字符（含代理对）：取一个完整码点，并把后续组合字符并入。
      const cp = buf.codePointAt(i);
      const step = cp > 0xffff ? 2 : 1;
      let token = buf.slice(i, i + step);
      i += step;
      while (i < buf.length) {
        const ncp = buf.codePointAt(i);
        const isCombining = (ncp >= 0x0300 && ncp <= 0x036f) || (ncp >= 0xfe00 && ncp <= 0xfe0f) || ncp === 0x200d;
        if (!isCombining) break;
        token += String.fromCodePoint(ncp);
        i += ncp > 0xffff ? 2 : 1;
        if (ncp === 0x200d && i < buf.length) {
          // 追加 ZWJ 后的下一个码点
          const after = buf.codePointAt(i);
          token += String.fromCodePoint(after);
          i += after > 0xffff ? 2 : 1;
        }
      }
      keys.push(token);
    }
    this.pending = buf.slice(i);
    return keys;
  }
}

/** 显示名（帮助/快捷键说明用）。 */
export function formatKey(key) {
  if (key === ' ') return 'Space';
  return String(key);
}

export function formatKeys(keys) {
  if (!keys || keys.length === 0) return '';
  return keys.map(formatKey).join(' / ');
}
