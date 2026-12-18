// features-a 测试共用工具：固定时钟的 Store、无头 App 与按键驱动。
import { Store } from '../../core/storage/store.mjs';
import { App } from '../../core/app.mjs';
import { createCoreBus } from '../../core/registry.mjs';
import { registerFeatures } from '../../features/registry.mjs';

/** 以本地时间构造日期；dateKey 形如 2026-03-02。 */
export function at(dateKey, hour = 9, minute = 0) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d, hour, minute, 0, 0);
}

/** 用可控时钟打开数据目录；clock.current 可随时改写来模拟跨天。 */
export function openWithClock(home, dateKey = '2026-03-02') {
  const clock = { current: at(dateKey) };
  const store = Store.open({ home, now: () => new Date(clock.current) });
  return { store, clock };
}

/** 无头 App：不接 TTY、不启动键盘循环，直接驱动 onKey 与 render。 */
export async function headlessApp(store, { cols = 100, rows = 30 } = {}) {
  const app = new App({ store, bus: createCoreBus(), interactive: false, cols, rows, env: {}, stdout: { write() {} } });
  await registerFeatures(app.ctx);
  await app.setInitialView(null);
  app.running = true;
  return app;
}

export function screenText(app) {
  return app.render().toText();
}

export async function typeText(app, text) {
  for (const ch of text) await app.onKey(ch);
}

export async function press(app, ...keys) {
  for (const k of keys) await app.onKey(k);
}

export function lastNotice(app) {
  return app.notifications[app.notifications.length - 1] || null;
}
