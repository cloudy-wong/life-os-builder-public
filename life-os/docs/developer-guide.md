# 开发者指南

面向维护者的工作说明。环境：**Node.js ≥ 20**（验证环境 v24.19.0），零运行时依赖。交付 **Windows 10/11、Arch Linux 两端纯终端 TUI 发布包**（共用同一份内核）；Windows 已在本机真实验证，Arch Linux 产物已构建但尚未在对应宿主运行验证；Android/Termux 与 Web 版本已移出源码范围。

## 1. 运行与调试

```bash
node bin/life-os.mjs               # 交互式 TUI
node bin/life-os.mjs doctor --json # 数据目录与存储自检
node bin/life-os.mjs version
node scripts/tui-smoke.mjs         # 真实子进程 80x24 冒烟（约 1 分钟）
node scripts/lint.mjs              # 语法、禁用模式、版本一致性
node scripts/security-scan.mjs     # 秘密/动态执行/外联/Web 移除检查
node scripts/docs-check.mjs        # 文档、链接与命令示例检查
node scripts/full-tests.mjs        # 全部单测 + 覆盖率 + e2e
node scripts/build-release.mjs     # 生成两端 dist 产物（Windows zip、Arch Linux tar.gz）与校验和
node scripts/build-release.mjs --verify
```

测试时用 `DSH_LIFEOS_HOME` 指向隔离的临时目录；`LIFE_OS_CONFIG_DIR`/`LIFE_OS_STATE_DIR` 可隔离配置与状态。`DSH_LIFEOS_FORCE_TUI=1` 可在非 TTY 中强制进入 TUI。默认数据目录为 `%APPDATA%\life-os`（Windows）。

## 2. 目录导览

```
bin/life-os.mjs                 CLI 参数解析与命令分发（tui/doctor/version/help）
core/app.mjs                    App：视图注册、命令面板、模态栈、主题、渲染与 resize 防抖
core/storage/                   store、schema、migrations、backup、config、logger、paths、errors、lock
core/tui/                       screen、input、design-tokens、components、widgets、theme、layout、command-bus、modals
services/                       tasks、habits、planning、daily、notes、projects、files、code、alarms、search、context
features/                       home、tasks、habits、planning、journal-notes、projects、files、code、alarms、ux-cross-cutting
extensions/                     示例扩展与宿主（只读命令）
platforms/windows/              life-os.cmd、install.ps1、smoke.mjs、README
platforms/arch/                 Arch Linux 的安装入口、PKGBUILD、参考文档与真实宿主冒烟脚本
scripts/                        tui-smoke、lint、full-tests、security-scan、docs-check、build-release、zip、tar
test/                           core、features-a、features-b、features-c、e2e、security、a11y、perf
docs/                           用户、快捷键、备份恢复、故障排查、架构、开发、安全、平台、质量、扩展
```

## 3. 测试矩阵

- **单测**：`test/core/*.test.mjs`（存储、迁移、锁、配置、设计系统、主题、布局、组件）、`test/features-a|b|c/*.test.mjs`（领域服务与视图）、`test/a11y/`、`test/perf/`、`test/security/`（路径围栏、符号链接逃逸、ANSI/输入注入、输出脱敏）。
- **端到端**：`test/e2e/` 用真实 Node 子进程驱动 TUI，覆盖任务、习惯、笔记、计划、项目、搜索、设置备份恢复与重启持久化。
- **冒烟**：`scripts/tui-smoke.mjs` 在真实 PTY 子进程中检查默认赛博朋克主题、`1`–`9`/`0`/`-` 直达（含回收站）、左右方向键遍历全部 11 个视图并在首尾停止、控件内方向键语义、Ctrl-T 五主题循环、帮助、退出后持久化与 doctor，并覆盖 9 种终端尺寸全视图不越界及 2400 次高频 resize 不崩溃；`platforms/windows/smoke.mjs` 验证安装器、启动器、无 Web 残留、数据持久化。
- **质量门**：`full-tests.mjs` 统计核心目录行覆盖率（≥70%）；`lint.mjs`、`docs-check.mjs`、`security-scan.mjs` 均为退出码门。

## 4. 设计系统与主题约定

- 新代码使用 `design-tokens.mjs` 的间距/图标数量与 `theme.mjs` 的角色样式，不直接写死颜色；颜色语义同时配合文字或符号。
- 新主题需在 `theme.mjs` 注册名称、标签、角色样式，加入 `THEME_NAMES` 顺序并更新测试与文档；默认 `cyberpunk`。
- 视图渲染必须使用传入的 `box`，不得假设固定行列；`box.w` 越界时用 `truncateToWidth`/`padToWidth` 裁切。
- 方向键处理：表单/编辑/阅读器/树需要方向键时自行消费；普通列表视图保留给 App 做视图切换时可显式声明。不要在没有控件语境时拦截全局键。

## 5. 存储与迁移

`Store` 负责快照+WAL 落盘；新增字段先提升 schema 并在 `migrations.mjs` 写真实迁移，再更新测试。不要直接改 `data.json` 绕过服务层。日志输出经过 `logger.mjs` 脱敏。

## 6. 发布

`node scripts/build-release.mjs` 读取 `package.json` 版本并核对 `core/app.mjs` 的 `APP_VERSION`，以固定排序与时间戳生成两端产物：`dist/life-os-windows-1.0.0.zip`（STORED zip）、`dist/life-os-arch-1.0.0.tar.gz`（ustar + gzip），写入 `dist/SHA256SUMS.txt` 与 `artifacts/release-manifest.json`。每个归档顶层目录为 `life-os-1.0.0/`，只包含本平台目录与 `shared`，不混入其他平台入口；安装脚本与 `bin/life-os.mjs` 保留可执行位；归档回读校验文件清单、版本、关键文件与权限。`--verify` 从源码逐字节复算两端产物并比对磁盘文件、校验和与清单。清单 `platforms.*.status` 只依据运行目录 `artifacts/platform-evidence.json`：Windows 本机真实验证为 `passed`；Arch Linux 无真实宿主证据时如实为 `unverified`，构建成功不冒充运行验证。

## 7. 提交与边界

- 不改动冻结的验收契约与验证脚本以降低标准；不伪造测试证据。
- 不引入运行时依赖；不执行用户数据作为代码；不添加网络外联。
- 文档修改后运行 `node scripts/docs-check.mjs`，确保链接与命令示例有效。
