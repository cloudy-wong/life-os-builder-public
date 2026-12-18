// 核心命令注册：应用级命令（退出、命令面板、帮助、主题）。
import { CommandBus } from './tui/command-bus.mjs';

export function createCoreBus() {
  const bus = new CommandBus();

  bus.register({
    id: 'app.palette', title: '打开命令面板', keys: ['Ctrl-p'], group: '通用', views: '*',
    description: '搜索并执行任意可用命令（当前视图的命令也可用）',
    run: async (app) => app.openPalette(),
  });
  bus.register({
    id: 'app.help', title: '帮助（当前视图快捷键与命令）', keys: ['F1'], group: '通用', views: '*',
    description: '按分组列出当前视图可用的全部命令与按键',
    run: async (app) => app.showHelp(),
  });
  bus.register({
    id: 'app.help.keys', title: '按键速查', keys: ['Alt-h'], group: '通用', views: '*', hidden: true,
    description: '显示通用按键速查',
    run: async (app) => app.showKeyRef(),
  });
  bus.register({
    id: 'app.quit', title: '退出 life-os', keys: ['Ctrl-q'], group: '通用', views: '*',
    description: '保存并退出应用（正在计时会保存剩余进度）',
    run: async (app) => app.stop(),
  });
  bus.register({
    id: 'app.theme.toggle', title: '切换主题（赛博朋克 / 书籍 / 时尚 / 高对比 / 经典）', keys: ['Ctrl-t'], group: '通用', views: '*',
    description: '按顺序循环内置主题（默认赛博朋克），偏好写入设置',
    run: async (app) => app.toggleTheme(),
  });
  bus.register({
    id: 'app.unicode.toggle', title: '切换 Unicode / ASCII 符号', keys: ['Alt-u'], group: '通用', views: '*',
    description: '无 Nerd Font 或终端不支持 Unicode 时切到 ASCII 符号',
    run: async (app) => app.toggleUnicode(),
  });
  bus.register({
    id: 'app.refresh', title: '刷新当前视图', group: '通用', views: '*',
    description: '从磁盘重新读取数据并重绘',
    run: async (app) => app.refreshAll(),
  });
  bus.register({
    id: 'app.nextView', title: '下一个视图', keys: ['Tab'], group: '导航', views: '*',
    description: '按标签顺序切换到下一个视图（循环）',
    run: async (app) => app.cycleView(1),
  });
  bus.register({
    id: 'app.prevView', title: '上一个视图', keys: ['Shift-Tab'], group: '导航', views: '*',
    description: '按标签顺序切换到上一个视图（循环）',
    run: async (app) => app.cycleView(-1),
  });
  bus.register({
    id: 'app.version', title: '关于 life-os', keys: ['Alt-v'], group: '通用', views: '*', hidden: true,
    description: '显示版本与数据目录',
    run: async (app) => app.showAbout(),
  });

  return bus;
}
