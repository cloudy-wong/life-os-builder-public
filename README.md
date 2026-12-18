# life-os

[![GitHub Release](https://img.shields.io/github/v/release/cloudy-wong/life-os-builder-public?display_name=tag&sort=semver)](https://github.com/cloudy-wong/life-os-builder-public/releases/tag/v1.0.0)
[![License: MIT](https://img.shields.io/github/license/cloudy-wong/life-os-builder-public)](LICENSE)
![Node.js ≥ 20](https://img.shields.io/badge/Node.js-%E2%89%A520-339933)
![Platforms: Windows 10/11 | Arch Linux](https://img.shields.io/badge/platform-Windows%2010%2F11%20%7C%20Arch%20Linux-4D4D4D)

一个跑在终端里的本地生活管理系统。任务、习惯、计划、笔记、项目和文件都能在同一个窗口里离线处理；数据保存在自己的电脑上，不需要账号，也没有云同步或遥测。

支持 **Windows 10/11** 和 **Arch Linux**，只需要 **Node.js 20 或更高版本**，没有第三方 npm 依赖。

这个仓库还包含 [life-os-builder](builder/README.md)：一套让 DSH 按阶段重新生成 life-os 的工具。

## 安装

### 下载安装包

最新版本是 [v1.0.0](https://github.com/cloudy-wong/life-os-builder-public/releases/tag/v1.0.0)：

| 系统 | 下载 | 说明 |
|---|---|---|
| Windows 10/11 | [`life-os-windows-1.0.0.zip`](https://github.com/cloudy-wong/life-os-builder-public/releases/download/v1.0.0/life-os-windows-1.0.0.zip) | 应用、启动器和用户级安装脚本 |
| Arch Linux | [`life-os-arch-1.0.0.tar.gz`](https://github.com/cloudy-wong/life-os-builder-public/releases/download/v1.0.0/life-os-arch-1.0.0.tar.gz) | 应用、`install.sh` 和 `PKGBUILD` |

安装前请确认 `node --version` 不低于 20。

**Windows：** 在 PowerShell 中解压并运行安装脚本。它会装到当前用户目录，不需要管理员权限：

```powershell
Expand-Archive .\life-os-windows-1.0.0.zip -DestinationPath .
powershell -NoProfile -ExecutionPolicy Bypass -File .\life-os-1.0.0\platforms\windows\install.ps1
```

安装后的启动器位于 `%LOCALAPPDATA%\Programs\life-os\life-os.cmd`。也可以不安装，直接运行解压目录里的 `platforms\windows\life-os.cmd`。脚本支持 `-InstallDir`、`-DataDir` 和 `-AddToPath`，详见 [Windows 说明](life-os/platforms/windows/README.md)。

**Arch Linux：** 从发布页同时下载 `SHA256SUMS.txt`，校验后解包并运行安装脚本：

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
tar -xzf life-os-arch-1.0.0.tar.gz
sh life-os-1.0.0/platforms/arch/install.sh
```

脚本会在 `~/.local/bin/life-os` 生成启动器；如果该目录不在你的 `PATH` 中，需要自行加入。包内也有 `platforms/arch/PKGBUILD`，但当前版本没有在真实 Arch 系统上执行过 `makepkg`，详见 [Arch Linux 说明](life-os/platforms/arch/README.md)。

### 从源码运行

克隆后不需要安装依赖：

```bash
git clone https://github.com/cloudy-wong/life-os-builder-public.git
cd life-os-builder-public/life-os
node bin/life-os.mjs doctor
node bin/life-os.mjs
```

启动后按 `F1` 查看帮助，`Ctrl-Q` 退出。开发和测试命令见 [life-os 的 README](life-os/README.md)。

## 能做什么

- **安排每一天：** 今日概览、任务与子任务、习惯打卡、日/周/月计划、目标进度、项目与里程碑、一次性或重复的终端闹钟。
- **记录和查找：** 普通笔记与日记、Markdown 编辑和阅读、标签与置顶、全局搜索、命令面板。
- **管理自己的文件：** 可配置的工作区目录，新建、移动、重命名、浏览器式预览、删除到回收站，以及对代码项目的只读浏览、大纲和文本搜索。
- **不怕数据丢失：** 快照加上追加日志（WAL）、单实例锁、数据库结构迁移、备份与恢复、JSON 导入导出、Markdown 导出和损坏恢复。
- **按自己的习惯使用：** 11 个主视图、5 套主题、Unicode/ASCII 符号切换、可开关的扩展示例、首次引导。

常用快捷键：`1`–`9`、`0` 切换视图，`Ctrl-P` 打开命令面板，`Ctrl-F` 全局搜索，`Ctrl-T` 切换主题。完整列表见 [快捷键说明](life-os/docs/shortcuts.md)。

数据默认保存在：

- Windows：`%APPDATA%\life-os`
- Arch Linux：`${XDG_DATA_HOME:-~/.local/share}/life-os`

两种系统都可以用 `LIFE_OS_HOME` 指定其他位置。备份、恢复和迁移方法见 [备份与恢复](life-os/docs/backup-restore.md)。

## 仓库结构

```text
.
├── life-os/       可以直接运行的应用
│   ├── bin/       命令行入口
│   ├── core/      存储引擎和终端界面内核
│   ├── features/  任务、习惯、计划、笔记等功能
│   ├── services/  业务服务
│   ├── platforms/ windows/、arch/ 和共享终端驱动
│   ├── docs/      使用、开发、平台和质量文档
│   ├── scripts/   测试、检查与打包脚本
│   └── test/      自动测试
└── builder/       用来在 DSH 中从零生成 life-os 的工具
```

`life-os/` 和 `builder/` 可以各自独立使用。`life-os/` 是已经生成好并整理过的应用；`builder/` 不包含它的代码。

## life-os-builder

`builder/` 是一套交给 DSH 使用的项目生成流程。它把开发拆成架构、核心、功能、平台、质量、独立验证和打包等阶段；每个阶段说明了要读什么、要做成什么、用什么命令检查。检查不通过就不能进入下一阶段，失败时可以按修复指引继续。

把 [`life-os-builder-1.0.0.zip`](https://github.com/cloudy-wong/life-os-builder-public/releases/download/v1.0.0/life-os-builder-1.0.0.zip) 解压到空目录，进入该目录后先检查环境：

```bash
node checks/lifeos.mjs doctor
```

然后在 DSH 中把该目录设为工作目录，输入：

> 执行 life-os-builder，生成完整生产级 life-os

进度和每一步的结果都保存在运行目录里，可以中断后让新会话接着做，也可以由另一个会话独立检查。`builder/` 自带交付检查、26 项自测和 8 步安装/卸载验收，当前版本全部通过。完整用法见 [builder 的 README](builder/README.md)。

## 测试情况

目前完整测试是在 **Windows 10 Pro x64、Node.js v24.19.0** 上跑的：

- 自动测试：27 个测试文件、165 项全部通过；核心代码行覆盖率 90.24%，整体 85.31%。
- 静态检查：代码检查、文档链接与命令示例检查、密钥和遥测扫描均通过。
- 终端交互：TUI 冒烟测试 12/12 通过；Windows 上对源码和发布 ZIP 的解压副本分别做了真实终端测试，都是 17/17 通过，覆盖安装、重启后数据仍在、连续调整窗口大小、最大化/还原和退出。
- Arch Linux：安装包已成功构建，归档内容、Unix 权限和校验和都检查通过；**还没有在真实的 Arch 系统上安装和运行过**，所以 `release-manifest.json` 里它仍标记为 `unverified`。在真实 Arch 上运行 `node platforms/arch/smoke.mjs` 才能补上这一项。

这些结果只代表上述测试环境，不能保证在所有终端或其他 Linux 发行版上表现完全一致。完整数据、测试方法和已知问题见 [质量说明](life-os/docs/quality.md) 和 [平台说明](life-os/docs/platforms.md)。

## 关于这个仓库

`life-os/` 最初由这里的 `builder/` 在一次实际运行中生成，后来移除了 Android/Termux 和 Web 部分，只保留 Windows 与 Arch Linux，并重新完成了测试和打包。更早的运行记录、生成日志和个人数据没有收录在这里。`builder/` 不包含 life-os 的应用代码，也不会自己调用模型或使用 API 密钥。

仓库只保存源码和文档，安装包、覆盖率报告、运行日志和测试输出都不在版本控制中。需要安装包时请从 [Releases](https://github.com/cloudy-wong/life-os-builder-public/releases/tag/v1.0.0) 下载，校验文件和每个文件的哈希也随该版本提供。

## 许可证

MIT，见 [LICENSE](LICENSE) 及各子项目的许可证文件。
