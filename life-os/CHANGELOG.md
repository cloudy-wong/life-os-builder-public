# 变更记录（CHANGELOG）

格式遵循 Keep a Changelog 的惯例；版本遵循语义化版本。

## [1.0.1] — 2026-12-18

修复首次发布后实测发现的 Windows 安装与冒烟测试问题；应用功能、数据格式与两平台范围不变。

### 修复

- **Windows 安装器默认写入用户 PATH**：`platforms/windows/install.ps1` 安装到当前用户目录后，默认把 `<InstallDir>` 追加到当前用户的 `Path`（不修改系统 PATH、不请求管理员），并提示打开新终端后运行 `life-os`。`-NoAddToPath` 可显式跳过这项修改；旧的 `-AddToPath` 仍可传入以兼容已有脚本，但不再需要。
- **安装冒烟不污染真实 PATH**：`platforms/windows/smoke.mjs` 调用安装器时显式传入 `-NoAddToPath`，临时安装仍被完整验证，但不修改运行者的用户 PATH。
- **冒烟断言与现行界面一致**：`scripts/tui-smoke.mjs`、`platforms/shared/tui-driver.mjs` 与 Windows/Arch Linux 冒烟不再等待旧版文案（如 `共 0 项`、`筛选:`、`模式:`），改为识别当前界面真实的页头、`进行中 N` 计数、`本周期 0 个计划`、`共 0 篇` 等文本。应用行为与断言意图不变。

## [1.0.0] — 2026-12-18

首个生产级版本。单 Node.js 内核（≥20，零运行时 npm 依赖），**纯终端 TUI**。只交付 Windows 10/11 与 Arch Linux 两端发布产物；Windows 已在本机真实验证，Arch Linux 产物已构建但尚未在对应宿主运行验证。源码与发布范围均只保留这两个平台，Android/Termux 与 Web 版本已移除。

### 新增

- **存储内核**：`data.json` 快照（内嵌校验和）+ `journal.ndjson` 追加日志的崩溃安全存储；原子写入与备份回退；启动时快照/日志损坏恢复；单实例锁（含陈旧锁检测与 `doctor --fix-lock`）；schema 版本与真实迁移链（v1→v2→v3→v4）；`backups/` 自动备份、列出与恢复；JSON 导出/导入（合并/覆盖）；Markdown 导出。
- **领域服务**：任务（状态/优先级/截止/项目/目标/标签/子任务/估时/提醒/搜索筛选排序）、习惯（频率/打卡/跳过/撤销/连续/统计/历史）、计划与目标（日/周/月时间块、结转、进度）、今日待办聚合、笔记（自动保存草稿/时间戳/标签/置顶/搜索）、项目与里程碑、文件与文件夹（受控根目录、安全解析、回收站、编码预览）、代码与项目阅读（文件树/语言/着色/大纲/统计/搜索/跳行）、闹钟（重复规则/触发/贪睡）、全局搜索。
- **设计系统与 TUI 外壳**：设计 token（间距/图标/颜色角色/文字层级）、主题定义（赛博朋克默认、书籍、时尚、高对比、经典五套）、可复用组件（TitleBar、TopMenu、HintBar、StatusBar、Panel、Badge、EmptyState、KeyValue 等）与组件层级；真实终端尺寸变化的 clamp 与确定性重排、高频 resize 防抖；备用屏幕、中文宽字符、数字直达、左右键视图导航、输入/表单/弹窗按键语义隔离、命令总线与命令面板、帮助与按键速查、Unicode/ASCII 切换、通知/错误模态与首次引导。
- **视图**：今日、任务、习惯、计划、笔记、项目、文件、代码、闹钟、回收站、设置；全部关键操作可仅用键盘完成。
- **跨切面**：全局搜索（Ctrl-F）、命令面板（Ctrl-P）、五套主题循环切换（Ctrl-T）、设置中心（外观/根目录/扩展/备份/导入导出/关于）、扩展宿主与示例扩展（加载失败隔离、可禁用）、回收站（恢复/彻底删除/清空）。
- **平台入口与两端发布包**：Windows 启动器（`life-os.cmd`）与 PowerShell 用户级安装脚本，可复现 `life-os-windows-1.0.0.zip`；Arch Linux `install.sh`/`PKGBUILD`，可复现 `life-os-arch-1.0.0.tar.gz`。两端产物均写入 `dist/SHA256SUMS.txt` 与 `artifacts/release-manifest.json`，由 `scripts/build-release.mjs` 生成并 `--verify` 逐字节复算；Windows 在本机通过安装/运行冒烟，Arch Linux 未在对应宿主运行验证，清单如实标记 `unverified`。
- **质量**：真实子进程 TUI 冒烟（默认主题、数字键、方向键上下文、多尺寸、2400 次 resize、持久化）、端到端键盘流程测试、性能基准、无障碍/设计系统/主题/布局单测、安全测试与扫描、文档检查、覆盖率门、Windows 安装与启动器冒烟，以及真实 conhost 窗口连续缩放/最大化还原压力测试（Win32 驱动，记录控制台类型、尺寸序列与真实 Ctrl-C 退出码）。

### 变更

- 菜单导航：数字 `1`–`9`、`0` 直达视图；普通视图 `←/→` 按菜单顺序切换并在边界停止；输入、编辑、树、弹窗内方向键仅作用于当前控件。
- 二级菜单统一为可操作的外壳组件：全部 11 个视图共用同一菜单栏，筛选/模式/周期是可直接选择的按钮；`F2` 聚焦后支持方向键、首尾键、执行与禁用原因提示，鼠标式摆设改为完整键盘操作，溢出项随焦点滑动并在窄终端回退到全部命令面板。
- 主题体系统一：二级菜单激活态与顶栏、列表选中复用同一组交互色；代码阅读区改用当前主题的 `codeSurface` / `codeActiveLine` 语义表面，清除了当前行里混入的旧选中底色与反色行号。
- 主题默认改为「赛博朋克」；`Ctrl-T` 在赛博朋克 → 书籍 → 时尚 → 高对比 → 经典之间循环并持久化。
- 表单文本字段支持光标移动与中间插入/删除（←/→/Home/End/Delete/Backspace），textarea 支持 Enter 换行。
- 终端缩放与 resize 不再写死行列：按实测 cols/rows 计算布局与面板尺寸；下拉到最小布局 20×6，更小时按真实区域安全裁切。高频连续 resize 改为 80ms 尾沿防抖，拖动期间不向旧视口写整帧、周期刷新也不打断防抖，尺寸稳定后重绘一次；修复旧版 Windows conhost 在快速缩放窗口时崩溃退出的问题。

### 修复

- 修正 `scripts/tui-smoke.mjs`、`platforms/shared/tui-driver.mjs` 及 Windows/Arch 平台冒烟脚本中沿用旧版任务页文案的等待条件：改为识别现行页头 `全部任务 · 排序`、顶部工具栏的 `进行中 N` 计数，以及计划页 `本周期 0 个计划`、笔记页 `共 0 篇` 等当前界面文本；应用行为与断言意图（导航、建档、完成、计数更新与持久化）不变。

### 移除

- 删除 `platforms/web`（服务端、客户端、登录页、样式与冒烟脚本）、`web` 子命令、发布清单中的 Web 产物与构建分支，以及 Web 专属测试/文档章节。
- 移除 `platforms/android`、`install-termux.sh` 与触屏按键示例、Android/Termux 数据目录分支与 `isTermux` 辅助、Android 发布规格/归档及对应文档；源码与发布只保留 Windows、Arch Linux 两端。

### 已知限制

- Arch Linux 发布包已构建并通过归档完整性、可执行权限、哈希与可复现校验，但本机为 Windows，未在真实 Arch 宿主运行；`release-manifest.json` 中状态为 `unverified`，不伪造平台运行证据。可在 Arch 宿主运行 `node platforms/arch/smoke.mjs` 取证。
- 闹钟仅在应用运行期间提示；不注册系统后台任务。

### 变更记录约定

- 新增：`### 新增`；变更：`### 变更`；修复：`### 修复`；移除：`### 移除`；安全：`### 安全`。
- 版本号与 `package.json`、`core/app.mjs` 的 `APP_VERSION` 保持一致，由 `scripts/lint.mjs`、`scripts/build-release.mjs` 与 `scripts/docs-check.mjs` 校验。
