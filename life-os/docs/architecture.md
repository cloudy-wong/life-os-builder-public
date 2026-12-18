# 架构说明

life-os 1.0.2 是单一 Node.js 内核的本地优先 TUI 应用：零运行时 npm 依赖，仅用标准库；**交付 Windows 10/11、Arch Linux 两端纯终端 TUI 发布包**，两端共用同一份内核，只在平台入口/数据目录/安装包装上适配。Windows 已在本机真实验证；Arch Linux 已构建归档并写入发布清单，但尚未在对应宿主运行验证（`unverified`）。Android/Termux 与 Web 版本已移除。

## 1. 分层

```
bin/life-os.mjs        CLI：tui（默认）/ doctor / version / help
core/
  storage/             快照+日志存储、schema 迁移、单实例锁、备份、配置、日志脱敏、路径、错误
  tui/                 Screen、终端输入解码（input.mjs）、设计系统（design-tokens/components/widgets）、主题、布局、命令总线、模态框
  app.mjs              事件循环、视图/命令注册、渲染、resize 防抖、模态栈、通知
services/              领域服务（任务、习惯、计划、今日待办、笔记、项目、文件、代码、闹钟、搜索）
features/              视图与命令注册（home、tasks、habits、planning、journal-notes、projects、files、code、alarms、ux-cross-cutting）
extensions/            只读示例扩展
platforms/             windows、arch 两端入口；shared 驱动
```

领域服务大多为 `(store, ...)` 纯函数式接口，通过 `store.transaction` 写入；没有全局可变业务状态，视图只描述如何绘制。

## 2. 存储与迁移

- `core/storage/store.mjs`：打开时读取并校验 `data.json` 快照，重放 `journal.ndjson` 追加日志；写入走快照+日志的原子落盘，并保留备份回退。单实例锁防止两个写入进程并发。
- `core/storage/schema.mjs` 与 `migrations.mjs`：当前 schema v4；旧版本按真实迁移链升级。
- `core/storage/backup.mjs`、`config.mjs`、`logger.mjs`、`paths.mjs`：备份/恢复、配置合并（数据目录、根目录、主题、Unicode 等）、日志脱敏、平台路径。

## 3. TUI 渲染与设计系统

- `Screen(cols, rows)` 是虚拟屏幕缓冲：`put(x,y,text,style)`、`fill`、`box`、`toAnsi()`、`toText()`。所有写入按显示宽度计算（CJK 宽字符占 2 列，截断不越界；保证不写出宽字符半格）。
- `core/tui/design-tokens.mjs`：间距、图标（Unicode/ASCII 两套）、颜色角色与文字层级的语义 token。
- `core/tui/theme.mjs`：五套主题——`cyberpunk`（默认赛博朋克）、`book`（书籍，暖纸护眼）、`fashion`（时尚）、`high-contrast`（高对比）、`default`（经典）。主题只负责角色到样式的映射；颜色不是唯一信号，状态同时有文字/符号。
- `core/tui/components.mjs` 与 `widgets.mjs`：可复用组件（Text、Divider、Badge、Panel、ModalShell、ScrollList、ButtonHint、TopMenu、StatusBar、HintBar、TitleBar 等），统一组件等级与间距。
- `core/tui/layout.mjs`：依据实测 `cols/rows` 计算标题栏、菜单、通知、内容与提示栏的矩形（`clampSize`、`breakpointFor`、`computeLayout`、`centeredRect`、`insideRect`），不写死行列；App 在 `onResize` 中 clamp 到最小稳定尺寸并通过 `_scheduleResizeFlush` 做 80ms 尾沿防抖（每次 resize 重置计时，期间周期 tick 不重绘整帧），尺寸安静后按新尺寸整帧重绘一次，每次绘制重新裁切；用于规避旧版 Windows conhost 在“连续 resize + 高频全屏 VT 重绘”下的崩溃。
- `app.mjs` 的渲染管线先清屏，再依次绘制外壳与当前视图/弹窗，最后 `toAnsi()` 写出。视图的 `box.w/h` 越界不会写到屏幕外。

## 4. 导航与输入

- `core/tui/input.mjs` 解码终端按键（方向键、Tab、Shift-Tab、Ctrl 组合、Alt 组合、宽字符输入），输出统一按键名。
- `App.handleKey` 优先交给模态框；无模态时：全局键（`Ctrl-Q/P/F/T/U`、F1、数字 `1`–`9`、`0` 与 `-` 直达主视图/回收站）；普通浏览态 `←/→` 按菜单顺序遍历全部 11 个视图并在首尾停止；其余交给当前视图或命令映射。
- 视图可在 `handleKey` 中声明要吞掉的方向键（表单、编辑区、列表、文件树、阅读器定位），此时方向键只作用于当前控件。输入框/textarea 有光标模型（左右/Home/End/删除/退格/插入），保存后持久化。
- 弹窗（确认、文本表单、列表选择、消息/错误）由 `core/tui/modals.mjs` 统一渲染与处理，尺寸由屏幕计算并 clamp 到可见区域。

## 5. 命令与视图

- 命令总线集中注册命令（id、标题、动作、可用性），命令面板 `Ctrl-P` 可搜索并执行；视图快捷键经同一路由，避免分散的隐式入口。
- 视图接口：`id, title, render(app, screen, box), handleKey(key, app), hints(app), getHelp(app)`，可选 `activate/deactivate/onTick`。`features/registry.mjs` 按菜单顺序注册视图（今日、任务、习惯、计划、笔记、项目、文件、代码、闹钟等，回收站/设置与工具视图另行接入）。
- 今日概览聚合到期/逾期任务、今日习惯与计划时间块；新建、完成、搜索、筛选、回收站、导入导出均通过对应服务落盘。

## 6. 安全姿态与限制

- 纯本地：不发起网络请求，不收集遥测，不执行用户输入作为代码（无 `eval`/`new Function`）。
- 文件视图只在已登记根目录内解析，拒绝 `..` 与越界符号链接；文件内容只读预览并按编码解码，Markdown 仅作安全文本渲染。
- 闹钟仅应用运行期间触发；单用户本地存储，单实例锁阻止第二个写入进程。
