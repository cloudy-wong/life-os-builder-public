// 性能与容量测试：1 万条任务下的交互、搜索与桌面启动时间，实测结果写入 test-results/perf-results.json。
// 门槛来自冻结验收：桌面启动 ≤ 3000ms；1 万条任务交互 ≤ 200ms；搜索 ≤ 1000ms。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Store } from '../../core/storage/store.mjs';
import { App } from '../../core/app.mjs';
import { createCoreBus } from '../../core/registry.mjs';
import { registerFeatures } from '../../features/registry.mjs';
import { toggleDone } from '../../services/tasks.mjs';
import { searchAll } from '../../services/search.mjs';
import { VirtualTerminal } from '../../scripts/tui-smoke.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', 'life-os.mjs');
const RESULTS_FILE = path.join(ROOT, 'test-results', 'perf-results.json');
const N = 10000;
const THRESHOLDS = { desktop_startup_ms: 3000, interaction_ms_at_10000: 200, search_ms_at_10000: 1000 };

function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ } });
  return dir;
}
const round = (x) => Math.round(x * 100) / 100;
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function timeSync(fn) { const t0 = performance.now(); const r = fn(); return { ms: performance.now() - t0, result: r }; }
async function timeAsync(fn) { const t0 = performance.now(); const r = await fn(); return { ms: performance.now() - t0, result: r }; }
function environment() {
  const cpus = os.cpus();
  return {
    platform: process.platform, arch: process.arch, os: os.version(), release: os.release(),
    cpu: cpus.length ? cpus[0].model : 'unknown', cpuCount: cpus.length,
    totalMemMB: Math.round(os.totalmem() / 1048576), node: process.version,
    coverage: Boolean(process.env.NODE_V8_COVERAGE),
  };
}
/** 合并写入实测结果；任何一次运行都保留最新的环境、方法与样本。 */
function saveResults(section, details) {
  fs.mkdirSync(path.dirname(RESULTS_FILE), { recursive: true });
  let current = {};
  try { current = JSON.parse(fs.readFileSync(RESULTS_FILE, 'utf8')); } catch { current = {}; }
  current.schema_version = 1;
  current.measured_at = new Date().toISOString();
  current.environment = environment();
  current.dataset = { tasks: N };
  current.thresholds = THRESHOLDS;
  current.method = {
    interaction: '1 万条任务数据集中，调用服务层 toggleDone 完成一次真实事务提交（含 journal 落盘）的中位耗时；另记录 80x24 任务视图完整渲染的中位耗时',
    search: '1 万条任务数据集中，searchAll(store, "09999") 命中唯一任务的中位耗时',
    startup: 'spawn 真实 bin/life-os.mjs 进程（DSH_LIFEOS_FORCE_TUI=1，无覆盖率插桩），从 spawn 到 80x24 虚拟终端首帧出现「今日概览」的耗时，取 2 次中位数',
  };
  current.measured = { ...(current.measured || {}), ...section };
  current.details = { ...(current.details || {}), ...details };
  fs.writeFileSync(RESULTS_FILE, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
}

test('1 万条任务：事务交互、任务视图渲染与全局搜索延迟满足门槛', { timeout: 180000 }, async (t) => {
  const home = tmpDir(t, 'lifeos-perf-');
  const store = Store.open({ home });
  t.after(() => { try { store.close(); } catch { /* 已关闭 */ } });

  const priorities = ['low', 'medium', 'high', 'urgent'];
  const seed = timeSync(() => store.transaction((tx) => {
    for (let i = 0; i < N; i += 1) {
      const id = `perf-${String(i).padStart(5, '0')}`;
      tx.put('tasks', {
        id, title: `性能测试任务 ${String(i).padStart(5, '0')} 关键词${i % 7}`, notes: i % 9 === 0 ? '性能测试备注' : '',
        status: i % 10 === 0 ? 'done' : 'open', priority: priorities[i % 4], tags: ['perf', `g${i % 5}`], order: i,
      });
    }
  }));
  assert.equal(store.list('tasks').length, N);

  // 交互：真实事务提交（切换完成状态），每次含 journal 落盘。
  const interactionRuns = [];
  for (let k = 0; k < 9; k += 1) {
    const id = `perf-${String(k * 10 + 1).padStart(5, '0')}`; // 这些任务初始为 open
    let ms;
    ({ ms } = await timeAsync(async () => { toggleDone(store, id); }));
    interactionRuns.push(ms);
  }
  const interactionMedian = median(interactionRuns);

  // 渲染：80x24 终端尺寸下完整绘制任务视图。
  const app = new App({ store, bus: createCoreBus(), interactive: false, cols: 80, rows: 24, env: {}, stdout: { write() {} } });
  await registerFeatures(app.ctx);
  await app.setInitialView(null);
  app.running = true;
  await app.activateView('tasks');
  const renderRuns = [];
  for (let k = 0; k < 6; k += 1) {
    const { ms, result } = timeSync(() => app.render().toText());
    assert.match(result, /任务/);
    renderRuns.push(ms);
  }
  const renderMedian = median(renderRuns);

  // 搜索：覆盖 1 万条任务标题/标签/备注的全局搜索。
  const searchRuns = [];
  let hits = [];
  for (let k = 0; k < 5; k += 1) {
    const { ms, result } = timeSync(() => searchAll(store, '09999'));
    hits = result.items;
    searchRuns.push(ms);
  }
  assert.ok(hits.some((x) => x.type === 'task' && x.id === 'perf-09999'), '搜索应命中唯一目标任务');

  assert.ok(interactionMedian <= THRESHOLDS.interaction_ms_at_10000, `1 万条任务交互中位耗时 ${interactionMedian.toFixed(1)}ms 应 ≤ 200ms`);
  assert.ok(renderMedian <= THRESHOLDS.interaction_ms_at_10000, `1 万条任务视图渲染中位耗时 ${renderMedian.toFixed(1)}ms 应 ≤ 200ms`);
  const searchMedian = median(searchRuns);
  assert.ok(searchMedian <= THRESHOLDS.search_ms_at_10000, `1 万条任务搜索中位耗时 ${searchMedian.toFixed(1)}ms 应 ≤ 1000ms`);

  saveResults(
    { interaction_ms_at_10000: round(interactionMedian), search_ms_at_10000: round(searchMedian) },
    {
      seed_ms: round(seed.ms), interaction_runs_ms: interactionRuns.map(round), render_runs_ms: renderRuns.map(round),
      search_runs_ms: searchRuns.map(round), render_ms_at_10000: round(renderMedian),
    },
  );
  console.log(`[perf] 任务数=${N} 交互中位=${interactionMedian.toFixed(1)}ms 渲染中位=${renderMedian.toFixed(1)}ms 搜索中位=${searchMedian.toFixed(1)}ms`);
});

test('桌面启动：真实 TUI 进程在 3 秒内呈现首帧今日概览', { timeout: 60000 }, async (t) => {
  const home = tmpDir(t, 'lifeos-startup-');
  const startupRuns = [];

  for (let run = 0; run < 2; run += 1) {
    const vt = new VirtualTerminal(80, 24);
    const env = { ...process.env, DSH_LIFEOS_FORCE_TUI: '1', DSH_LIFEOS_HOME: home, DSH_LIFEOS_NO_COLOR: '1', NO_COLOR: '1', NODE_V8_COVERAGE: '' };
    let stderr = '';
    let exited = null;
    const child = spawn(process.execPath, [BIN], { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { if (exited === null) vt.feed(chunk); });
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdin.on('error', () => {});
    const exitPromise = new Promise((resolve) => { child.on('exit', (code, signal) => { exited = { code, signal }; resolve({ code, signal }); }); });
    t.after(() => { try { child.kill(); } catch { /* 已退出 */ } });

    const t0 = performance.now();
    let firstFrameMs = null;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (exited !== null) break;
      if (vt.text().includes('今日概览')) { firstFrameMs = performance.now() - t0; break; }
      await new Promise((r) => setTimeout(r, 10));
    }
    if (firstFrameMs === null) {
      try { child.kill(); } catch { /* 已退出 */ }
      assert.fail(`TUI 未在 8 秒内呈现首帧（exit=${JSON.stringify(exited)} stderr=${stderr.slice(0, 600)}）`);
    }
    startupRuns.push(firstFrameMs);

    // 验证进程可正常退出（Ctrl-q），再进入下一轮。
    child.stdin.write('\x11');
    const exit = await Promise.race([exitPromise, new Promise((r) => setTimeout(() => r({ timeout: true }), 6000))]);
    if (exit.timeout) { try { child.kill(); } catch { /* 已退出 */ } }
    assert.equal(exit.code, 0, `TUI 启动后应可正常退出（stderr=${stderr.slice(0, 400)}）`);
  }

  const startupMedian = median(startupRuns);
  assert.ok(startupMedian <= THRESHOLDS.desktop_startup_ms, `桌面启动中位耗时 ${startupMedian.toFixed(1)}ms 应 ≤ 3000ms`);
  saveResults({ desktop_startup_ms: round(startupMedian) }, { startup_runs_ms: startupRuns.map(round) });
  console.log(`[perf] 启动中位=${startupMedian.toFixed(1)}ms 样本=${startupRuns.map((x) => x.toFixed(0)).join(',')}ms`);
});
