# INDEX · 按需加载地图

常驻只有 `AGENTS.md` 与本文件。阶段细节放在 `modules/`，不要预读全部。

## 阶段 → 模块

| 阶段 | 先读文件 | 何时加载 |
|---|---|---|
| architecture | `modules/10-architecture.md` | 选定技术栈、写 ADR、定义 13 个验证命令、工作包计划 |
| core | `modules/20-core.md` | 实现存储、领域基础、TUI 外壳与最小纵切 |
| features-a | `modules/30-features-a.md` | 任务、习惯、计划规划、日常待办 |
| features-b | `modules/40-features-b.md` | 日记/随手笔记、项目、Markdown 渲染 |
| features-c | `modules/50-features-c.md` | 文件/文件夹、代码阅读、项目代码阅读、闹钟、搜索/命令面板/主题/帮助/扩展 |
| platforms | `modules/60-platforms.md` | Windows 与 Arch Linux 入口、打包与平台证据 |
| quality | `modules/70-quality.md` | 测试矩阵、安全、无障碍、性能、文档、quality-report |
| verify | `modules/80-verify.md` | 生成 verifier packet、新上下文核验、提交报告 |
| package | `modules/90-package.md` | 两平台产物、校验和、发布清单、done |
| 失败/阻塞 | `modules/95-repair.md` | gate 失败、命令非零、预算超限、验证失败、blocked |

## 需要什么 → 读什么

- 当前阶段的输入与命令：`prompts/<stage>.md`（由 `next` 生成）与 `prompts/<stage>.context.json`。
- 目标产品要求：`seed/life-os.contract.md`；机器可读字段用 `seed/life-os.contract.json`。
- 阶段/命令 ID/预算：`config/stages.json`、`config/budgets.json`、`config/work-packages.json`。
- 验证命令定义：运行工作区里的 `artifacts/verification.json`（architecture 阶段生成，之后冻结）。
- 当前运行的 handoff 摘要：`<run>/handoffs/<前一阶段>.json`（已在 prompt 摘要中；完整文件按需读）。
- 当前运行的证据：`<run>/evidence/<stage>/<gate>/<commandId>.json` 与同名 `.log`；不要整段读日志。
- 架构决策与计划：`<run>/artifacts/decisions.json`、`plan.json`、`architecture.md`。
- 质量与发布：`<run>/artifacts/quality-report.json`、`platform-evidence.json`、`release-manifest.json`。
- 独立验证：`<run>/verifier/packet.json`、`packet.md`、`report.json`。

## 命令入口（控制器）
`node <builder-root>/checks/lifeos.mjs <command>`；支持命令见 `help`：
`help doctor init status next gate verifier-packet verify stop unblock unlock metrics upgrade replan`

典型冷启动：
```bash
node checks/lifeos.mjs doctor
node checks/lifeos.mjs init --run life-os-run
node checks/lifeos.mjs next --run life-os-run
# 读当前 prompt 与 modules/<current>.md，在 <run>/workspace 写代码，写 handoff
node checks/lifeos.mjs gate --run life-os-run
```

## 设计与运维文档
- `README.md`：定位、安装、完整上手。
- `START-HERE.md`：最短冷启动。
- `docs/ARCHITECTURE.md`：组件、状态机、数据流、门与验证。
- `docs/LLM_PRINCIPLES.md`：8 项 LLM 原理到机制的映射与边界。
- `docs/RUNBOOK.md`：执行循环、失败/恢复、发布与升级。
- `docs/RISK_REGISTER.md`：风险、隐私与停机条件。
- `docs/PROMPT_FOUNDRY_INHERITANCE.md`：Prompt Foundry 特性继承、裁剪与边界。
- `manifest.json`：文件/哈希/入口/任务检查（由 release 构建脚本生成）。

## 13 个目标验证命令 ID（必须由 architecture 阶段定义）
`core_tests` `tui_smoke` `feature_a_tests` `feature_b_tests` `feature_c_tests`
`platform_windows` `platform_arch`
`lint` `full_tests` `e2e` `security_scan` `docs_check` `build_release`

## 加载纪律
1. 先 `next`，读 prompt 与当前模块；只打开 prompt 列出的文件。
2. 需要额外上下文时用路径/关键词检索；不要读完整日志或全部历史证据。
3. 不要在你当前会话里复制/改写本系统全部说明；需要规则时回读对应文件。
