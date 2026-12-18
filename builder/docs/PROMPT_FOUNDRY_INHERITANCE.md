# Prompt Foundry 继承与必要裁剪

life-os-builder 继承了 Prompt Foundry 的工作方式，但目标是一款**固定的产品生成器**，不是面向任意交付类型的通用 prompt foundry。下表说明继承、改造与不适用项，避免把“看起来像 PF 的目录结构”误当成机制。

| PF 特性 | 本交付物的落点 | 说明 |
|---|---|---|
| 薄入口、索引、按需模块 | `AGENTS.md`、`SKILL.md`、`INDEX.md`、`modules/*` | 常驻入口只做身份/边界/路由；阶段细节只加载当前模块 |
| 状态控制器与阶段门 | `checks/lifeos.mjs`、`checks/lib/state.mjs`、`checks/lib/gates.mjs` | 磁盘 state、哈希、锁、真实命令执行、失败计数、blocked/unblock |
| 契约与可判定验收 | `seed/life-os.contract.*`、`config/stages.json`、`config/work-packages.json`、`artifacts/verification.json` | 目标契约预先固化；architecture 生成 13 条真实验证命令并冻结 |
| 候选比较与择优 | `modules/10-architecture.md`、`artifacts/decisions.json` | 至少 2 条真实技术路线，采用 ADR 记录 |
| 独立验证 | `verifier-packet`、`modules/80-verify.md`、`verify --report` | 新 DSH 会话/独立 subagent；nonce + context id 不同 + 必需检查 |
| 真实检查与证据台账 | `checks/lib/gates.mjs`、`evidence/`、`runtime.jsonl` | 命令退出码、耗时、超时、日志脱敏、证据目录 |
| 局部修补与停机 | `modules/95-repair.md`、失败码、有限重试、`unblock`/`stop` | 不整篇重写、不删验收、不伪造 |
| 断点续跑 / 上下文压缩 | `state.json`、`handoffs/`、`prompts/*.context.json`、`metrics` | 换会话继续；handoff 限长；长日志留路径 |
| 单写者 / 子代理边界 | `config/work-packages.json` 的 owner/writeScopes；`modules/80-verify.md` | 并行包路径不重叠；独立验证由新上下文完成 |
| 错误压缩 / 最小轨迹 | gate 失败摘要、handoff 字段、runtime 事件 | 不把整份历史/日志塞进 prompt |
| 工具接口 / 失败降级 | `lifeos.mjs` CLI、非零退出、doctor、blocked/stopped | 不静默成功；缺少环境时阻塞而非假完成 |
| 预检护栏 / 人工确认 | `doctor`、init 配置校验、architecture 环境勘察、AGENTS 硬边界 | 不可逆动作（公网发布、覆盖用户数据、获取凭据、大额成本）先确认 |
| 记忆 / 元层 | 运行状态与 handoff 是本次运行的记忆；`metrics` 提供改进数据 | 本交付物是单目标生成器，不设跨运行的通用记忆库；元层建议写入交付说明/后续版本 |

## 有意的裁剪
- **不实现 LITE/BUILD/FOUNDRY/META 路由**：目标固定为 life-os，目标契约与阶段模块替代了通用交付类型路由。强行增加路由只会扩大上下文且无实际分支。
- **不实现通用 playbooks/**：本题材是固定目标；`modules/` 的舞台模块就是本题材的 playbook，`seed/life-os.contract.md` 是内容契约。
- **不内置自动模型调用/凭据管理**：用户确认采用 DSH 驱动（Q-002 默认路径）；控制器不读取 API key、不启动会话。自动 headless 编排是明确的未来扩展，而非隐藏行为。
- **不设独立 memory/ 目录**：每次运行有独立 run 目录；跨运行的经验不自动写入，避免污染后续生成。`metrics` 保留数据供人工改进版本。
- **不把子代理作为并行工作执行器**：默认单写者；独立验证允许新会话/独立 subagent；这是为了避免嵌套上下文无法计费/不可控。

## 继承的质量主张与限制
- 可运行机制先于文档：状态、门、真实命令、verifier、安装/发布脚本都能独立执行并留下证据。
- 确定性检查不交给模型自证：验证结果来自真实退出码/哈希；模型只负责语义工作。
- 限制明确：独立验证的上下文依赖执行纪律；哈希不抗恶意重算；未运行的检查不写通过；两平台任一缺少环境会阻塞。
