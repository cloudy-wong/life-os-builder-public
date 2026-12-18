# life-os

本地优先的个人生活与工作管理系统：**纯终端 TUI**，一份 Node.js 内核同时支持 **Windows 10/11 与 Arch Linux**。所有数据保存在本机，无云依赖、无遥测、无运行时 npm 依赖（仅需 Node.js ≥ 20 标准库）。仓库中只保留这两个平台的入口与源码；Android/Termux 与已移除的 Web 版本均不再提供。

> **源码范围**：本目录是 life-os 1.0.0 的实际应用源码（`bin/`、`core/`、`services/`、`features/`、`extensions/`、`platforms/`、`test/` 等），来自 life-os-builder 运行工作区，并已整理为 Windows + Arch Linux 两平台；`dist/`、`coverage/`、`test-results/`、`artifacts/` 是可由脚本重建的产物，不纳入源码版本控制。
>
> **平台交付与验证状态**：`scripts/build-release.mjs` 只构建两个归档：`dist/life-os-windows-1.0.0.zip`、`dist/life-os-arch-1.0.0.tar.gz`，同时生成 `dist/SHA256SUMS.txt` 与 `artifacts/release-manifest.json`，支持 `--verify` 逐字节复算。**Windows 产物已在本机真实安装/运行验证**（`platform_windows: passed`）；**Arch Linux 归档已构建并通过完整性、权限、哈希与可复现校验，但尚未在 Arch 宿主运行验证**（`platform_arch: unverified`），详见 [docs/platforms.md](docs/platforms.md)。

```
任务 · 习惯 · 计划与目标 · 今日待办 · 笔记/日记 · 项目 · 文件 · 代码阅读 · 闹钟 · 全局搜索 · 回收站 · 备份
```

## 特性一览

| 领域 | 能力 |
|---|---|
| 界面外壳 | 统一设计系统（间距/图标/样式语义 token）、自适应多尺寸布局、保留文本的缩放与高频 resize 不崩溃、清晰组件层级（标题栏 / 菜单 / 内容 / 提示 / 状态 / 通知） |
| 导航 | 数字键 `1`–`9`、`0` 与 `-` 直达十一个主视图（`1` 今日、`2` 任务、`3` 习惯、`4` 计划、`5` 笔记、`6` 项目、`7` 文件、`8` 代码、`9` 闹钟、`0` 设置、`-` 回收站）；普通视图 `←/→` 按菜单顺序遍历全部视图并在首尾停止；输入框、表单、列表、编辑区与弹窗内方向键只作用于当前控件 |
| 主题 | 五套 24bit 多色相调色板：**赛博朋克（默认：电光青/霓虹洋红/霓虹绿/珊瑚红/琥珀/紫电）**、书籍（暖纸底 + 酒红/墨绿/靛蓝/赭石）、时尚（曜黑 + 香槟金/玫红/电蓝/薄荷绿/橙）、高对比、经典；语义色区分标题、指标、状态与代码高亮；`Ctrl-T` 循环切换并持久化，关闭颜色时仍以符号与文字区分状态 |
| 今日概览 | 今天到期/逾期任务、今日习惯打卡、今日计划的未完成时间块，一个视图键盘处理 |
| 任务 | 标题、备注、状态、优先级、截止日/计划日、所属项目/目标、标签、子任务、估时、提醒时间；搜索/筛选/排序/快速新建 |
| 习惯 | 每天/工作日/周末/自定义星期；打卡、跳过（必填原因）、撤销、连续天数与完成率、历史详情 |
| 计划与目标 | 日/周/月计划；时间块起止时间、完成、关联任务；目标进度 0–100、短期/长期、截止日期；逾期/过期结转 |
| 笔记 | 普通笔记、日记、随手记；Markdown 编辑器（输入即存草稿，停止输入自动保存）；标签、置顶、日期/类型筛选、草稿恢复 |
| 项目 | 状态（进行中/已暂停/已完成/已归档）、颜色、截止日、里程碑完成度、关联任务/笔记、文件入口 |
| Markdown | 标题、列表、任务列表、表格、引用、代码块/行内代码、分隔线、链接；终端安全渲染，不执行脚本 |
| 文件 | 可配置工作区根目录；目录浏览；新建文件/目录、重命名、移动、删除到回收站；文件名搜索；只读预览（UTF-8/GB18030 等编码、大文件保护） |
| 代码阅读 | 项目文件树（忽略 `.git`、`node_modules`、`.gitignore`）、只读查看、行号、轻量语法着色、项目大纲/统计、项目内文本搜索、跳转行 |
| 闹钟 | 仅一次/每天/工作日/周末/自定义星期；终端内触发提醒、可选手动贪睡 5 分钟、启用/停用；集中管理 |
| 跨切面 | 全局搜索（任务/习惯/笔记/项目/文件）、命令面板、五套主题、Unicode/ASCII 切换、帮助与首次引导、扩展（示例 + 禁用/启用）、回收站 |
| 数据 | 快照 + 追加日志（WAL）崩溃安全存储、单实例锁、schema 迁移、备份/恢复、JSON 导出/导入、Markdown 导出、损坏恢复 |

完整行为说明见 [用户指南](docs/user-guide.md)，质量与验证口径见 [质量说明](docs/quality.md)。

## 快速开始

环境：**Node.js ≥ 20**（开发与验证环境为 Node v24.19.0）。运行期不需要 `npm install`。

```bash
# 在 life-os 源码根目录（本仓库的 life-os/）
node bin/life-os.mjs            # 启动 TUI（需要交互式终端）
node bin/life-os.mjs doctor     # 检查数据目录、schema、revision、可写性
node bin/life-os.mjs version    # 1.0.0
```

首次启动会显示入门引导（自动化/管道驱动时不会自动弹出）。按 `F1` 随时查看帮助，`Ctrl-P` 打开命令面板，`Tab` / `Shift-Tab` 切换视图，`Ctrl-Q` 退出。

各平台安装方式：

- **Windows 10/11**：下载 GitHub Release 中的 `life-os-windows-1.0.0.zip`，解压后运行 `platforms\windows\install.ps1`（用户级安装，无需管理员）；或在本目录执行 `powershell -ExecutionPolicy Bypass -File platforms\windows\install.ps1`。详见 [Windows README](platforms/windows/README.md)。
- **Arch Linux**：下载 GitHub Release 中的 `life-os-arch-1.0.0.tar.gz`，校验后解包并运行 `sh life-os-1.0.0/platforms/arch/install.sh`；也可用包内 `platforms/arch/PKGBUILD`。详见 [Arch Linux README](platforms/arch/README.md)。
- 平台总览、归档内容与校验：[docs/platforms.md](docs/platforms.md)。

## 数据在哪里

| 平台 | 默认数据目录（`LIFE_OS_HOME` / `DSH_LIFEOS_HOME` 可覆盖） |
|---|---|
| Windows 10/11 | `%APPDATA%\life-os` |
| Arch Linux | `${XDG_DATA_HOME:-~/.local/share}/life-os`（可用 `LIFE_OS_HOME` 覆盖） |

数据目录内主要有：`data.json`（快照，含校验和）、`journal.ndjson`（追加日志）、`lock`（单实例锁）、`backups/`（备份）、`files/`（文件工作区元数据/回收站内容）、`extensions/`（用户扩展）、`exports/`。配置在平台配置目录（如 `~/.config/life-os/config.json`），状态/日志在平台状态目录（如 `~/.local/state/life-os/`）。备份、恢复、迁移与回滚见 [docs/backup-restore.md](docs/backup-restore.md)。

## 常用快捷键

| 按键 | 作用 |
|---|---|
| `1`–`9`、`0`、`-` | 直达今日 / 任务 / 习惯 / 计划 / 笔记 / 项目 / 文件 / 代码 / 闹钟 / 设置 / 回收站 |
| `←` / `→` | 普通浏览态按菜单顺序切换视图（不循环）；输入、编辑、树与弹窗中只移动光标或切换当前控件 |
| `Tab` / `Shift-Tab` | 下一个 / 上一个视图 |
| `Ctrl-P` | 命令面板（可搜索执行全部命令） |
| `Ctrl-F` | 全局搜索（Tab 限定类型，Enter 打开结果） |
| `F1` / `?` | 帮助（当前视图快捷键） |
| `Alt-H` | 按键速查 |
| `Ctrl-T` | 切换主题（赛博朋克 → 书籍 → 时尚 → 高对比 → 经典） |
| `Alt-U` | 切换 Unicode / ASCII 符号 |
| `Ctrl-Q` | 退出并落盘 |

视图中还有大量单键操作（新建 `n`、编辑 `e`、删除 `d`、完成 `Space`、搜索 `/` 等）。完整表格见 [docs/shortcuts.md](docs/shortcuts.md)，或应用内按 `F1`。

## 测试与质量

```bash
node scripts/tui-smoke.mjs                 # 真实子进程 80x24 TUI、数字/方向键、主题、多尺寸与 2400 次 resize
node --test test/core/*.test.mjs           # 核心存储/迁移/锁/配置/设计系统/主题/布局
node --test test/features-a/*.test.mjs     # 任务、习惯、计划、今日待办
node --test test/features-b/*.test.mjs     # 笔记、项目、Markdown
node --test test/features-c/*.test.mjs     # 文件、代码阅读、闹钟、搜索、扩展、跨切面视图
node --test test/e2e/*.test.mjs            # 端到端键盘流程（真实子进程 + 重启持久化）
node scripts/lint.mjs                      # 语法/禁用模式/依赖/版本一致性
node scripts/full-tests.mjs                # 全部测试 + V8 覆盖率（核心目录行覆盖 ≥70%）
node scripts/security-scan.mjs             # 秘密/遥测/动态执行/Web 移除/日志脱敏
node scripts/docs-check.mjs                # 文档存在、链接、命令、版本一致性
node scripts/build-release.mjs             # 构建两端产物（Windows zip / Arch Linux tar.gz）、SHA-256 与发布清单
node scripts/build-release.mjs --verify    # 从源码复算并与磁盘产物/清单/校验和比对
```

Windows 真宿主运行验证由 `node platforms/windows/smoke.mjs` 完成；Arch Linux 宿主取证命令是 `node platforms/arch/smoke.mjs`。性能阈值与环境记录见运行目录下的 `artifacts/quality-report.json`（不纳入源码）。质量说明见 [docs/quality.md](docs/quality.md)，安全模型见 [docs/security.md](docs/security.md)，开发说明见 [docs/developer-guide.md](docs/developer-guide.md)。

## 目录结构

```
bin/life-os.mjs            CLI 入口（tui / doctor / version / help）
core/storage/              快照+日志存储、schema 与迁移、锁、备份、配置、日志、路径、错误
core/tui/                  Screen、终端输入解码、设计系统、组件、模态框、主题、布局、命令总线、按键映射
core/app.mjs               App：事件循环、视图/命令注册、渲染、模态框与通知
services/                  领域服务：tasks、habits、planning、daily、notes、projects、files、code、alarms、search
features/                  视图与命令：home、tasks、habits、planning、journal-notes、projects、files、code、alarms、ux-cross-cutting
extensions/                内置示例扩展（只读的问候命令，展示扩展 API）
platforms/                 windows、arch 两端入口 + shared 驱动；两端共用同一份 TUI 内核
scripts/                   回归、检查与发布构建脚本
test/                      core、features-a/b/c 与 e2e、security、a11y、perf 测试
docs/                      用户、快捷键、备份恢复、故障排查、架构、开发、安全、平台、质量、扩展文档
```

## 已知限制（如实说明）

- **平台运行验证状态**：两个发布包均由 `scripts/build-release.mjs` 构建（`dist/life-os-windows-1.0.0.zip`、`dist/life-os-arch-1.0.0.tar.gz`），并通过归档清单、权限位、哈希与 `--verify` 复算。Windows 产物在本机真实安装与冒烟通过（`platform_windows: passed`）；Arch Linux 目前只有源码构建包，尚未在真实 Arch 宿主运行，清单中如实标记为 `unverified`，需在 Arch 宿主运行 `node platforms/arch/smoke.mjs` 取证。
- 闹钟提醒只在应用运行期间触发，通过终端内通知与可选响铃提示；不注册系统级后台定时任务。
- 语法着色为轻量词法级，不是完整解析器；大文件预览/阅读有大小上限并给出提示。
- 数据库为单用户本地文件存储，不支持多进程并发写入（单实例锁会阻止第二个写入进程）。
- 终端能力差异：真彩色与 256 色由环境检测降级为 16 色/无颜色；中文宽字符以终端字体为准。布局按实测行列实时计算，推荐 80×24 及以上，40×12 已验证稳定；最小布局下限 20×6，更小的真实终端只按实际区域安全裁切、不写越界帧。

## 许可证

[MIT](LICENSE)。变更记录见 [CHANGELOG.md](CHANGELOG.md)。
