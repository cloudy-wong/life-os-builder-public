# life-os-builder-public

`life-os-builder` 与真实执行产物 `life-os` 的公开 **monorepo**。这里不再只有编排提示词：既有可独立执行的编排交付物，也有可直接阅读、测试、构建和运行的完整应用源码。

| 目录 | 是什么 | 发布范围 |
|---|---|---|
| [`builder/`](builder/README.md) | **life-os-builder 1.0.0**：可被 DSH 执行的分阶段编排交付物（模块、模板、冻结契约、状态机、校验器与验收脚本） | 跨平台 Node.js ≥ 20；不含成品应用代码或二进制 |
| [`life-os/`](life-os/README.md) | **life-os 1.0.0**：一次真实执行生成、随后整理裁剪的成品源码 | 纯终端 TUI；仅 Windows 10/11 与 Arch Linux |

两部分彼此独立：`life-os/` 是归档的实际应用源码，是 `builder/` 的直接价值证明，但**不是** `builder/` 的运行输入，也不打进 builder 的发布包；`builder/` 在干净运行目录执行时仍会按冻结契约从零生成完整应用。

仓库不含 API 密钥、令牌、个人数据、运行快照、验证日志、测试缓存或发布归档。这些只在本地用于验证与发布。

## life-os 成品

本地优先的个人生活与工作管理系统，纯终端 TUI，数据全部留在本机：无云依赖、无遥测、无浏览器入口，运行期只需 Node.js ≥ 20 标准库，无需 `npm install`。

覆盖任务、习惯、计划与目标、今日待办、项目、笔记/日记、文件工作区、只读代码阅读、闹钟、全局搜索、回收站与备份恢复；数据采用快照 + 追加日志（WAL），支持迁移、导出/导入与损坏恢复。完整功能、快捷键与数据位置见 [`life-os/README.md`](life-os/README.md)。

### 直接运行源码

```bash
cd life-os
node bin/life-os.mjs version   # 1.0.0
node bin/life-os.mjs doctor    # 环境与数据目录自检
node bin/life-os.mjs           # 启动交互式 TUI，按 F1 帮助、Ctrl-Q 退出
```

Windows 安装脚本位于 `life-os/platforms/windows/install.ps1`（用户级，无需管理员）；Arch Linux 安装脚本与 PKGBUILD 位于 `life-os/platforms/arch/`。两者只保留各自平台目录与共享驱动，不再包含 Android/Termux 或 Web 实现。

### 从 Release 下载

固定版本发布页：<https://github.com/cloudy-wong/life-os-builder-public/releases/tag/v1.0.0>

- **Windows**：解压 `life-os-windows-1.0.0.zip`，在 PowerShell 中运行 `life-os-1.0.0\platforms\windows\install.ps1`；脚本支持 `-InstallDir`、`-DataDir`、`-AddToPath`，默认关闭修改 PATH。也可直接运行包内 `platforms\windows\life-os.cmd`。
- **Arch Linux**：校验 `life-os-arch-1.0.0.tar.gz` 后解包，运行 `sh life-os-1.0.0/platforms/arch/install.sh`，或使用包内 `platforms/arch/PKGBUILD`。这是源码发行包，不是预编译的 pacman 二进制包。
- **编排器**：把 `life-os-builder-1.0.0.zip` 解压到一个空目录，进入解压目录后先运行 `node checks/lifeos.mjs doctor`，再用 DSH 按 [`builder/START-HERE.md`](builder/START-HERE.md) 开始一次新执行。详见 [`builder/README.md`](builder/README.md)。

## v1.0.0 发布资产

以下为上传到 `v1.0.0` Release 的六个附件，大小与 SHA-256 对应本地最终构建结果：

| 附件 | 大小（字节） | SHA-256 |
|---|---:|---|
| [`life-os-builder-1.0.0.zip`](https://github.com/cloudy-wong/life-os-builder-public/releases/download/v1.0.0/life-os-builder-1.0.0.zip) | 417179 | `8b56979f22fd1e5947518345c740832baea42a9371fa5d6bfe341c86b6df1ea8` |
| [`life-os-builder-1.0.0.zip.sha256`](https://github.com/cloudy-wong/life-os-builder-public/releases/download/v1.0.0/life-os-builder-1.0.0.zip.sha256) | 92 | `5629608a41f0ceb06eeb3b8302d52013971c17cac30da3a1d1c0e549e4a6600b` |
| [`life-os-windows-1.0.0.zip`](https://github.com/cloudy-wong/life-os-builder-public/releases/download/v1.0.0/life-os-windows-1.0.0.zip) | 1294634 | `8dbb6b4931933c48bdb1ac45f1da30d1b76dc97576f7ae702d5479f5b69a2079` |
| [`life-os-arch-1.0.0.tar.gz`](https://github.com/cloudy-wong/life-os-builder-public/releases/download/v1.0.0/life-os-arch-1.0.0.tar.gz) | 358860 | `770462b86af62a6c74f82ff51eb57544e9ad0a20e08fe82672407a95bb44f482` |
| [`SHA256SUMS.txt`](https://github.com/cloudy-wong/life-os-builder-public/releases/download/v1.0.0/SHA256SUMS.txt) | 184 | `124310d9ce5ba439431261db05c9dad736d5365239302f5ef5dc6528cb989bcf` |
| [`release-manifest.json`](https://github.com/cloudy-wong/life-os-builder-public/releases/download/v1.0.0/release-manifest.json) | 924 | `5e0c9030c18b279cfdd6731f52734a1a6f8f1fbc7ce2ab4f477d0475f3c05224` |

校验示例（PowerShell）：

```powershell
Get-FileHash .\life-os-windows-1.0.0.zip -Algorithm SHA256
Get-FileHash .\life-os-arch-1.0.0.tar.gz -Algorithm SHA256
Get-FileHash .\life-os-builder-1.0.0.zip -Algorithm SHA256
```

`SHA256SUMS.txt` 只列两份应用归档；`life-os-builder-1.0.0.zip.sha256` 对应编排器归档；`release-manifest.json` 是应用发布清单，包含逐文件哈希与平台验证状态。应用源码的 `life-os/README.md` 刻意不写自身归档哈希，避免自引用。

## 验证状态（2026-12-18，Windows 10 Pro x64，Node v24.19.0）

| 对象 | 实测结果 |
|---|---|
| `builder/` 交付校验 | `node checks/verify_delivery.mjs` PASS：manifest 53 个文件、入口文档/阶段/目标/工作包/语法/秘密扫描全过 |
| `builder/` 控制器自测 | `node checks/selftest.mjs` **26/26** 通过 |
| `builder/` 冷启动验收 | `node checks/acceptance.mjs` PASS 8 步：干净副本校验、隔离构建、ZIP 校验和解压、install doctor/uninstall、归档不含运行垃圾 |
| `builder/` 最终发布包 | 54 个条目，417179 字节；构建脚本复跑校验与自测后产出，不含应用源码路径 |
| `life-os/` 完整测试 | `node scripts/full-tests.mjs` **27 个测试文件、165 项全部通过**；核心目录行覆盖 4690/5197 = **90.24%**，全量 13002/15240 = **85.31%** |
| `life-os/` 静态检查 | `lint` 检查 97 个 JS/120 个文件（仅 1 条允许的 CHANGELOG 提醒）；`docs-check` 14 份文档、32 个相对链接、53 个命令示例；`security-scan` 无秘密、无遥测/外联、无动态执行 |
| TUI 冒烟 | `node scripts/tui-smoke.mjs` **12/12**：真实子进程 + 80×24 虚拟终端、收到 160205 字节、2400 次 resize |
| Windows 冒烟 | **17/17**：源码树与最终发布 ZIP 解压副本分别通过；临时 APPDATA 下执行 `install.ps1`，通过生成的 `life-os.cmd` 在真实 conhost 交互运行、重启持久化、6 次确定尺寸 + 80 次快速连续 resize、8/8 最大化/还原、压力后进程存活并真实 Ctrl-C 退出 0 |
| Windows 归档 | 1,294,634 字节、115 个交付文件；仅 `platforms/windows` 与 `platforms/shared`，无 android/web；`build-release --verify` 逐字节复算通过；清单 `platform_windows: passed` |
| Arch 归档 | 358,860 字节、114 个交付文件；tar.gz 仅 `platforms/arch` 与 `platforms/shared`；归档完整性、权限位、清单/哈希/可复现校验通过；**未在真实 Arch 宿主运行验证**，清单如实写 `platform_arch: unverified`，不伪造通过 |
| 应用发布清单 | `windows.status=passed`（证据 `platform_windows`）；`arch.status=unverified`（说明已确定性构建并校验、缺真实宿主运行证据） |

这些结果是当前工作区上的本地验证，不等于在所有终端、终端模拟器或 Linux 发行版上保证无差异。Arch 端尤其只完成了构建与静态/归档验证；需要在真实 Arch 宿主运行 `node platforms/arch/smoke.mjs` 才能改变该平台状态。

复现实验命令（在各自目录执行）：

```powershell
# 编排器
cd builder
node checks/verify_delivery.mjs
node checks/selftest.mjs
node checks/acceptance.mjs

# 成品应用
cd ..\life-os
node scripts/full-tests.mjs
node scripts/tui-smoke.mjs
# Windows 冒烟会真实启动交互终端；请在交互式 Windows 会话中运行
node platforms\windows\smoke.mjs

# 重建/校验应用归档（无宿主证据时清单不会伪标 passed）
node scripts\build-release.mjs
node scripts\build-release.mjs --verify
```

## 仓库边界与开发说明

- **源码在版本控制内，构建产物不在。** `life-os/dist/`、`artifacts/`、`coverage/`、`test-results/`、`node_modules/`，以及 builder 的 `life-os-run*/`、`runs/`、本地证据/检查副本/日志均被忽略。克隆后无需 `npm install`。
- **应用目录是执行结果的归档版本。** 它来自一次真实 life-os-builder 执行，随后收缩为 Windows + Arch Linux：移除 Android/Termux 平台与 Web 分支，修正平台裁剪后的测试/文档/打包规格，并补齐最终测试与证据；生成它的执行 run 快照、handoff 与验证日志不公开。公开的 `life-os/` 是清理后的源码，测试、发布脚本和文档均以可复现命令重新验证过。
- **编排器目录仍是原编排契约。** 它保留冻结的目标、阶段、工作包与独立验证要求，不内嵌已完成的 life-os 代码，也不自行调用模型；执行仍由 DSH 会话承担。对外发布、删改用户数据等高风险动作仍须执行者确认。
- **历史是干净基线。** 公开仓库的历史只保留 monorepo 初始基线，不再保留早期仅含构建器/说明的中间提交。

许可：MIT，见 [`LICENSE`](LICENSE) 与各子目录的许可证说明。
