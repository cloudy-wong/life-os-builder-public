# 质量说明

本文说明 life-os 1.0.2 的质量门槛、测试矩阵、实测结果与已知限制。数字来自可复现命令及其结果文件，不手工改写“通过”结论。交付 **Windows 10/11、Arch Linux 两端纯终端 TUI 发布包**；Windows 已在本机真实验证，Arch Linux 已构建归档但尚未在对应宿主运行验证；Android/Termux 与 Web 版本已移除。

## 1. 质量门槛

| 维度 | 门槛 | 验证方式 |
|---|---|---|
| 功能与持久化 | 每个领域服务/视图有单测与真实子进程端到端流程 | `node --test` 各套件 + `scripts/tui-smoke.mjs` |
| 导航与主题 | `1`–`9`/`0`/`-` 直达 11 个主入口；方向键在浏览态遍历 11 个视图并在首尾停止、在控件内只移动光标；Ctrl-T 五主题循环并持久化；24bit 首页实测多色相 | `tui-smoke.mjs`、`views.test.mjs` 与 `design-system.test.mjs` |
| 自适应与稳定 | 多终端尺寸（含 40×12、60×18、80×24、120×36、200×50）下全视图不越界；2400 次高频 resize 不崩溃；布局下限 20×6，更小的真实区域安全裁切 | `tui-smoke.mjs` 与 `test/core/design-system.test.mjs` |
| 设计系统 | token 间距/图标/角色、五主题、组件层级与对比度断言 | `test/core/design-system*.test.mjs`、主题/布局测试 |
| 无障碍 | 80×24 可用、纯键盘、颜色不是唯一信号、Unicode/ASCII 回退 | `test/a11y/a11y.test.mjs` 与冒烟等宽断言 |
| 性能 | 启动、万条任务交互与搜索响应在阈值内 | `test/perf/perf.test.mjs` 与运行目录 `artifacts/quality-report.json` |
| 安全与输出 | 路径围栏、符号链接逃逸、控制/转义序列、脱敏、静态禁用模式 | `test/security/`、`scripts/security-scan.mjs`、`scripts/lint.mjs` |
| 文档 | 必需文档存在、最小体量、相对链接与命令示例有效、版本一致 | `scripts/docs-check.mjs` |
| 发布 | 可复现两端产物（Windows zip、Arch Linux tar.gz）、可执行权限、SHA-256 与清单；运行验证状态与证据一致 | `scripts/build-release.mjs --verify` |

## 2. 测试矩阵

- `test/core/`：存储快照/日志/恢复、schema 迁移、锁、配置、日志脱敏、设计系统、主题、布局与组件。
- `test/features-a/`：任务、习惯、计划与目标、今日待办。
- `test/features-b/`：笔记、项目、Markdown。
- `test/features-c/`：文件、代码阅读、闹钟、搜索、扩展、跨切面视图。
- `test/e2e/`：真实子进程键盘流程、重启持久化、备份恢复。
- `test/a11y/`：无障碍与颜色独立性；`test/perf/`：性能；`test/security/`：路径围栏与输出安全。
- `scripts/tui-smoke.mjs`：真实子进程 + 80×24 虚拟终端（管道按键）冒烟——默认赛博朋克、`1`–`9`/`0`/`-` 直达 11 个视图（含回收站）、方向键遍历全部 11 个视图并验证首尾停止与控件内方向键、表单中间插入、主题循环、帮助、退出码与持久化、`doctor --json`，以及多尺寸布局与高频 resize 压力。
- `platforms/windows/smoke.mjs`：Windows 安装器、启动器、运行时文件齐全、无 Web 残留、数据目录、重启持久化与 `doctor`；调用共享 TUI 冒烟（真实子进程），并驱动真实 Windows 控制台窗口做连续缩放/最大化还原压力测试。冒烟调用安装器时显式传 `-NoAddToPath`，不修改运行者的真实 PATH；安装器默认写 PATH 与跳过开关另行在隔离环境中验证。

## 3. 运行方式

```powershell
node scripts/full-tests.mjs
node scripts/tui-smoke.mjs
node platforms\windows\smoke.mjs
node scripts/lint.mjs
node scripts/security-scan.mjs
node scripts/docs-check.mjs
node scripts/build-release.mjs --verify
```

## 4. 实测结果（本次交付）

- **Windows 平台冒烟**：`platforms/windows/smoke.mjs` 17/17 通过。除安装器/启动器/无 Web 残留/重启持久化外，本机真实 `conhost` 窗口经 Win32 改尺寸完成 6 次确定尺寸 + 80 次快速连续 resize（含 8 次最大化/还原）：`consoleType=conhost`、进程存活、真实 Ctrl-C 退出码 0；日志含控制台类型、尺寸序列与退出码。真实控制台不可用时命令非零失败并标注 `UNVERIFIED`，不跳过伪造。安装器默认把安装目录追加到当前用户 PATH，`-NoAddToPath` 可跳过；两种分支分别在本机实测，冒烟本身带 `-NoAddToPath` 隔离。对 `dist/life-os-windows-1.0.2.zip` 解压后的独立副本复跑同一冒烟，同样 17/17 通过，确认实际发布归档可安装、可运行并持久化。
- **TUI 冒烟**：12 项全通过（80×24 虚拟终端、真实子进程，收到 160205 字节输出），覆盖默认 `cyberpunk` 主题、`1`–`9`/`0`/`-` 直达、方向键遍历 11 个视图与首尾停止、控件内方向键语义、表单光标编辑、五主题循环、9 种尺寸与 2400 次 resize、真实子进程持久化。
- **测试套件**：`full-tests` 运行 28 个测试文件、168 项全部通过。最新完整回归中 `core/` 行覆盖率为 90.15%（4711/5226 行，23 个文件，阈值 70%）；全部被测源码 85.24%（13015/15269 行，59 个文件；V8 覆盖率与计时存在正常的运行间波动）。其中新增的旧式 Windows 控制台宽度兼容回归覆盖检测、底行保守裁剪、默认行为不变。
- **性能（带覆盖率插桩实测，Windows 10 Pro x64 / Node v24.19.0 / 4 逻辑核）**：启动首帧中位 512.31ms（阈值 3000ms）、1 万条任务真实事务交互中位 1.38ms（阈值 200ms）、1 万条任务搜索中位 34.07ms（阈值 1000ms）；详细样本与环境见 `test-results/perf-results.json`。
- **静态门**：`lint.mjs` 通过；`security-scan.mjs` 通过（含 Web 移除断言）；`docs-check.mjs` 通过。
- **发布**：`build-release.mjs` 生成 `dist/life-os-windows-1.0.2.zip`（116 个文件）、`dist/life-os-arch-1.0.2.tar.gz`（115 个文件）、`SHA256SUMS.txt` 与 `artifacts/release-manifest.json`；`--verify` 从源码对两端产物逐字节复算通过，最终归档的 SHA-256 与大小随 GitHub Release 附件公布。归档回读核对文件清单、关键文件、版本、平台目录隔离（各归档只含自身平台目录与 `shared`）及安装脚本/`bin/life-os.mjs` 的可执行位。Windows 清单为 `passed`（本机平台证据），Arch Linux 为 `unverified`（尚未在对应宿主真实运行）；两端均完成构建校验，只有 Windows 完成本机运行验证。

> 以上结果来自本次运行环境（Windows，Node v24.19.0）。覆盖率与最新计数见运行目录 `artifacts/coverage-summary.json` 与各命令的原始输出。

## 5. 已知限制

- Arch Linux 已生成发布归档（`tar.gz`，非原生 `pacman` 二进制包），但未在真实 Arch 宿主运行验证；`release-manifest.json` 中如实标记 `unverified`，需在对应宿主运行平台 `smoke.mjs` 取证。Windows 本机仍只对 Windows 产物做了真实安装/运行验证。
- 闹钟仅在应用运行期间触发，不注册系统后台任务。
- 语法着色为轻量词法级；大文件预览有上限并给出提示。
- 本地单用户存储，单实例锁阻止多个写入进程；不提供多机同步或网络服务。
- 终端能力差异（真彩/256 色/16 色/无颜色）自动降级；推荐 80×24 以上，40×12 已验证，布局下限 20×6，更小的真实终端只按实际区域安全裁切。
- Windows 经典 conhost 在“连续窗口 resize + 高频整帧重绘”下可能自身崩溃（本机 19041 实测 `BEX64`）；应用侧以 80ms 尾沿防抖规避，拖动期间不写整帧，安静后重绘一次。Windows Terminal 未在本机单独实测，使用同一标准终端 resize 事件路径。
