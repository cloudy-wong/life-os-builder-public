// 跨切面体验：全局搜索、设置、回收站、扩展管理、首次引导。由 features/registry.mjs 在启动时调用。
import path from 'node:path';
import { registerSettings } from './settings.mjs';
import { registerTrash } from './trash-view.mjs';
import { ExtensionHost } from './extensions.mjs';
import { GlobalSearchModal } from './search-modal.mjs';
import { GuidedOnboardingModal, maybeShowOnboarding, hasSeenOnboarding, markOnboardingSeen } from './onboarding.mjs';

export async function registerUxCrossCutting(ctx) {
  const app = ctx.app;
  const store = ctx.store;
  const bus = ctx.bus;

  // 1) 视图（设置、回收站）
  registerSettings(ctx);
  registerTrash(ctx);

  // 2) 扩展宿主：发现扩展目录（项目内置扩展 + 用户数据目录下的扩展），只加载已启用的
  const dirs = [];
  const addDir = (d) => { if (typeof d === 'string' && d && !dirs.includes(d)) dirs.push(d); };
  try { addDir(path.join(app.serviceRoot || process.cwd(), 'extensions')); } catch { /* ignore */ }
  try { addDir(path.join(store.home, 'extensions')); } catch { /* ignore */ }
  const host = new ExtensionHost({ app, dirs });
  app.extHost = host;
  host.discover();
  try { await host.loadEnabled(); } catch (err) {
    app.notify(`扩展加载失败：${err && err.message ? err.message : err}`, 'error');
    if (app._logError) app._logError(err);
  }
  try { host.runDataMigrations(); } catch (err) {
    app.notify(`扩展数据迁移失败：${err && err.message ? err.message : err}`, 'error');
    if (app._logError) app._logError(err);
  }

  // 3) 全局命令：全局搜索（Ctrl-f）、首次引导（可随时在设置/命令面板打开）
  ctx.openOnboarding = async (a) => {
    try { a.openModal(new GuidedOnboardingModal({ store: ctx.store, page: 0 })); } catch (err) { a.showError(err); }
  };
  const reg = (def) => {
    try { return bus.register(def); } catch (err) {
      app.notify(`命令注册失败（${def.id}）：${err && err.message ? err.message : err}`, 'error');
      return null;
    }
  };
  reg({
    id: 'app.search', title: '全局搜索（任务 / 习惯 / 笔记 / 项目 / 文件）', keys: ['Ctrl-f'], group: '全局', views: '*',
    description: '跨任务、习惯、笔记、项目（含里程碑）、文件名与文本内容搜索；Enter 打开对应视图 / 预览文件，Tab 限定类型',
    run: async (a) => { a.openModal(new GlobalSearchModal({ store: ctx.store, app: a })); },
  });
  reg({
    id: 'app.onboarding', title: '首次引导 / 使用说明', keys: [], group: '全局', views: '*',
    description: '打开入门导览：常用按键、视图介绍、数据与隐私说明',
    run: async (a) => { await ctx.openOnboarding(a); },
  });
  reg({
    id: 'app.extension.dirs', title: '查看扩展搜索目录', keys: [], group: '全局', views: '*', hidden: true,
    description: '显示扩展被发现的位置',
    run: async (a) => {
      a.notify(`扩展搜索目录：${dirs.length ? dirs.join('；') : '（无）'}`, 'info');
    },
  });

  // 4) 首次运行引导：数据全新或用户从未关闭过引导时自动显示（config.firstRun=false 可跳过）
  try {
    const config = (ctx.services && ctx.services.config) || (ctx.config) || null;
    // 仅在真实交互终端里自动弹出；管道/自动化驱动（DSH_LIFEOS_FORCE_TUI=1 或 stdout 非 TTY）不打扰，也不会提前写入“已看过”标记。
    const auto = !process.env.DSH_LIFEOS_FORCE_TUI && !!process.stdout.isTTY;
    maybeShowOnboarding(app, { config, auto });
  } catch (err) {
    if (app._logError) app._logError(err);
  }
  return { host };
}

export { ExtensionHost, GlobalSearchModal, GuidedOnboardingModal, hasSeenOnboarding, markOnboardingSeen };
