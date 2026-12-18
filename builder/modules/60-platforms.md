> Load when: 当前阶段是 `platforms`，需要实现并验证 Windows 与 Arch Linux 两个平台入口与打包。
> Reads: 当前任务书、`artifacts/decisions.json`、`artifacts/plan.json`、`artifacts/verification.json`、上一阶段 handoff、目标契约中两个平台与 release/security/data 要求。
> Produces: 两平台入口、打包/安装脚本、平台文档、`artifacts/platform-evidence.json`、`handoffs/platforms.json`；两个平台命令通过。

# 两平台入口、打包与证据

## 平台要求（必须逐项满足）
- **Windows**：Windows 10/11 x64 在 Windows Terminal/PowerShell 直接运行；启动脚本或可执行产物；数据目录遵循平台约定；不依赖 WSL、管理员权限或未声明的系统组件。
- **Arch Linux**：按文档可复现安装/运行（AUR/PKGBUILD 或安装脚本+运行时）；XDG 数据目录；无需 root 运行。

Android/Termux 与 Web 浏览器入口不在当前目标范围内，不要为其生成入口、打包或验收项。

## 做法
1. 按 ADR 的 platformStrategy 在工作区实现入口、启动器、构建/打包脚本和平台文档；不要只写 README 说明。
2. 为每个平台实现 `verification.json` 中对应的平台命令引用脚本（platform_windows、platform_arch）。它必须真正构建/启动/冒烟并退出 0。当前环境不具备验证条件时，命令必须**失败并解释原因**，不能返回成功或静默跳过；否则最终会被 gate 阻止。
3. 平台间共享核心，不复制业务逻辑；平台差异集中到适配层。只在本地运行，不引入 Web 服务；不要在日志中泄露密钥/令牌。
4. 生成 `artifacts/platform-evidence.json`，结构见模板：两平台都必须 `status=passed`、command 与契约一致、evidence 非空。证据必须来自实际运行，不能编造。若平台未验证，保持未通过并使运行 blocked。
5. 平台文档至少包含安装、运行、数据位置、已知限制、卸载/升级；命令要能照做。
6. 运行两个平台命令；在 gate 中它们会再次被真实执行。
7. 写 `handoffs/platforms.json`，运行 gate。

## 完成判定
- 两个平台命令全部退出 0 且有日志；
- platform-evidence 两平台齐全且真实；
- 每个平台有可复现入口、数据策略与文档；
- 未用其它平台结果替代；无伪造/跳过；
- 无开放 P0/P1。

## 失败时
若某平台在当前主机不可验证，正确结果是 blocked，而不是伪造 passed。按 `modules/95-repair.md` 记录阻塞并提供在相应环境运行/CI 的明确步骤。不得修改目标契约删除平台。

## 完成后
gate 通过后运行 `next --run <run>` 进入 quality。
