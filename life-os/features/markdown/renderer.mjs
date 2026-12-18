// 安全 Markdown 渲染器：纯文本分段，绝不输出 ANSI 转义、HTML 标签或可执行协议。
// 输出结构：{ lines: [{ text, segments:[{text,style}], style, kind }], meta }
import { stringWidth } from '../../core/tui/screen.mjs';

const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

/** 去除控制字符（含 ESC/C0/C1/BEL）与双向覆盖字符，保留换行可选。 */
export function sanitizeText(str, { keepNewlines = false } = {}) {
  let s = String(str ?? '');
  s = s.replace(BIDI_RE, '').replace(/\ufeff/g, '');
  if (keepNewlines) s = s.replace(/\r\n?/g, '\n').replace(CONTROL_RE, '');
  else s = s.replace(/[\r\n]/g, ' ').replace(CONTROL_RE, '');
  return s;
}

function sanitizeSource(source) {
  let s = String(source ?? '');
  s = s.replace(/\r\n?/g, '\n').replace(/[\u2028\u2029]/g, '\n').replace(/\t/g, '    ');
  s = s.replace(BIDI_RE, '').replace(/\ufeff/g, '').replace(CONTROL_RE, '');
  return s;
}

function stripControls(s) { return sanitizeText(s); }

// ---------- URL 安全 ----------
const SAFE_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
/** 返回规范化后的安全 URL；任何未知协议、脚本协议、控制字符或畸形地址都返回 null。 */
export function safeUrl(raw) {
  if (typeof raw !== 'string') return null;
  let u = raw.trim();
  if (!u) return null;
  // 去掉 URL 中夹带的控制字符后检查（例如 "java\tscript:"）
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(u)) return null;
  if (/[\s<>"'`\\]/.test(u)) return null;
  if (u.length > 2048) return null;
  let parsed;
  try { parsed = new URL(u); } catch { return null; }
  if (!SAFE_SCHEMES.has(parsed.protocol)) return null;
  if (parsed.protocol === 'mailto:') {
    const addr = parsed.pathname || '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) return null;
  } else if (!parsed.hostname) return null;
  // 再确认原始字符串确实以允许的协议开头（防止解析器宽容导致的意外）
  if (!/^(https?:\/\/|mailto:)/i.test(u)) return null;
  return u;
}

function pushSeg(out, text, style) {
  if (!text) return;
  const clean = text.replace(/\r/g, '');
  if (!clean) return;
  const last = out[out.length - 1];
  if (last && last.style === style) last.text += clean;
  else out.push({ text: clean, style });
}

function findClosing(src, start, marker) {
  let i = start;
  while (i < src.length) {
    const idx = src.indexOf(marker, i);
    if (idx < 0) return -1;
    let bs = 0;
    for (let k = idx - 1; k >= 0 && src[k] === '\\'; k--) bs++;
    if (bs % 2 === 0) return idx;
    i = idx + 1;
  }
  return -1;
}

/** 解析 [text](target) 的括号内容（允许 URL 内成对括号），返回 {url, end} 或 null。 */
function parseLinkTarget(src, openIdx) {
  if (src[openIdx] !== '(') return null;
  let depth = 0;
  let i = openIdx;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '\n') return null;
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) break;
    }
  }
  if (depth !== 0 || i >= src.length) return null;
  let inner = src.slice(openIdx + 1, i).trim();
  let url = inner;
  // 支持 [text](url "title") / [text](<url>)
  const m = /^(<[^>]*>|\S+)(?:\s+["'(].*["')])?$/.exec(inner);
  if (m) url = m[1];
  if (url.startsWith('<') && url.endsWith('>')) url = url.slice(1, -1);
  return { url, end: i + 1 };
}

function parseInlineWithMeta(src, meta, depth = 0) {
  const out = [];
  if (depth > 12) { pushSeg(out, src, 'base'); return out; }
  let i = 0;
  let buf = '';
  const flush = (style = 'base') => { if (buf) { pushSeg(out, buf, style); buf = ''; } };
  while (i < src.length) {
    const ch = src[i];
    const rest = src.slice(i);

    // 硬换行：行尾两个空格或反斜杠 + 换行
    if (ch === '\n') {
      flush();
      while (out.length && out[out.length - 1].style === 'base' && /\s$/.test(out[out.length - 1].text)) {
        out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, '');
        if (!out[out.length - 1].text) out.pop();
      }
      const prev = out[out.length - 1];
      if (prev && prev.style === 'base' && / {2,}$/.test(prev.text)) { /* 已有标记已被修剪，无法判别 */ }
      pushSeg(out, '\n', 'break');
      i += 1;
      continue;
    }
    if (ch === '\\' && i + 1 < src.length) {
      const nxt = src[i + 1];
      if (nxt === '\n') { flush(); pushSeg(out, '\n', 'break'); i += 2; continue; }
      if (/[\\`*_{}\[\]()#+\-.!~|>]/.test(nxt)) { buf += nxt; i += 2; continue; }
      buf += ch; i++; continue;
    }
    if (ch === '\n' && buf.endsWith('  ')) { /* unreachable */ }
    if (ch === '`') {
      let n = 0; while (src[i + n] === '`') n++;
      const fence = '`'.repeat(n);
      let close = -1; let search = i + n;
      while (search < src.length) {
        const idx = src.indexOf(fence, search);
        if (idx < 0) break;
        // 需要恰好 n 个反引号
        const before = src[idx - 1] === '`';
        const after = src[idx + n] === '`';
        if (!before && !after) { close = idx; break; }
        search = idx + 1;
      }
      if (close >= 0) {
        flush();
        let code = src.slice(i + n, close);
        if (/^ .* $/.test(code) && !/^ +$/.test(code)) code = code.slice(1, -1);
        pushSeg(out, code.replace(/\n/g, ' '), 'code');
        i = close + n; continue;
      }
      buf += ch; i++; continue;
    }
    if (ch === '!' && src[i + 1] === '[') {
      const labelStart = i + 2;
      let j = labelStart; let lb = 0;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '[') lb++;
        else if (src[j] === ']') { if (lb === 0) break; lb--; }
        j++;
      }
      if (j < src.length && src[j + 1] === '(') {
        const tgt = parseLinkTarget(src, j + 1);
        if (tgt) {
          flush();
          const alt = parseInlineWithMeta(src.slice(labelStart, j), meta, depth + 1).map((s) => s.text).join('').trim();
          const label = alt || '未命名图片';
          const ok = safeUrl(tgt.url);
          if (ok) {
            meta.safeLinks.push(ok);
            meta.images.push({ alt: label, url: ok });
            pushSeg(out, `[图片：${label}]`, 'link');
          } else {
            meta.blockedLinks.push(tgt.url);
            pushSeg(out, `[图片已阻止：${label}]`, 'danger');
          }
          i = tgt.end; continue;
        }
      }
    }
    if (ch === '[') {
      let j = i + 1; let lb = 0;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '[') lb++;
        else if (src[j] === ']') { if (lb === 0) break; lb--; }
        j++;
      }
      if (j < src.length && src[j + 1] === '(') {
        const tgt = parseLinkTarget(src, j + 1);
        if (tgt) {
          flush();
          const inner = parseInlineWithMeta(src.slice(i + 1, j), meta, depth + 1);
          const ok = safeUrl(tgt.url);
          if (ok) {
            meta.safeLinks.push(ok);
            for (const s of inner) pushSeg(out, s.text, s.style === 'code' ? 'code' : 'link');
            if (!inner.length) pushSeg(out, ok, 'link');
          } else {
            meta.blockedLinks.push(tgt.url);
            for (const s of inner) pushSeg(out, s.text, s.style);
            pushSeg(out, '（已移除不安全链接）', 'danger');
          }
          i = tgt.end; continue;
        }
      }
    }
    if (ch === '<') {
      const m = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(rest);
      if (m) {
        flush();
        const ok = safeUrl(m[1]);
        if (ok) { meta.safeLinks.push(ok); pushSeg(out, ok, 'link'); }
        else { meta.blockedLinks.push(m[1]); pushSeg(out, '（已移除不安全链接）', 'danger'); }
        i += m[0].length; continue;
      }
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      const marker = ch === '~' ? '~~' : (src[i + 1] === ch ? ch + ch : ch);
      if (marker === '~') { buf += ch; i++; continue; }
      const contentStart = i + marker.length;
      if (contentStart < src.length && src[contentStart] !== ' ' && src[contentStart] !== '\n') {
        const close = findClosing(src, contentStart, marker);
        if (close > contentStart) {
          const innerSrc = src.slice(contentStart, close);
          if (innerSrc.trim()) {
            flush();
            const inner = parseInlineWithMeta(innerSrc, meta, depth + 1);
            let style = 'base';
            if (marker === '**' || marker === '__') style = 'accent';
            else if (marker === '*') style = 'muted';
            else if (marker === '_') style = 'muted';
            else if (marker === '~~') style = 'danger';
            for (const s of inner) {
              if (s.style === 'break') { pushSeg(out, '\n', 'break'); continue; }
              if (s.style === 'base') pushSeg(out, s.text, style);
              else pushSeg(out, s.text, style === 'danger' ? 'danger' : (style === 'accent' ? s.style : s.style));
            }
            i = close + marker.length; continue;
          }
        }
      }
    }
    buf += ch;
    i++;
  }
  flush('base');
  // 处理硬换行：段内标记 "\n"（break）或 base 文本中的 '\n'
  const final = [];
  for (const s of out) {
    if (s.style === 'break') { pushSeg(final, '\n', 'break'); continue; }
    pushSeg(final, s.text, s.style);
  }
  return final;
}

/** 只解析行内语法，返回分段与元数据。 */
export function parseInline(text) {
  const meta = { safeLinks: [], blockedLinks: [], images: [] };
  const segs = parseInlineWithMeta(String(text ?? ''), meta, 0).map((s) => ({ text: stripControls(s.text), style: s.style }));
  return { segments: segs.filter((s) => s.text), meta };
}

// ---------- 换行与分段 ----------
const CJK_RE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff01-\uff60\uffe0-\uffe6]/;

function isWideChar(ch) { return stringWidth(ch) >= 2 && !/\s/.test(ch); }

function tokenize(segments) {
  const tokens = [];
  for (const seg of segments) {
    const text = seg.text;
    if (seg.style === 'break') { tokens.push({ type: 'break', style: seg.style }); continue; }
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\n') { tokens.push({ type: 'break', style: seg.style }); i++; continue; }
      if (ch === ' ' || ch === '\t') {
        let j = i; while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
        tokens.push({ type: 'space', text: text.slice(i, j), style: seg.style, width: stringWidth(text.slice(i, j)) });
        i = j; continue;
      }
      if (CJK_RE.test(ch)) { tokens.push({ type: 'word', text: ch, style: seg.style, width: stringWidth(ch) }); i++; continue; }
      let j = i;
      while (j < text.length && text[j] !== ' ' && text[j] !== '\t' && text[j] !== '\n' && !CJK_RE.test(text[j])) j++;
      tokens.push({ type: 'word', text: text.slice(i, j), style: seg.style, width: stringWidth(text.slice(i, j)) });
      i = j;
    }
  }
  return tokens;
}

function splitToWidth(text, maxWidth) {
  const chunks = [];
  let cur = '';
  let curW = 0;
  for (const ch of text) {
    const cw = stringWidth(ch);
    if (curW + cw > maxWidth && cur) { chunks.push(cur); cur = ''; curW = 0; }
    if (cw > maxWidth) { chunks.push(ch); continue; }
    cur += ch; curW += cw;
  }
  if (cur) chunks.push(cur);
  return chunks.length ? chunks : [''];
}

/**
 * 把分段按显示宽度折行。返回 [{ text, segments }]，text 含前缀，segments 为首段前缀+内容分段。
 */
function wrapSegments(segments, width, { firstPrefix = '', contPrefix = '', prefixStyle = 'base' } = {}) {
  const w = Math.max(1, Math.floor(width));
  const fp = stringWidth(firstPrefix) >= w ? '' : firstPrefix;
  const cp = stringWidth(contPrefix) >= w ? '' : contPrefix;
  const lines = [];
  let cur = [];
  let curW = 0;
  let lineIndex = 0;
  const avail = () => Math.max(1, w - stringWidth(lineIndex === 0 ? fp : cp));

  const push = (text, style) => { if (!text) return; const last = cur[cur.length - 1]; if (last && last.style === style) last.text += text; else cur.push({ text, style }); };
  const flush = (force = false) => {
    let txt = cur.map((s) => s.text).join('');
    if (!force) txt = txt.replace(/[ ]+$/, '');
    if (!txt && !force) return;
    // 修剪最后一段末尾空格
    if (txt !== cur.map((s) => s.text).join('')) {
      let excess = cur.map((s) => s.text).join('').length - txt.length;
      while (excess > 0 && cur.length) {
        const last = cur[cur.length - 1];
        const take = Math.min(excess, last.text.length);
        last.text = last.text.slice(0, last.text.length - take);
        excess -= take;
        if (!last.text) cur.pop();
      }
    }
    const prefix = lineIndex === 0 ? fp : cp;
    const segs = [];
    if (prefix) segs.push({ text: prefix, style: prefixStyle });
    for (const s of cur) segs.push({ text: s.text, style: s.style });
    lines.push({ text: prefix + txt, segments: segs });
    lineIndex += 1;
    cur = [];
    curW = 0;
  };

  for (const tok of tokenize(segments)) {
    if (tok.type === 'break') { flush(true); continue; }
    if (tok.type === 'space') {
      if (curW === 0) continue; // 去掉行首空格
      if (curW + tok.width <= avail()) { push(tok.text, tok.style); curW += tok.width; }
      else flush();
      continue;
    }
    if (tok.width <= avail()) {
      if (curW + tok.width > avail()) flush();
      push(tok.text, tok.style);
      curW += stringWidth(tok.text);
      continue;
    }
    // 超长不可断词
    if (curW > 0) flush();
    const chunks = splitToWidth(tok.text, avail());
    for (let k = 0; k < chunks.length; k++) {
      if (curW + stringWidth(chunks[k]) > avail()) flush();
      push(chunks[k], tok.style);
      curW += stringWidth(chunks[k]);
      if (curW >= avail()) flush();
    }
  }
  if (curW > 0 || !lines.length) flush(true);
  return lines;
}

// ---------- 代码高亮 ----------
const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do', 'break', 'continue', 'switch', 'case', 'default',
  'class', 'extends', 'new', 'this', 'super', 'import', 'from', 'export', 'async', 'await', 'try', 'catch', 'finally', 'throw', 'typeof', 'instanceof',
  'in', 'of', 'null', 'undefined', 'true', 'false', 'def', 'lambda', 'pass', 'yield', 'with', 'as', 'elif', 'except', 'raise', 'None', 'True', 'False', 'print', 'self',
  'public', 'private', 'protected', 'static', 'void', 'int', 'float', 'string', 'bool', 'struct', 'fn', 'let', 'mut', 'impl', 'trait', 'use', 'pub', 'match', 'func', 'package', 'type', 'interface', 'enum',
]);
const HASH_COMMENT_LANGS = new Set(['py', 'python', 'sh', 'bash', 'zsh', 'shell', 'yaml', 'yml', 'toml', 'rb', 'ruby', 'r', 'perl', 'ps1', 'powershell', 'dockerfile', 'makefile', '']);

export function highlightCodeLine(line, lang = '') {
  const l = String(line);
  const language = String(lang || '').toLowerCase();
  const out = [];
  let i = 0;
  while (i < l.length) {
    const rest = l.slice(i);
    let m;
    if (rest.startsWith('//') || rest.startsWith('<!--') || (rest.startsWith('#') && HASH_COMMENT_LANGS.has(language) && !/^#(?:[0-9a-fA-F]{3,8})\b/.test(rest) === false)) {
      // 注释一直延伸到行尾
      if (rest.startsWith('//') || rest.startsWith('<!--') || HASH_COMMENT_LANGS.has(language)) { pushSeg(out, rest, 'codeComment'); break; }
    }
    if (rest.startsWith('#') && HASH_COMMENT_LANGS.has(language) && !rest.startsWith('#!') && !/^#[0-9a-fA-F]{3,8}\s/.test(rest)) {
      pushSeg(out, rest, 'codeComment'); break;
    }
    if ((m = /^("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\.|[^`\\\n])*`?)/.exec(rest))) {
      pushSeg(out, m[0], 'codeString'); i += m[0].length; continue;
    }
    if ((m = /^\d+(?:\.\d+)?(?:e[+-]?\d+)?/i.exec(rest))) { pushSeg(out, m[0], 'codeNumber'); i += m[0].length; continue; }
    if ((m = /^[A-Za-z_$][\w$]*/.exec(rest))) {
      pushSeg(out, m[0], KEYWORDS.has(m[0]) ? 'codeKeyword' : 'code');
      i += m[0].length; continue;
    }
    pushSeg(out, rest[0], 'code'); i++;
  }
  return out.length ? out : [{ text: '', style: 'code' }];
}

// ---------- 表格 ----------
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
    if (ch === '|') { cells.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}
function isTableSeparator(line) {
  if (!line || !line.includes('|')) return false;
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c.trim()));
}
function plainInline(text) {
  return parseInline(text).segments.filter((s) => s.style !== 'break').map((s) => s.text).join('').trim();
}
function padCell(text, width, align = 'left') {
  const tw = stringWidth(text);
  const gap = Math.max(0, width - tw);
  if (align === 'right') return ' '.repeat(gap) + text;
  if (align === 'center') { const l = Math.floor(gap / 2); return ' '.repeat(l) + text + ' '.repeat(gap - l); }
  return text + ' '.repeat(gap);
}
function truncateDisplay(text, width) {
  if (width <= 0) return '';
  let out = ''; let w = 0;
  for (const ch of text) { const cw = stringWidth(ch); if (w + cw > width) break; out += ch; w += cw; }
  return out;
}

function renderTable(header, aligns, rows, width) {
  const lines = [];
  const cols = Math.max(header.length, aligns.length, ...rows.map((r) => r.length), 1);
  const pad = (r) => { const a = r.slice(); while (a.length < cols) a.push(''); return a.map(plainInline); };
  const head = pad(header);
  const body = rows.map(pad);
  const align = []; for (let c = 0; c < cols; c++) align.push(aligns[c] || 'left');
  const natural = new Array(cols).fill(2);
  for (const row of [head, ...body]) for (let c = 0; c < cols; c++) natural[c] = Math.max(natural[c], stringWidth(row[c]));
  const overhead = 3 * cols + 1;
  const avail = width - overhead;
  if (avail < cols * 2) {
    // 过窄：降级为逐字段列表，保证可读与宽度约束
    const renderRecord = (row, title) => {
      if (title) lines.push({ text: truncateDisplay(title, width), style: 'tableHeader', kind: 'table', segments: [] });
      for (let c = 0; c < cols; c++) {
        const label = head[c] || `列${c + 1}`;
        const val = row[c] || '';
        const segs = [{ text: `• ${label}：`, style: 'tableHeader' }, { text: val || '—', style: 'base' }];
        for (const l of wrapSegments(segs, width, { contPrefix: '  ' })) lines.push({ text: l.text, segments: l.segments, style: 'base', kind: 'table' });
      }
      lines.push({ text: '', segments: [], style: 'base', kind: 'table' });
    };
    for (let r = 0; r < body.length; r++) renderRecord(body[r], r === 0 ? '表头：' + head.join(' / ') : null);
    if (!body.length) lines.push({ text: truncateDisplay('表头：' + head.join(' / '), width), style: 'tableHeader', kind: 'table', segments: [] });
    return lines;
  }
  let widths;
  if (natural.reduce((a, b) => a + b, 0) <= avail) widths = natural.slice();
  else {
    const base = Math.max(2, Math.floor(avail / cols));
    widths = natural.map((n) => Math.min(n, base));
    let used = widths.reduce((a, b) => a + b, 0);
    // 先保证多出的空间优先给仍超宽的长列
    let progressed = true;
    while (used < avail && progressed) {
      progressed = false;
      for (let c = 0; c < cols && used < avail; c++) {
        if (widths[c] < natural[c]) { widths[c] += 1; used += 1; progressed = true; }
      }
    }
    // 若因自然宽度均很小而未用满，无需扩宽
    let excess = used - avail;
    while (excess > 0) {
      let idx = -1;
      for (let c = 0; c < cols; c++) if (widths[c] > 2 && (idx < 0 || widths[c] > widths[idx])) idx = c;
      if (idx < 0) break;
      widths[idx] -= 1; excess -= 1;
    }
  }
  const border = (left, mid, right) => left + widths.map((w) => '─'.repeat(w + 2)).join(mid) + right;
  lines.push({ text: border('┌', '┬', '┐'), style: 'border', kind: 'tableBorder', segments: [] });
  const renderRow = (cells, styleName) => {
    const wrapped = cells.map((cell, c) => wrapSegments([{ text: cell || ' ', style: 'base' }], widths[c]).map((l) => l.text));
    const maxLines = Math.max(1, ...wrapped.map((a) => a.length));
    for (let li = 0; li < maxLines; li++) {
      const parts = wrapped.map((a, c) => padCell(a[li] || '', widths[c], align[c]));
      lines.push({ text: '│ ' + parts.join(' │ ') + ' │', style: styleName, kind: 'tableRow', segments: [] });
    }
  };
  renderRow(head, 'tableHeader');
  lines.push({ text: border('├', '┼', '┤'), style: 'border', kind: 'tableBorder', segments: [] });
  for (const row of body) renderRow(row, 'base');
  lines.push({ text: border('└', '┴', '┘'), style: 'border', kind: 'tableBorder', segments: [] });
  return lines;
}

// ---------- 主渲染 ----------
/**
 * @param {string} source Markdown 原文
 * @param {{width?: number}} options 可视宽度（列数）
 * @returns {{lines: Array, meta: object}}
 */
export function renderMarkdown(source, { width = 80 } = {}) {
  const w = Math.max(8, Math.min(400, Math.floor(Number(width) || 80)));
  const text = sanitizeSource(source);
  const srcLines = text.split('\n');
  const out = [];
  const meta = { headings: [], safeLinks: [], blockedLinks: [], images: [], codeBlocks: 0, tables: 0 };
  const blank = () => out.push({ text: '', segments: [], style: 'base', kind: 'blank' });
  const pushLine = (line, style = 'base', kind = 'text') => {
    const t = truncateDisplay(stripControls(line.text).replace(/\s+$/, ''), w);
    out.push({ text: t, segments: (line.segments || []).map((s) => ({ text: stripControls(s.text), style: s.style })), style, kind });
  };
  const addInline = (inlineText, opts) => {
    const parsed = parseInline(inlineText);
    meta.safeLinks.push(...parsed.meta.safeLinks);
    meta.blockedLinks.push(...parsed.meta.blockedLinks);
    meta.images.push(...parsed.meta.images);
    return wrapSegments(parsed.segments, opts.width || w, opts);
  };

  const isFence = (l) => /^ {0,3}(`{3,}|~{3,})\s*([\w.+#-]*)\s*$/.exec(l);
  const isHeading = (l) => /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l);
  const isHr = (l) => /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(l);
  const isQuote = (l) => /^ {0,3}>\s?/.exec(l);
  const listMatch = (l) => /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(l);
  const isTableStart = (i) => srcLines[i].includes('|') && i + 1 < srcLines.length && isTableSeparator(srcLines[i + 1]) && srcLines[i].trim() !== '';

  let i = 0;
  while (i < srcLines.length) {
    const line = srcLines[i];
    if (!line.trim()) { i++; continue; }

    // 围栏代码块
    let m = isFence(line);
    if (m) {
      const marker = m[1][0];
      const fenceLen = m[1].length;
      const lang = (m[2] || '').toLowerCase();
      const body = [];
      i++;
      let closed = false;
      while (i < srcLines.length) {
        const close = new RegExp(`^ {0,3}${marker === '`' ? '`' : '~'}{${fenceLen},}\\s*$`).exec(srcLines[i]);
        if (close) { closed = true; i++; break; }
        body.push(srcLines[i]); i++;
      }
      meta.codeBlocks += 1;
      if (!closed) meta.warnings = [...(meta.warnings || []), '未闭合的代码围栏已安全闭合'];
      const title = lang ? `─── 代码块：${lang} ───` : '─── 代码块 ───';
      pushLine({ text: title }, 'codeTitle', 'codeTitle');
      const gutterWidth = w >= 24 ? 6 : 0;
      const digits = String(body.length || 1).length;
      for (let li = 0; li < body.length; li++) {
        const rawLine = body[li].replace(/\t/g, '    ');
        const segs = highlightCodeLine(rawLine, lang);
        const availW = Math.max(1, w - gutterWidth);
        // 超宽行按硬折行展示
        let curSegs = [];
        let curW = 0;
        let firstChunk = true;
        const emit = () => {
          const prefix = gutterWidth ? (firstChunk ? String(li + 1).padStart(Math.min(digits, gutterWidth - 2), ' ') + ' │ ' : ' '.repeat(Math.min(digits, gutterWidth - 2)) + ' │ ') : '';
          const contentSegs = [{ text: prefix, style: 'codeLineNo' }, ...curSegs];
          const lineText = truncateDisplay(prefix + curSegs.map((s) => s.text).join(''), w);
          out.push({ text: lineText, segments: contentSegs.map((s) => ({ text: stripControls(s.text), style: s.style })), style: 'code', kind: 'codeLine' });
          firstChunk = false;
          curSegs = []; curW = 0;
        };
        if (!rawLine.length) { emit(); continue; }
        for (const ch of rawLine) {
          const cw = stringWidth(ch);
          if (curW + cw > availW) { emit(); }
          const last = curSegs[curSegs.length - 1];
          const style = segs.find((s) => s.text.includes(ch))?.style || 'code';
          if (last && last.style === style) last.text += ch; else curSegs.push({ text: ch, style });
          curW += cw;
        }
        emit();
      }
      if (!body.length) { pushLine({ text: '（空代码块）' }, 'muted', 'codeLine'); }
      if (i < srcLines.length) blank();
      continue;
    }

    // ATX 标题
    m = isHeading(line);
    if (m) {
      const level = m[1].length;
      const headingText = m[2];
      const parsed = parseInline(headingText);
      meta.headings.push({ level, text: parsed.segments.map((s) => s.text).join('').trim() });
      const style = level === 1 ? 'title' : (level === 2 ? 'accent' : 'header');
      for (const l of wrapSegments(parsed.segments, w)) pushLine(l, style, 'heading');
      if (level <= 2) {
        const tw = Math.min(w, Math.max(4, stringWidth(out[out.length - 1].text)));
        out.push({ text: (level === 1 ? '═' : '─').repeat(tw), segments: [], style: 'headerLine', kind: 'headingRule' });
      }
      i++;
      if (i < srcLines.length) blank();
      continue;
    }
    if (isHr(line)) {
      out.push({ text: '─'.repeat(w), segments: [], style: 'border', kind: 'hr' });
      i++;
      if (i < srcLines.length) blank();
      continue;
    }
    // 表格
    if (isTableStart(i)) {
      const header = splitRow(line);
      const alignCells = splitRow(srcLines[i + 1]);
      const aligns = alignCells.map((c) => { const t = c.trim(); if (t.startsWith(':') && t.endsWith(':')) return 'center'; if (t.endsWith(':')) return 'right'; return 'left'; });
      i += 2;
      const rows = [];
      while (i < srcLines.length && srcLines[i].trim() && srcLines[i].includes('|') && !isFence(srcLines[i]) && !isHeading(srcLines[i])) {
        rows.push(splitRow(srcLines[i]));
        i++;
      }
      meta.tables += 1;
      for (const tl of renderTable(header, aligns, rows, w)) out.push(tl);
      if (i < srcLines.length) blank();
      continue;
    }
    // 引用
    if (isQuote(line)) {
      const qLines = [];
      while (i < srcLines.length && isQuote(srcLines[i])) { qLines.push(srcLines[i].replace(/^ {0,3}>\s?/, '')); i++; }
      const qSource = qLines.join('\n');
      // 引用内容若含标题/列表等，按简单行内方式展示，保证不超宽
      const parsed = parseInline(qSource.replace(/\n+/g, ' '));
      meta.safeLinks.push(...parsed.meta.safeLinks); meta.blockedLinks.push(...parsed.meta.blockedLinks);
      for (const l of wrapSegments(parsed.segments, w, { firstPrefix: '│ ', contPrefix: '│ ', prefixStyle: 'quote' })) pushLine(l, 'quote', 'quote');
      if (i < srcLines.length) blank();
      continue;
    }
    // 列表
    if (listMatch(line)) {
      const items = [];
      while (i < srcLines.length) {
        const lm = listMatch(srcLines[i]);
        if (lm) {
          const indent = lm[1].replace(/\t/g, '    ').length;
          const ordered = /\d/.test(lm[2]);
          items.push({ indent, ordered, marker: lm[2], text: lm[3], task: null });
          i++; continue;
        }
        if (srcLines[i].trim() && items.length && /^\s+/.test(srcLines[i]) && !isFence(srcLines[i]) && !isHeading(srcLines[i]) && !isQuote(srcLines[i])) {
          items[items.length - 1].text += ' ' + srcLines[i].trim();
          i++; continue;
        }
        break;
      }
      const baseIndent = Math.min(...items.map((it) => it.indent));
      for (const it of items) {
        const level = Math.max(0, Math.min(6, Math.floor((it.indent - baseIndent) / 2)));
        let prefix = '  '.repeat(level);
        let text = it.text;
        if (!it.ordered) {
          const tm = /^\[([ xX])\]\s+(.*)$/.exec(text);
          if (tm) { prefix += tm[1].toLowerCase() === 'x' ? '[x] ' : '[ ] '; text = tm[2]; }
          else prefix += '• ';
        } else prefix += `${it.marker} `;
        const cont = ' '.repeat(stringWidth(prefix));
        for (const l of addInline(text, { width: w, firstPrefix: prefix, contPrefix: cont })) pushLine(l, 'base', 'list');
      }
      if (i < srcLines.length) blank();
      continue;
    }
    // 缩进代码块
    if (/^ {4}\S/.test(line)) {
      const body = [];
      while (i < srcLines.length) {
        if (/^ {4}/.test(srcLines[i])) { body.push(srcLines[i].slice(4)); i++; }
        else if (!srcLines[i].trim()) { body.push(''); i++; }
        else break;
      }
      while (body.length && body[body.length - 1] === '') body.pop();
      meta.codeBlocks += 1;
      pushLine({ text: '─── 代码块 ───' }, 'codeTitle', 'codeTitle');
      body.forEach((b, idx) => {
        for (const l of wrapSegments(highlightCodeLine(b, ''), w, { firstPrefix: `${String(idx + 1).padStart(2, ' ')} │ `, contPrefix: '   │ ' })) pushLine(l, 'code', 'codeLine');
      });
      if (i < srcLines.length) blank();
      continue;
    }
    // 段落
    const para = [];
    while (i < srcLines.length && srcLines[i].trim() && !isFence(srcLines[i]) && !isHeading(srcLines[i]) && !isHr(srcLines[i]) && !isQuote(srcLines[i]) && !listMatch(srcLines[i]) && !isTableStart(i) && !/^ {4}\S/.test(srcLines[i])) {
      para.push(srcLines[i]);
      i++;
    }
    if (!para.length) { para.push(srcLines[i]); i++; }
    let joined = '';
    for (let k = 0; k < para.length; k++) {
      let l = para[k];
      if (k > 0) joined += '\n';
      // 硬换行标记：行尾两个空格或反斜杠
      if (k < para.length - 1) {
        if (/ {2,}$/.test(l)) { l = l.replace(/ +$/, '') + '  '; }
        else if (/\\$/.test(l)) { l = l.slice(0, -1); }
      }
      joined += l;
    }
    const parsed = parseInline(joined);
    meta.safeLinks.push(...parsed.meta.safeLinks);
    meta.blockedLinks.push(...parsed.meta.blockedLinks);
    meta.images.push(...parsed.meta.images);
    let segs = parsed.segments;
    // 转换硬换行：'  \n' 或 '\\\n' → break；否则软换行 → 空格
    const normalized = [];
    for (const s of segs) {
      if (s.style === 'break') { normalized.push(s); continue; }
      const parts = s.text.split('\n');
      parts.forEach((p, idx) => {
        if (idx > 0) normalized.push({ text: '\n', style: 'break' });
        if (p) normalized.push({ text: p, style: s.style });
      });
    }
    // 相邻 break/base 处理：break 前的空格标记
    const finalSegs = [];
    for (let k = 0; k < normalized.length; k++) {
      const s = normalized[k];
      if (s.style === 'break') {
        // 若前一段是 "\n" 说明原本是硬断行；软换行已被上面拆成 break，因此统一按断行处理
        finalSegs.push({ text: '\n', style: 'break' });
        while (finalSegs.length > 1 && finalSegs[finalSegs.length - 2].style === 'base' && finalSegs[finalSegs.length - 2].text.endsWith(' ')) {
          finalSegs[finalSegs.length - 2].text = finalSegs[finalSegs.length - 2].text.replace(/ +$/, '');
          if (!finalSegs[finalSegs.length - 2].text) finalSegs.splice(finalSegs.length - 2, 1);
        }
      } else finalSegs.push(s);
    }
    for (const l of wrapSegments(finalSegs, w)) pushLine(l, 'base', 'paragraph');
    if (i < srcLines.length) blank();
  }
  // 去掉末尾空白行
  while (out.length && out[out.length - 1].kind === 'blank') out.pop();
  return { lines: out, meta };
}
