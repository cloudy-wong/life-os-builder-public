---
name: life-os-builder
description: 交付物B（生活操作系统构建器）。用于按 Prompt Foundry 式渐进加载、外部状态机、真实阶段门、token 预算与独立验证，在 DSH 中分阶段生成面向 Windows 与 Arch Linux 两平台的完整生产级 TUI 工具 life-os。当用户要求执行、继续、检查、修复或调整 life-os 构建，或要求用受控编排生成这个工具时加载。加载本技能只读取编排说明，不会自动启动模型会话、修改 DSH profile 或消耗模型费用。
---

# 交付物 · life-os-builder

**你不是 life-os 实现者，至少不是在这个目录。** 你的工作是用本包的控制器、模块与门禁，在磁盘状态驱动下把 life-os 的生成分阶段完成。最终源码与产物位于运行目录的 `workspace/`，不在本交付物目录。

## 一句话启动
把工作目录设为 **life-os-builder 根目录**（含本 `SKILL.md` 与 `AGENTS.md`），对 DSH 说：

> 执行 life-os-builder，生成完整生产级 life-os

然后读取 `AGENTS.md`、运行 `doctor`/`init`/`next`，按当前阶段模块执行。

## 核心原则
1. **薄入口 + 按需加载**：常驻只有 `AGENTS.md` 与 `INDEX.md`；阶段细节读当前 prompt 与当前模块，不预读全部。
2. **外部状态**：`<run>/state.json` 是唯一事实来源；阶段、尝试、门、handoff 与证据落盘；可换会话续跑。
3. **真实门禁**：gate 真实运行 `artifacts/verification.json` 声明的命令，记录退出码/耗时/日志；不信任自述。
4. **独立验证**：verify 阶段必须生成 packet 并让全新 DSH 会话/独立 subagent 核验；生产上下文不得自证。
5. **token 纪律**：handoff 限长，长日志/源码只给路径；指标只记录实际用量，缺失标 unknown。
6. **诚实边界**：无法验证的平台保持 blocked；不伪造、不删验收、不修改冻结的 verification.json。

## 最常用命令
```bash
node checks/lifeos.mjs help
node checks/lifeos.mjs doctor
node checks/lifeos.mjs init --run life-os-run
node checks/lifeos.mjs status --run life-os-run
node checks/lifeos.mjs next --run life-os-run
node checks/lifeos.mjs gate --run life-os-run
# verify 阶段
node checks/lifeos.mjs verifier-packet --run life-os-run
node checks/lifeos.mjs verify --run life-os-run --report <report.json>
# 诊断/恢复
node checks/lifeos.mjs metrics --run life-os-run --json
node checks/lifeos.mjs stop --run life-os-run --reason "<原因>"
node checks/lifeos.mjs unblock --run life-os-run --reason "<人工依据>"
node checks/lifeos.mjs unlock --run life-os-run --force
node checks/lifeos.mjs upgrade --run life-os-run
node checks/lifeos.mjs replan --run life-os-run --file <stages.json> --reason "<原因>"
```

## 阶段（9 个）
`architecture → core → features-a → features-b → features-c → platforms → quality → verify → package`

阶段模块与加载条件见 `INDEX.md`；每个阶段模块都在 `modules/`。`architecture` 选定技术栈并把验证命令写入 `artifacts/verification.json`；其后的 gate 会冻结该文件，防止验收被悄悄降低。

## 运行前准备
- Node.js ≥ 20（控制器只用标准库；无 npm 依赖）。
- 一个可写的运行目录（默认当前目录下 `life-os-run`）。
- 生成 life-os 的目标技术栈工具链（由 architecture 阶段的 ADR 选择；当前环境缺失会如实阻塞）。
- 独立验证需要一个**新的 DSH 会话或独立 subagent**（不继承生产上下文）。
- 不需要模型 API key 给控制器；模型调用由 DSH 宿主按你的正常方式处理。本包不读取或保存凭据。

## 安装为 DSH skill（可选）
```bash
# 项目级
node scripts/install.mjs install --scope project --project-root <project-root>
# 用户级
node scripts/install.mjs install --scope user
# 升级/覆盖（保留已有 runs）
node scripts/install.mjs install --scope project --force
# 卸载（默认不删 run 数据）
node scripts/install.mjs uninstall --scope project
```
安装脚本会拒绝装到源树内部，并在覆盖时保留未由 manifest 管理的数据。

## 加载地图（不要全读）
- 冷启动/边界/入口：`AGENTS.md`（先读）
- 文件索引与加载条件：`INDEX.md`
- 当前阶段：`prompts/<stage>.md` + `modules/` 中当前模块
- 目标规范：`seed/life-os.contract.md`（按阶段相关章节读）
- 当前验证命令：`artifacts/verification.json`（由运行生成）
- 执行手册与限制：`docs/RUNBOOK.md`、`docs/RISK_REGISTER.md`
- 设计原理：`docs/ARCHITECTURE.md`、`docs/LLM_PRINCIPLES.md`

## 交付物边界
- 本包是**编排器**，不是 life-os 源码或预编译包；不含 exe 或发布归档。
- 控制器不调用模型、不管理凭据、不自动启动 DSH 会话；无默认遥测/网络请求。
- 目标环境为 Windows 与 Arch Linux 两平台；Android/Termux、Web 浏览器入口、原生 APK、云端同步与关闭应用后的后台守护闹钟不在当前范围内。
- 已知限制与失败路径见 `docs/RUNBOOK.md`、`docs/RISK_REGISTER.md`。遇到无法验证/预算耗尽，正确结果是停止并报告，不是伪造。
