import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  THEME_NAMES, THEME_LABELS, DEFAULT_THEME, resolveTheme, nextThemeName, isValidTheme, contrastRatio,
} from '../../core/tui/theme.mjs';
import { Screen } from '../../core/tui/screen.mjs';
import {
  BREAKPOINTS, clampSize, breakpointFor, computeLayout, centeredRect, insideRect,
} from '../../core/tui/layout.mjs';
import { SPACING, COLOR_ROLES, EMPHASIS } from '../../core/tui/design-tokens.mjs';

test('五套主题：默认赛博朋克，标签与顺序完整', () => {
  assert.equal(DEFAULT_THEME, 'cyberpunk');
  assert.deepEqual([...THEME_NAMES], ['cyberpunk', 'book', 'fashion', 'high-contrast', 'default']);
  assert.equal(THEME_LABELS.book, '书籍');
  assert.equal(THEME_LABELS.fashion, '时尚');
  assert.equal(THEME_LABELS['high-contrast'], '高对比');
  for (const name of THEME_NAMES) {
    assert.equal(isValidTheme(name), true);
    assert.equal(resolveTheme(name).name, name);
  }
  assert.equal(isValidTheme('no-such-theme'), false);
  assert.equal(resolveTheme('no-such-theme').name, 'cyberpunk', '非法主题回退默认赛博朋克');
});

test('Ctrl-T 主题循环顺序与持久化名称稳定', () => {
  let name = DEFAULT_THEME;
  const seen = [];
  for (let i = 0; i < THEME_NAMES.length; i += 1) { seen.push(name); name = nextThemeName(name); }
  assert.deepEqual(seen, ['cyberpunk', 'book', 'fashion', 'high-contrast', 'default']);
  assert.equal(name, 'cyberpunk', '循环回到起点');
});

test('每套主题都是多色相调色板：状态/强调/代码高亮各司其职，正文达到高对比度', () => {
  for (const name of THEME_NAMES) {
    const theme = resolveTheme(name, { env: { COLORTERM: 'truecolor' } });
    const p = theme.palette;
    assert.equal(theme.depth, 'truecolor');
    const hues = ['red', 'orange', 'yellow', 'lime', 'green', 'cyan', 'blue', 'violet', 'magenta', 'pink'].map((h) => p[h]);
    assert.ok(hues.every((hex) => /^#[0-9a-f]{6}$/i.test(hex)), `${name} 色相必须为 24bit 十六进制`);
    const distinct = new Set(hues.map((hex) => hex.toLowerCase()));
    assert.ok(distinct.size >= (name === 'high-contrast' ? 7 : 10), `${name} 应有多样色相，实际 ${distinct.size}`);
    const code = ['codeString', 'codeKeyword', 'codeNumber', 'codeFunc', 'codeType'].map((r) => theme.style(r).fg);
    assert.ok(new Set(code).size >= 4, `${name} 代码高亮至少 4 种前景色`);
    assert.ok(contrastRatio(p.text, p.canvas) >= 7, `${name} 正文/画布对比度应达 AAA`);
    assert.ok(contrastRatio(p.textMuted, p.canvas) >= 4.5, `${name} 次要文字/画布对比度应达 AA`);
    // 语义角色经 Screen.toAnsi 真实输出为 24bit SGR，而不是只存在于配置对象。
    const screen = new Screen(40, 4);
    ['title', 'accent', 'accentAlt', 'info', 'success', 'warning', 'danger'].forEach((r, i) => screen.put(i * 2, 0, 'X', 1, theme.style(r)));
    const ansi = screen.toAnsi({ color: true });
    const emitted = new Set([...ansi.matchAll(/38;2;(\d+;\d+;\d+)/g)].map((m) => m[1]));
    for (const r of ['title', 'accent', 'accentAlt', 'info', 'success', 'warning', 'danger']) {
      const [R, G, B] = p[r].match(/[0-9a-f]{2}/gi).map((x) => parseInt(x, 16));
      assert.ok(emitted.has(`${R};${G};${B}`), `${name} 的 ${r} 必须实际输出为 24bit：${R};${G};${B}`);
    }
  }
});

test('关闭颜色与 ASCII 模式仍保留主题名称和样式语义', () => {
  const t = resolveTheme('book', { color: false, unicode: false });
  assert.equal(t.name, 'book');
  assert.equal(t.color, false);
  assert.equal(t.unicode, false);
  assert.equal(t.has('title'), true, '无颜色主题仍有标题样式角色');
  assert.equal(typeof t.style('title'), 'object', '样式对象可供 Screen 统一着色');
});

test('设计 token 提供颜色角色、间距与强调层级', () => {
  for (const role of ['canvas', 'surface', 'text', 'title', 'accent', 'success', 'warning', 'danger']) {
    assert.ok(COLOR_ROLES.includes(role), `缺少颜色角色 ${role}`);
  }
  assert.ok(SPACING.sm > SPACING.xs && SPACING.xl > SPACING.lg);
  assert.equal(EMPHASIS.display, 'title');
});

test('响应式布局：不同终端尺寸生成不越界的区域', () => {
  for (const [cols, rows] of [[40, 12], [60, 18], [80, 24], [100, 30], [120, 32], [160, 48], [200, 50]]) {
    const L = computeLayout(cols, rows);
    assert.equal(L.cols, cols);
    assert.equal(L.rows, rows);
    assert.ok(['full', 'compact', 'minimal'].includes(L.breakpoint));
    for (const rect of [L.title, L.menu, L.body, L.status, L.modal, ...(L.hint ? [L.hint] : [])]) {
      assert.ok(insideRect(rect, cols, rows), `${cols}x${rows} 区域越界: ${JSON.stringify(rect)}`);
    }
    assert.ok(L.body.h >= 1 && L.body.w >= 1);
    assert.ok(L.status.y === rows - 1, '状态栏贴底');
    if (L.hint) assert.ok(L.hint.y < L.status.y && L.body.y + L.body.h <= L.hint.y);
  }
});

test('桌面宽度进入 full，80x24 为 compact，窄屏为 minimal 且无提示栏', () => {
  assert.equal(breakpointFor(120, 32), 'full');
  assert.equal(breakpointFor(80, 24), 'compact');
  assert.equal(breakpointFor(79, 24), 'minimal');
  assert.equal(computeLayout(40, 12).hint, null);
  assert.equal(computeLayout(80, 24).hint === null, false);
});

test('尺寸下限与居中矩形始终为合法可见区域', () => {
  assert.deepEqual(clampSize(0, 0), { cols: BREAKPOINTS.minimal.minCols, rows: BREAKPOINTS.minimal.minRows });
  assert.deepEqual(clampSize(Number.NaN, undefined), { cols: 80, rows: 24 });
  const parent = { x: 0, y: 2, w: 80, h: 16 };
  const r = centeredRect(parent, 200, 100);
  assert.deepEqual(r, parent, '超出父区域时被 clamp 到父区域');
  const s = centeredRect(parent, 20, 6);
  assert.ok(insideRect(s, 80, 24));
  assert.ok(s.x >= parent.x && s.y >= parent.y && s.y + s.h <= parent.y + parent.h);
});
