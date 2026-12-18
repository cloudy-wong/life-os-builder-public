<div align="center">

<img src="assets/readme-hero.svg" alt="life-os —— 把生活收进一个终端窗口" width="100%">

<br>

<a href="#-下载与安装"><img src="https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD-Windows%2010%2F11-2ea44f?style=for-the-badge&logo=windows11&logoColor=white" alt="下载 Windows 版"></a>
<a href="#-下载与安装"><img src="https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD-Arch%20Linux%20x86__64-1793d1?style=for-the-badge&logo=archlinux&logoColor=white" alt="下载 Arch Linux 版"></a>

[![GitHub Release](https://img.shields.io/github/v/release/cloudy-wong/life-os-builder-public?display_name=tag&sort=semver&style=flat-square&logo=github)](https://github.com/cloudy-wong/life-os-builder-public/releases/tag/v1.0.2)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)](LICENSE)
![Node.js ≥ 20](https://img.shields.io/badge/Node.js-%E2%89%A520-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-0ea5e9?style=flat-square)
![Local First](https://img.shields.io/badge/local--first-offline-8b5cf6?style=flat-square)

**一个终端窗口，管好每天的事。**

<sub>任务 · 习惯 · 计划 · 笔记 · 项目 · 文件 —— 全部在本地，离线可用，打开即用。</sub>

</div>

---

## 👋 这是什么？

**life-os** 是一个跑在终端里的个人生活管理系统。它把每天最常用的事情放在同一个界面里，不必在浏览器标签页、笔记软件和待办应用之间来回切换。

你只需要一个终端和 **Node.js 20 或更高的版本**，不需要安装其他依赖，也不需要注册账号。所有内容保存在自己的电脑里，**没有云同步、没有遥测、不联网也能用**。

| | |
|---|---|
| 🗓️ **安排每一天** | 今日概览、任务与子任务、截止日期和优先级、习惯打卡、日／周／月计划、目标与里程碑、闹钟 |
| 📚 **记下重要的事** | 普通笔记与日记、Markdown 编辑与阅读、标签和置顶、全文搜索、命令面板 |
| 🗂️ **整理自己的文件** | 工作区文件新建、移动、重命名、预览和回收站；代码项目的只读浏览、大纲与文本搜索 |
| 🛟 **照顾数据安全** | 快照与追加日志（WAL）、单实例锁、数据迁移、备份与恢复、JSON 导入导出、Markdown 导出 |
| 🎨 **按自己的习惯使用** | 11 个主视图、5 套主题、Unicode／ASCII 符号切换、首次引导、可开关的扩展示例 |

<p align="center"><sub>常用快捷键：<code>1</code>–<code>9</code>、<code>0</code> 切换视图 · <code>Ctrl-P</code> 命令面板 · <code>Ctrl-F</code> 全局搜索 · <code>Ctrl-T</code> 换主题 · <code>F1</code> 查看帮助 · <code>Ctrl-Q</code> 退出</sub></p>

## 🖼️ 实际运行截图

下面四张图都是应用在 **Windows 上真实运行**时的 80×24 终端画面，不是设计稿；演示数据仅用于展示，不会随应用安装到你的电脑里。

<img src="assets/screenshots/home.png" alt="life-os 今日概览界面" width="100%">

<p align="center"><sub>🏠 <b>今日概览</b> —— 今天要做什么、完成了多少，一眼看清</sub></p>

<img src="assets/screenshots/tasks.png" alt="life-os 任务界面" width="100%">

<p align="center"><sub>✅ <b>任务</b> —— 优先级、截止日期、标签和计划日期排在一起，底部始终提示当前可用的操作</sub></p>

<details>
<summary><b>展开更多截图：习惯打卡、笔记</b></summary>

<br>

<table>
<tr>
<td width="50%"><img src="assets/screenshots/habits.png" alt="life-os 习惯界面" width="100%"></td>
<td width="50%"><img src="assets/screenshots/notes.png" alt="life-os 笔记界面" width="100%"></td>
</tr>
<tr>
<td align="center"><sub>🔁 <b>习惯</b> —— 今日打卡、跳过与撤销</sub></td>
<td align="center"><sub>📝 <b>笔记</b> —— 笔记、日记、随手记与标签筛选</sub></td>
</tr>
</table>

</details>

## 🚀 下载与安装

**当前版本：[v1.0.2](https://github.com/cloudy-wong/life-os-builder-public/releases/tag/v1.0.2)** · 支持 **Windows 10/11 x64** 与 **Arch Linux x86_64**

| 系统 | 下载 | 包内包含 |
|---|---|---|
| 🪟 Windows 10/11 | [`life-os-windows-1.0.2.zip`](https://github.com/cloudy-wong/life-os-builder-public/releases/download/v1.0.2/life-os-windows-1.0.2.zip) | 应用源码、启动器、用户级安装脚本 |
| 🐧 Arch Linux | [`life-os-arch-1.0.2.tar.gz`](https://github.com/cloudy-wong/life-os-builder-public/releases/download/v1.0.2/life-os-arch-1.0.2.tar.gz) | 应用源码、`install.sh`、`PKGBUILD` |

> [!IMPORTANT]
> 两个平台都必须先安装 **Node.js ≥ 20**（`node --version` 可查看版本）。应用本身没有第三方 npm 依赖。
>
> Arch Linux 包已经成功构建，归档内容、Unix 权限和 SHA-256 均通过校验；但它**尚未在真实的 Arch 系统上安装运行过**，所以发布清单里仍标为 `unverified`。详见下方[测试情况](#-测试情况)。

### 🪟 Windows 10 / 11

在 PowerShell 中进入压缩包所在目录，解压并运行安装脚本。安装到当前用户目录，不需要管理员权限：

```powershell
Expand-Archive .\life-os-windows-1.0.2.zip -DestinationPath .
powershell -NoProfile -ExecutionPolicy Bypass -File .\life-os-1.0.2\platforms\windows\install.ps1
```

装好后**新开一个终端**运行 `life-os`（安装器默认把安装目录加入当前用户的 PATH）；启动器位于 `%LOCALAPPDATA%\Programs\life-os\life-os.cmd`。如果这个终端是在安装前就打开的，直接运行启动器的完整路径，或关掉终端重开。也可以不安装，直接运行解压目录里的 `platforms\windows\life-os.cmd`。

<details>
<summary>安装脚本的更多选项</summary>

脚本支持 `-InstallDir`、`-DataDir` 和 `-NoAddToPath`；默认数据目录是 `%APPDATA%\life-os`。默认会写入当前用户 PATH，只有不想修改 PATH 时才需要 `-NoAddToPath`。详见 [Windows 使用说明](life-os/platforms/windows/README.md)。

</details>

### 🐧 Arch Linux

从发布页同时下载 `SHA256SUMS.txt`，校验压缩包后解包并运行安装脚本：

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
tar -xzf life-os-arch-1.0.2.tar.gz
sh life-os-1.0.2/platforms/arch/install.sh
```

安装脚本会在 `~/.local/bin/life-os` 生成启动器；如果这个目录不在 `PATH` 中，需要自行加入。包内也带有 `platforms/arch/PKGBUILD`，但当前版本没有在真实 Arch 上执行过 `makepkg`，详见 [Arch Linux 使用说明](life-os/platforms/arch/README.md)。

### 📦 从 GitHub Packages 安装（npm）

应用和编排器都已发布在本仓库的 GitHub Packages：[@cloudy-wong/life-os](https://github.com/cloudy-wong/life-os-builder-public/pkgs/npm/life-os) 与 [@cloudy-wong/life-os-builder](https://github.com/cloudy-wong/life-os-builder-public/pkgs/npm/life-os-builder)。

GitHub Packages 的 npm 源即使对公开包也要求认证。请先准备带有 `read:packages` 权限的 GitHub PAT，再登录并安装：

```bash
npm login --registry=https://npm.pkg.github.com
npm install -g @cloudy-wong/life-os --registry=https://npm.pkg.github.com
npm install -g @cloudy-wong/life-os-builder --registry=https://npm.pkg.github.com
life-os doctor
life-os-builder --help
```

安装后直接用 `life-os` 启动；`life-os-builder` 是完整编排器的轻量启动入口，经校验的编排器原样保存在包内的 `builder/` 目录。`npm login` 会依次询问用户名、密码和邮箱，其中密码填 PAT。没有 GitHub 账号或不想额外登录时，直接用上面的离线发布包或源码即可。

### ⌨️ 直接从源码运行

不需要 `npm install`，克隆后即可启动：

```bash
git clone https://github.com/cloudy-wong/life-os-builder-public.git
cd life-os-builder-public/life-os
node bin/life-os.mjs doctor    # 先做一次环境自检
node bin/life-os.mjs           # 打开应用
```

数据默认保存在以下位置，也可以用环境变量 `LIFE_OS_HOME` 指定别处：

- **Windows：** `%APPDATA%\life-os`
- **Arch Linux：** `${XDG_DATA_HOME:-~/.local/share}/life-os`

备份、恢复和迁移方法见 [备份与恢复](life-os/docs/backup-restore.md)；开发和测试命令见 [life-os 的完整说明](life-os/README.md)。

## 🧰 这个仓库里有什么？

```text
life-os-builder-public/
├── life-os/          # 可以直接运行的成品应用（Windows + Arch Linux）
│   ├── bin/          # 命令行入口
│   ├── core/         # 存储引擎与终端界面内核
│   ├── features/     # 任务、习惯、计划、笔记等功能
│   ├── services/     # 业务服务
│   ├── platforms/    # windows/、arch/ 与共享终端驱动
│   ├── scripts/      # 测试、检查与打包脚本
│   ├── docs/         # 使用、开发、平台与质量文档
│   └── test/         # 自动测试
├── builder/          # 在 DSH 里从零生成 life-os 的分阶段编排器
├── assets/           # README 使用的横幅与实跑截图
└── LICENSE
```

- **`life-os/` 是已经做好的应用**，包含完整源码、测试和文档，可以单独使用。
- **`builder/` 是生成应用的编排器**，自身不包含 life-os 的应用代码，也不调用模型或保存 API 密钥；它提供阶段流程、检查脚本和交接规范，由 DSH 来执行。

### 🤖 想自己生成一遍？认识一下 life-os-builder

[`builder/`](builder/README.md) 把一次长周期的开发拆成九个阶段：**架构 → 核心 → 功能 A/B/C → 平台 → 质量 → 独立验证 → 打包**。每个阶段都有明确的输入、要做的事和检查命令；检查不过就不会进入下一阶段。所有进度写在磁盘上，换一个会话也能接着做，最后由独立的 DSH 会话或 subagent 验证，而不是让写代码的一方给自己打分。

下载 [`life-os-builder-1.0.0.zip`](https://github.com/cloudy-wong/life-os-builder-public/releases/download/v1.0.2/life-os-builder-1.0.0.zip) 解压后即可开始：

```bash
node checks/lifeos.mjs doctor
node checks/lifeos.mjs init --run life-os-run
node checks/lifeos.mjs next --run life-os-run
```

然后，在 DSH 里把解压目录设为工作目录，告诉它：

> 执行 life-os-builder，生成完整生产级 life-os

命令行选项、阶段说明、恢复方法和已知限制都在 **[builder 的完整文档](builder/README.md)**。

## ✅ 测试情况

下面是在 **Windows 10 Pro x64、Node.js v24.19.0** 上的实测结果。其他终端和 Linux 发行版可能表现不同。

| 检查项 | 结果 | 说明 |
|---|---|---|
| 自动测试 | ✅ **168 / 168 通过** | 28 个测试文件全部通过 |
| 代码覆盖率 | ✅ 达标 | 核心代码行覆盖率 **90.15%**，全部被测源码 **85.24%** |
| 静态检查 | ✅ 通过 | 代码、文档链接与命令示例、密钥与遥测扫描 |
| 终端交互冒烟测试 | ✅ **12 / 12 通过** | 真实子进程、80×24 终端、数字键导航、表单输入、主题、退出与重启持久化，2400 次尺寸变化 |
| Windows 真实窗口测试 | ✅ **17 / 17 通过** | 对源码与发布 ZIP 的解压副本分别测试：安装、重启后数据保留、连续缩放、最大化／还原、退出 |
| Arch Linux 归档 | ✅ 构建与静态校验通过 | 归档内容、Unix 权限、SHA-256 检查通过；**尚未在真实 Arch 系统上安装和运行**（`unverified`） |
| life-os-builder 维护检查 | ✅ 通过 | 交付完整性检查通过；26 项自测、8 步安装／卸载验收全部通过 |

> [!TIP]
> **1.0.2 修复 Windows 旧式控制台标题栏消失**：在经典 `conhost` 中，`·` 等符号可能按两列显示，曾让底部状态栏多出两列并触发整屏上滚，把顶部标题栏推出屏幕。新版仅在旧式 Windows 控制台启用底行保守宽度，把标题、菜单和状态栏全部留在屏幕内。

> [!NOTE]
> 完整数据、测试方法和已知问题见 [质量说明](life-os/docs/quality.md) 与 [平台说明](life-os/docs/platforms.md)。Arch Linux 的真实安装与运行验证仍待补上；在真实 Arch 上运行 `node platforms/arch/smoke.mjs` 可以补充这一项。

## 🧭 关于这个仓库

`life-os/` 最初由这里的 `builder/` 在一次真实执行中生成，后来移除了 Android/Termux 和 Web 部分，只保留 **Windows 与 Arch Linux**，并重新完成测试、文档和打包。更早的运行记录、生成日志和个人数据没有收录在这里。

仓库只保存源码、文档和 README 用到的图片；安装包、覆盖率报告、运行日志和测试输出不进入版本控制。需要安装包时请到 [Releases](https://github.com/cloudy-wong/life-os-builder-public/releases/tag/v1.0.2) 下载，校验文件与各产物的 SHA-256 也随该版本提供。

## 📄 许可证

[MIT](LICENSE) · 各子项目另有许可证文件的，以对应文件为准。

<div align="center">

<sub>如果 life-os 对你有帮助，欢迎点一个 ⭐，或者在 Issues 里告诉我们你的使用体验。</sub>

</div>
