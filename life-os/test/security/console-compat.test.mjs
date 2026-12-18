// 回归：旧式 Windows 控制台把歧义宽度符号画成两列时，底行不得溢出触发整屏上滚、吞掉标题栏。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Screen, isLegacyWindowsConsole, stringWidth } from '../../core/tui/screen.mjs';
import { frameToAnsi } from '../../core/terminal.mjs';

function plainRows(ansi) {
  const noSgr = ansi.replace(/\x1b\[[0-9;]*m/g, '');
  return noSgr.split(/\x1b\[\d+;1H/).slice(1).map((row) => row.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''));
}

test('旧式 Windows 控制台检测：仅真实 TTY 且无现代终端标记时启用，可显式覆盖', () => {
  const tty = { isTTY: true };
  assert.equal(isLegacyWindowsConsole({}, tty, 'win32'), true);
  assert.equal(isLegacyWindowsConsole({}, { isTTY: false }, 'win32'), false);
  assert.equal(isLegacyWindowsConsole({}, tty, 'linux'), false);
  for (const key of ['WT_SESSION', 'TERM_PROGRAM', 'ANSICON']) {
    assert.equal(isLegacyWindowsConsole({ [key]: 'modern' }, tty, 'win32'), false, `${key} 应识别为现代终端`);
  }
  assert.equal(isLegacyWindowsConsole({ ConEmuANSI: 'ON' }, tty, 'win32'), false);
  assert.equal(isLegacyWindowsConsole({ DSH_LIFEOS_LEGACY_CONSOLE: '1' }, { isTTY: false }, 'linux'), true);
  assert.equal(isLegacyWindowsConsole({ DSH_LIFEOS_LEGACY_CONSOLE: '0', WT_SESSION: 'modern' }, tty, 'win32'), false);
});

test('底行兼容裁剪：保留标题与正文，只舍弃会被旧控制台算超宽的尾部填充', () => {
  const screen = new Screen(20, 4);
  screen.put(0, 0, 'TOP TITLE', 20);
  // 两种中文字符按通用宽度占 18 列，两个光标签各计 1 列，末尾填充到 20 列。
  // 但真实中文 conhost 中光标签各占 2 列：通用布局 20 列，实际会变 22 列并触发上滚。
  const bottom = '就绪 · 数据 · 命令  ';
  assert.equal(stringWidth(bottom), 20);
  const bottomRow = screen.rows - 1;
  screen.put(0, bottomRow, bottom, 20);

  const regular = plainRows(screen.toAnsi({ color: false }));
  assert.equal(regular[0].trimEnd(), 'TOP TITLE');
  assert.equal(regular[bottomRow], bottom, '默认/现代终端序列化保持原样（含原有填充）');

  const safe = plainRows(screen.toAnsi({ color: false, legacyBottom: true }));
  assert.equal(safe[0], regular[0], '标题栏不受底行兼容裁剪影响');
  assert.equal(safe[bottomRow], '就绪 · 数据 · 命令', '舍去两列填充，避免旧 conhost 上溢出一行');
  assert.ok(stringWidth(safe[bottomRow]) <= 20);
  assert.equal(screen.toAnsi(), screen.toAnsi({ legacyBottom: false }), '默认行为不变');
  assert.equal(frameToAnsi(screen, { color: false, legacyBottom: true }), `\x1b[H${screen.toAnsi({ color: false, legacyBottom: true })}\x1b[0m`);
});

test('底行兼容裁剪：无足够填充时按保守宽度截断尾部，任何非 ASCII 单列字符不另算超限', () => {
  const screen = new Screen(20, 3);
  const crowded = '·'.repeat(10) + 'ABCDEFGHIJ';
  assert.equal(stringWidth(crowded), 20);
  screen.put(0, screen.rows - 1, crowded, 20);
  const safe = plainRows(screen.toAnsi({ color: false, legacyBottom: true }));
  // 每个光标签在旧控制台可能占两列，预算 20 列最多容纳前十列符号。
  assert.equal(safe[screen.rows - 1], '·'.repeat(10));
  assert.equal(plainRows(screen.toAnsi({ color: false }))[screen.rows - 1], crowded);

  const cjk = new Screen(20, 3);
  const full = '数据命令数据命令数据'; // 10 个全角字模型/实际均为 20 列，不存在歧义宽度
  assert.equal(stringWidth(full), 20);
  cjk.put(0, cjk.rows - 1, full, 20);
  assert.equal(plainRows(cjk.toAnsi({ color: false, legacyBottom: true }))[cjk.rows - 1], full);
});
