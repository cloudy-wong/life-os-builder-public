# 平台总览

life-os 采用**单一 Node.js 内核**（`core/`、`services/`、`features/`），只交付 **Windows 10/11 与 Arch Linux 两端纯终端 TUI**：平台差异只在启动入口、数据目录默认值与安装包装上做适配，界面、存储与业务逻辑共用同一份源码。Android/Termux 已从源码范围移除；Web 版本也已移除。

> **验证状态说明**：两端由 `scripts/build-release.mjs` 生成可复现产物并做归档完整性、可执行权限、SHA-256 与 `--verify` 复算；其中 **Windows 已在本机真实安装/运行验证**（`platform_windows: passed`），**Arch Linux 尚未在对应宿主真实运行验证**（清单状态 `unverified`）。构建成功不等于平台运行验证，清单不伪造 `passed`。不提供浏览器入口或 `web` 子命令。

## 发布平台

| 平台 | 发布产物 | 入口 / 安装 | 数据目录（默认） | 验证 |
|---|---|---|---|---|
| Windows 10/11 | `dist/life-os-windows-1.0.2.zip` | 完整包解压后运行 `platforms/windows/install.ps1`（用户级，无需管理员），或 `platforms/windows/life-os.cmd`、`bin/life-os.mjs` | `%APPDATA%\life-os` | 本机真实运行：`platform_windows` 冒烟、TUI 子进程冒烟、端到端测试 |
| Arch Linux | `dist/life-os-arch-1.0.2.tar.gz` | 完整包解包后 `sh life-os-1.0.2/platforms/arch/install.sh`，或 `platforms/arch/PKGBUILD`（`makepkg -ci`） | `${XDG_DATA_HOME:-~/.local/share}/life-os` | 已构建并校验归档；未在 Arch 宿主运行，`platform_arch: unverified` |

详细安装、升级、卸载与故障排查见 [Windows README](../platforms/windows/README.md)、[Arch Linux README](../platforms/arch/README.md)。

### 两端发布产物与校验

`node scripts/build-release.mjs` 生成两个版本化归档、`dist/SHA256SUMS.txt` 与 `artifacts/release-manifest.json`：

- `dist/life-os-windows-1.0.2.zip`：Windows 用户级 zip（含应用本体 + `platforms/windows` + `platforms/shared`）。
- `dist/life-os-arch-1.0.2.tar.gz`：Arch Linux 源码发行包（顶层 `life-os-1.0.2/`，含应用本体 + `platforms/arch` 的 `install.sh`、`PKGBUILD`、`smoke.mjs` 与 `platforms/shared`）。

每个归档只携带本平台目录与 `shared`，不会混入另一平台的入口。安装脚本及 `bin/life-os.mjs` 具备可执行权限。`node scripts/build-release.mjs --verify` 从当前源码复算两端字节、哈希、清单与权限位。`platforms/arch/PKGBUILD` 的 `source` 为 `life-os-arch-$pkgver.tar.gz`，本地 `makepkg -ci` 前请将该归档复制到 `PKGBUILD` 同目录；正式提交 AUR 前将 `sha256sums=('SKIP')` 替换为发布归档的真实校验和。

## 环境要求

- **Node.js ≥ 20**（开发与验证在 Node v24.19.0）；零运行时 npm 依赖，不需要 `npm install`。
- Windows 10/11：PowerShell 5.1+ 与 cmd.exe；`install.ps1` 默认安装到当前用户目录（不需要管理员）。终端建议 80×24 及以上，40×12 已验证稳定；布局下限 20×6，更小的真实区域只做安全裁切而不崩溃。
- Arch Linux：提供 `node`（≥20）与 `sh`；可选 `makepkg` 使用 PKGBUILD。
- 可选：支持 256 色/真彩色的现代终端；无颜色终端会降级为符号与文字提示。

## 运行命令速查

```powershell
# 源码目录直接运行
node bin/life-os.mjs            # 启动 TUI（交互式终端）
node bin/life-os.mjs tui        # 同上，显式子命令
node bin/life-os.mjs doctor     # 自检：数据目录、schema、revision、锁
node bin/life-os.mjs version    # 1.0.2
node bin/life-os.mjs help       # 命令帮助
```

```powershell
# Windows 启动器与安装
platforms\windows\life-os.cmd
powershell -ExecutionPolicy Bypass -File platforms\windows\install.ps1
node platforms\windows\smoke.mjs
```

```bash
# Arch Linux（真实宿主）
sh platforms/arch/install.sh
node platforms/arch/smoke.mjs
```

## 环境变量

| 变量 | 作用 | 适用 |
|---|---|---|
| `DSH_LIFEOS_HOME` / `LIFE_OS_HOME` | 指定数据目录 | CLI/TUI 读取前者或后者 |
| `LIFE_OS_CONFIG_DIR` / `LIFE_OS_STATE_DIR` | 覆盖配置/状态目录 | 测试、便携运行 |
| `DSH_LIFEOS_FORCE_TUI=1` | 非 TTY 时强制进入 TUI（自动化） | CLI |
| `DSH_LIFEOS_NO_COLOR=1` / `NO_COLOR` | 关闭彩色，仍保留符号与文字语义 | TUI |
| `DSH_LIFEOS_VIEW` | 启动时的初始视图 id | TUI（测试用） |

## 平台证据与限制

运行目录中的 `artifacts/platform-evidence.json` 记录 `platform_windows` 冒烟的状态与证据文件；该命令在本机 Windows 宿主上真实执行，因此发布清单中 `windows.status=passed`。Arch Linux 当前没有真实宿主证据：`platform_arch` 在清单中为 `unverified`。请在真实 Arch 宿主运行 `node platforms/arch/smoke.mjs` 取得对应证据；普通 Windows 运行该脚本会如实输出 `UNVERIFIED` 并以非零退出。

## 数据迁移

数据保存在本机数据目录（Windows 默认 `%APPDATA%\life-os`；Arch Linux 默认 `~/.local/share/life-os`）：`data.json`（快照，含校验和）、`journal.ndjson`（追加日志）与 `backups/`。同一数据目录可在对应平台的机器间复制；schema 会在启动时自动迁移到当前版本。通过「设置 → 导出 JSON / 备份恢复」可转移个人数据。注意：文件视图登记的是真实路径，换位置后需要按新路径重新添加根目录。
