# life-os · Arch Linux

本地优先的个人生活系统，离线终端 TUI 应用。数据保存在用户自己的 XDG 目录。**本平台发布归档 `dist/life-os-arch-1.0.1.tar.gz` 已构建并通过归档/权限/哈希/可复现校验，但本次运行仅在 Windows 宿主，未在真实 Arch 宿主运行验证。**

## 环境要求

- Arch Linux（或 Arch 系发行版），x86_64 或 aarch64。
- `nodejs >= 20`：`sudo pacman -S nodejs`（运行时本身不需要 root）。
- 支持 UTF-8 的终端（建议 kitty / alacritty / foot / WezTerm / GNOME Terminal，字体需含 CJK）。
- 运行时零第三方依赖：仅使用 Node.js 标准库。

## 安装

### 方式 A：用户级安装脚本（推荐，无需 root）

使用发布包（在任意目录解包，顶层为 `life-os-1.0.1/`）：

```sh
tar -xzf life-os-arch-1.0.1.tar.gz
cd life-os-1.0.1
sh platforms/arch/install.sh
```

在源码根目录同样可以直接运行：

```sh
sh platforms/arch/install.sh
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `--app-dir DIR` | `${XDG_DATA_HOME:-$HOME/.local/share}/life-os/app` | 应用文件目录 |
| `--bin-dir DIR` | `${XDG_BIN_HOME:-$HOME/.local/bin}` | 启动器 `life-os` 所在目录 |

脚本检查 `node` 主版本 ≥ 20，复制 `bin core features services extensions platforms scripts docs` 与 `package.json` 等到 `<app-dir>`（含新的设计系统 `core/tui/layout.mjs`、`design-tokens.mjs`、`components.mjs` 与五主题 `theme.mjs`），生成可执行启动器 `<bin-dir>/life-os`。若 `<bin-dir>` 不在 PATH，请把 `export PATH="<bin-dir>:$PATH"` 加入 shell 配置。

直接从源码树运行：`node bin/life-os.mjs`（或 `./bin/life-os.mjs`）。

### 方式 B：PKGBUILD / pacman 包

1. 将发布归档 `life-os-arch-1.0.1.tar.gz`（顶层 `life-os-1.0.1/`）复制到 `PKGBUILD` 同目录；`PKGBUILD` 的 `source` 已指向 `life-os-arch-$pkgver.tar.gz`。
2. `makepkg -ci`；`PKGBUILD` 的 `package()` 把运行时安装到 `/opt/life-os` 并生成 `/usr/bin/life-os`。
3. `PKGBUILD` 默认 `sha256sums=('SKIP')` 仅用于本地非发布试验；正式提交 AUR/发布前必须替换为真实校验和。本 Windows 运行只完成源码发行归档的构建与校验，未实际运行 `makepkg`、未生成 `.pkg.tar.zst`，也未在 Arch 宿主运行验证。

## 运行

```sh
life-os                  # 离线 TUI
life-os doctor           # 环境自检
life-os --version
```

交互与 Windows 共享同一核心：数字键 `1`–`9`、`0` 直达顶级菜单视图（今日/任务/习惯/计划/笔记/项目/文件/代码/闹钟/设置）；`←`/`→` 仅在顶层浏览态切换相邻视图（到边界即停，编辑器/输入框/树/模态框内保留光标语义）；`Tab`/`Shift-Tab` 循环切换视图；`Ctrl-T` 在赛博朋克（默认）/书籍/时尚/高对比/经典五套主题间循环并持久化；`?` 帮助、`Ctrl-P` 命令面板、`n` 新建、`Ctrl-S` 保存、`Ctrl-Q` 退出。

布局由真实终端 `cols/rows` 动态计算：推荐 80×24 及以上，40×12 已验证稳定，最小布局 20×6；更小的终端只按真实区域安全裁切。不提供 Web 服务/浏览器界面。

## 数据位置

| 内容 | 位置 |
| --- | --- |
| 用户数据（`data.json`、`journal.ndjson`、`backups/`、`files/`、`exports/`） | `${XDG_DATA_HOME:-~/.local/share}/life-os`；可用 `LIFE_OS_HOME` 覆盖 |
| 配置/扩展配置 | `${XDG_CONFIG_HOME:-~/.config}/life-os`；可用 `LIFE_OS_CONFIG_DIR` 覆盖 |
| 运行状态/日志 | `${XDG_STATE_HOME:-~/.local/state}/life-os`；可用 `LIFE_OS_STATE_DIR` 覆盖 |

用户级安装时应用位于 `<数据根>/app`，数据文件位于其上一级，升级只替换 `app/`。

## 已知限制

- 仅支持含 `node` ≥ 20 的 Arch 系环境；其他发行版未验证；本次未在 Arch 宿主实际运行。发布包是 `tar.gz` 源码发行包（可与 `PKGBUILD` 构建），不是预编译的 pacman 二进制包。
- 运行期不自动安装任何 npm 包，不联网。
- 字形/剪贴板行为取决于终端模拟器；颜色不是唯一信息载体，可切换 ASCII 符号、高对比主题或无颜色模式。
- 单写入者锁：同一数据目录只允许一个写进程；陈旧锁可用 `life-os doctor --fix-lock` 处理。
- **验证状态**：本项目开发/验证宿主是 Windows，未运行 `makepkg`、`install.sh` 或 Arch 下 TUI。两端归档已构建且 `release-manifest.json` 中 `arch.status=unverified`，不冒充通过。在 Windows 上 `node platforms/arch/smoke.mjs` 会如实输出 `UNVERIFIED` 并退出码 1；在真实 Arch 上运行 `node platforms/arch/smoke.mjs` 取证后可据此更新平台证据。

## 验证与 CI（真实 Arch 宿主）

```sh
node platforms/arch/smoke.mjs
```

在 Arch 宿主机/容器/虚拟机中：执行 `sh -n install.sh` 语法检查、`install.sh` 隔离安装（XDG 目录）、启动器 `--version`、80×24 TUI 新建「买牛奶」、数据落盘、重启后用 `Tab`/`Shift-Tab` 验证持久化。脚本日志写到其输出的 `日志文件` 路径。普通 Windows 宿主不能替代 Arch 验证。

## 升级与卸载

- **升级**：重新运行 `sh platforms/arch/install.sh`（覆盖 `app/`，数据保留）。pacman 安装则获取新包后升级。
- **卸载**：
  ```sh
  # 用户级
  rm -rf "$HOME/.local/share/life-os/app" "$HOME/.local/bin/life-os"
  # pacman
  sudo pacman -Rns life-os
  ```
  数据目录（以及配置/状态目录）不会自动删除；确认不需要后再删除。升级或卸载前建议在应用内「备份与恢复」创建备份。
