# life-os · Windows

本地优先的个人生活系统，Windows 10/11 上以离线终端 TUI 运行。所有数据保存在本机，无云依赖、无遥测、不提供 Web 服务或浏览器界面。

## 环境要求

- Windows 10 / 11 x64，系统自带 PowerShell 5.1+ 与 `cmd.exe`。
- Node.js **>= 20**（已在 Node v24.19.0 上验证），`node` 需在 PATH 中：`node --version`。
- 推荐 Windows Terminal（UTF-8、CJK 宽字符与制表符渲染最佳）；PowerShell/cmd 控制台同样可运行。若字符显示为方块，可在应用内按 `Alt-U` 或 `Ctrl-T` 切换 ASCII 符号/主题；关闭终端颜色（`NO_COLOR=1`）会自动降级为无颜色样式。
- 无第三方 npm 依赖：运行期只需要 Node.js 标准库，不需要全局安装，不依赖 WSL、管理员权限或未声明的系统组件。

## 安装（用户级，不需要管理员）

在源码根目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File platforms\windows\install.ps1
```

可选参数：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `-InstallDir` | `%LOCALAPPDATA%\Programs\life-os` | 应用安装目录（下面有 `app\` 与 `life-os.cmd`） |
| `-DataDir` | `%APPDATA%\life-os` | 数据目录；写入启动器的 `LIFE_OS_HOME` |
| `-NoAddToPath` | 关闭 | 跳过修改 PATH；安装后可直接运行 `<InstallDir>\life-os.cmd` |

安装脚本检查 Node ≥ 20，复制 `bin core features services extensions platforms scripts docs` 与 `package.json` 等文件到 `<InstallDir>\app`，生成 `<InstallDir>\life-os.cmd`，并默认把 `-InstallDir` 追加到**当前用户** PATH（不修改系统 PATH；旧参数 `-AddToPath` 仍可传入，但已不再必要）。脚本只做本地可逆操作，不联网、不请求提权。若终端是在安装前打开的，它不会自动获得新 PATH：请新开一个终端。旧版本安装器漏写 PATH 时，重新运行新版 `install.ps1`（或带 `-AddToPath` 的旧版）即可补齐。

直接从源码树运行（不安装）：

```powershell
platforms\windows\life-os.cmd    # 或 node bin\life-os.mjs
```

## 运行

```powershell
life-os                 # 打开离线 TUI（安装后新开一个终端；也可直接运行 "<InstallDir>\life-os.cmd"）
life-os doctor          # 环境自检（Node 版本、数据目录、可写性等）
life-os doctor --json   # 机器可读自检结果
life-os --version
```

常用按键：

- 数字键 `1`–`9`、`0`：直接切换顶级菜单视图（今日/任务/习惯/计划/笔记/项目/文件/代码/闹钟/设置；部分窄屏菜单会折叠显示 `›`，数字键仍有效）。
- `←` / `→`：仅在**顶层浏览态**按菜单顺序切到相邻视图（到边界即停，不破坏输入框、编辑器、树、选择器、模态框中的左右键语义）。
- `Tab` / `Shift-Tab`：切换到下/上一个视图（循环）；`Ctrl-T`：在赛博朋克（默认）/书籍/时尚/高对比/经典五套主题间循环并持久化。
- `?` 帮助，`Ctrl-P` 命令面板，`n` 新建任务，`Ctrl-S` 保存表单，`Space` 完成任务，`Ctrl-Q` 退出；完整快捷键见应用内帮助与 `docs/user-guide.md`。

终端缩放：布局按实际 `cols/rows` 实时重算（full / compact / minimal 断点）。推荐 80×24 及以上，40×12 已验证稳定；最小布局 20×6，更小的真实终端只按实际区域安全裁切、不输出越界帧。拖动/连续缩放窗口时采用 80ms 尾沿防抖：期间只记录最新尺寸、不向旧视口写整帧，尺寸安静 80ms 后按新尺寸重绘一次，规避旧版 conhost 在“连续 resize + 高频全屏 VT 重绘”下的系统级崩溃。

## 数据位置

| 内容 | 位置 |
| --- | --- |
| 用户数据（`data.json`、`journal.ndjson`、`backups/`、`files/`、`exports/` 等） | 默认 `%APPDATA%\life-os`；安装器用 `LIFE_OS_HOME` 指向 `-DataDir` |
| 运行状态/日志 | `%LOCALAPPDATA%\life-os`（可用 `LIFE_OS_STATE_DIR` 覆盖） |
| 配置/扩展配置 | 默认 `%APPDATA%\life-os`（可用 `LIFE_OS_CONFIG_DIR` 覆盖） |

覆盖数据目录：设置环境变量 `LIFE_OS_HOME=<目录>`。备份与恢复可在应用内「备份与恢复」完成；备份文件位于数据目录的 `backups\` 或导出目录。

## 已知限制

- 需要 Node.js 20+；发布包未捆绑 Node 运行时。
- 经典 conhost 对部分 Unicode 符号与颜色支持有限；颜色从不作为唯一信息载体，可切换 ASCII 模式或高对比主题/无颜色模式。
- 单写入者：同一数据目录同时只允许一个 life-os 进程；第二个进程会得到明确锁错误提示（`doctor --fix-lock` 可清理陈旧锁）。
- 本机运行验证仅覆盖 Windows 10/11 x64；Arch Linux 已随两端构建生成发布归档（`dist/life-os-arch-1.0.1.tar.gz`）并通过归档/哈希/可复现校验，但未在 Arch 宿主运行验证，发布清单中如实标记 `unverified`。Android/Termux 已移出源码与发布范围。
- 外部 shell/PTY 与后台常驻服务不在范围内；应用是完全离线 TUI。

## 验证

```powershell
node platforms\windows\smoke.mjs
```

真实 Windows 宿主上的冒烟测试会（均使用隔离临时目录，不触碰用户真实数据）：

1. 运行 `install.ps1` 用户级安装到隔离目录，检查生成的 `life-os.cmd` 与运行时（不含 `platforms/web`，无 `web` 子命令）；
2. 通过真实 `life-os.cmd` 启动 80×24 TUI：检查默认赛博朋克主题、数字键 1–9/0 直达、浏览态左右键切换、输入/表单/弹窗内左右键不越权、创建并保存任务、`Ctrl-T` 主题循环与重启后主题/任务持久化、`Ctrl-Q` 退出码 0；
3. 运行多尺寸布局与高频 resize 压力检查（9 种终端尺寸 + 2400 次随机 resize，进程不崩溃、帧不越界）；
4. 弹出真实 Windows 控制台窗口（`real-console-resize.ps1`，Win32 `MoveWindow`/`ShowWindow` 驱动 conhost 或 Windows Terminal），做 6 次确定尺寸切换 + 80 次快速连续 resize（含 8 次最大化/还原），记录控制台类型、尺寸序列、存活状态与真实 Ctrl-C 退出码；无交互式桌面/控制台窗口不可用时该检查明确失败并说明 `UNVERIFIED`，不伪造通过，也不以静默跳过冒充验证。

本机 Windows 10 x64（传统 `conhost`）实测：17/17 项通过；真实窗口快速缩放压力下进程存活、尾沿整帧重绘后 Ctrl-C 退出码 0。日志自动保存到 `%TEMP%\life-os-smoke\platform_windows.log`（设置 `LIFE_OS_RUN` 时写入该运行目录的 `evidence\platforms\smoke\platform_windows.log`），不会向源码/交付目录写日志。非 Windows 宿主会明确输出 `UNVERIFIED` 并以非零码退出，不会伪造通过。

## 升级与卸载

- **升级**：重新运行 `install.ps1`（可带相同参数）。安装器覆盖应用文件，不触碰 `-DataDir`；主题与数据设置保留。之后重新打开终端即可。
- **卸载**：
  ```powershell
  Remove-Item -Recurse -Force "$env:LOCALAPPDATA\Programs\life-os"
  # 如不再需要，可从用户 PATH 中手动移除上述安装目录（安装器默认添加）
  # 数据不会自动删除；确认不再需要后自行删除：
  # Remove-Item -Recurse -Force "$env:APPDATA\life-os"
  ```
- 先备份：数据目录中的 `backups\` 或「备份与恢复 → 创建备份」。
