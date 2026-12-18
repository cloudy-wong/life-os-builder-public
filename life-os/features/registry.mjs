// 特性注册：按视图标签顺序注册所有内置视图（由 App 启动时调用）。
import { registerHome } from './home/index.mjs';
import { registerTasks } from './tasks/index.mjs';
import { registerHabits } from './habits/index.mjs';
import { registerPlanning } from './planning/index.mjs';
import { registerNotes } from './journal-notes/index.mjs';
import { registerProjects } from './projects/index.mjs';
import { registerFiles } from './files/index.mjs';
import { registerCode } from './code/index.mjs';
import { registerAlarms } from './alarms/index.mjs';
import { registerUxCrossCutting } from './ux-cross-cutting/index.mjs';

export async function registerFeatures(ctx) {
  const registered = [];
  const safe = async (name, fn) => {
    try { await fn(ctx); registered.push(name); } catch (err) {
      ctx.app.notify(`扩展/视图加载失败（${name}）：${err && err.message ? err.message : err}`, 'error');
      ctx.app._logError ? ctx.app._logError(err) : null;
    }
  };
  await safe('home', registerHome);
  await safe('tasks', registerTasks);
  await safe('habits', registerHabits);
  await safe('planning', registerPlanning);
  await safe('notes', registerNotes);
  await safe('projects', registerProjects);
  await safe('files', registerFiles);
  await safe('code', registerCode);
  await safe('alarms', registerAlarms);
  await safe('ux-cross-cutting', registerUxCrossCutting);
  return registered;
}
