> Load when: 当前阶段是 `architecture`，需要选定 life-os 技术栈、架构、验证命令与执行计划。
> Reads: 运行快照 `plan/life-os.contract.md`、`plan/life-os.contract.json`、`plan/stages.json`、`plan/work-packages.json`、`plan/budgets.json`、`templates/architecture-decisions.template.json`、`templates/verification.template.json`、`templates/plan.template.json`、上一阶段 handoff（首阶段没有）。
> Produces: `artifacts/architecture.md`、`artifacts/decisions.json`、`artifacts/verification.json`、`artifacts/plan.json`、`handoffs/architecture.json`。

# 架构、技术选型与验证计划

本阶段不实现 life-os；本阶段把"怎么做"和"如何证明"定下来，并冻结验证命令。后面的阶段按此计划写代码。不要用文档结构代替可执行计划。

## 必须先看
1. 读当前阶段任务书（`prompts/architecture.md`）与目标契约的运行快照（`plan/life-os.contract.md`；需要机器可读字段时读 `plan/life-os.contract.json`）。快照由 init 冻结并受哈希保护；不要用交付包里的 seed 文件替代它。
2. 读运行快照 `plan/stages.json` 的 13 个测试命令 ID、`plan/budgets.json` 与 `plan/work-packages.json` 的 17 个工作包。
3. 读 `templates/` 中 architecture-decisions、verification、plan 的模板。

## 步骤
1. **环境勘察**：记录当前 `workspace` 已有文件和可用工具（Node、目标栈工具、git、测试工具等）。不自动安装未说明的系统依赖；缺工具时在计划中写清如何由用户在目标环境安装。
2. **候选比较**：给出至少 2 条真正不同的技术路线（语言/运行时/TUI 框架/存储方案至少两处不同）。例如 TypeScript+Node TUI、Go+终端 UI、Rust/TUI 都是可能方向，但必须按目标契约评估 Windows 与 Arch Linux 两平台下的 TUI 兼容性、本地优先数据、代码阅读、Markdown 渲染与交付维护成本。候选不能只是措辞不同。
3. **选定并记录 ADR**：写 `artifacts/decisions.json`，结构见模板，必须含 candidates（≥2）、chosen（stack/runtime/tui/storage）、decision、platformStrategy、dataModel、testing、risks。决策理由要能对应目标契约的质量、测试与平台要求。
4. **写架构文档** `artifacts/architecture.md`：
   - 组件边界、目录结构、数据流、TUI 状态与命令总线；
   - 本地存储、事务/崩溃安全、迁移与备份恢复方案；
   - 两平台入口与打包路径（Windows、Arch Linux）；不包含 Android/Termux 与 Web 入口；
   - 代码阅读/项目代码阅读的实现路径、Markdown 安全边界、扩展点；
   - 测试策略与可运行命令的映射、性能/无障碍考虑、已知限制。
5. **定义验证命令** `artifacts/verification.json`：必须为 `config/stages.json` 要求的 13 个 ID 定义真实命令（core_tests、tui_smoke、feature_a_tests、feature_b_tests、feature_c_tests、platform_windows、platform_arch、lint、full_tests、e2e、security_scan、docs_check、build_release）。结构：
   ```json
   {"schema_version":1,"commands":{"core_tests":{"argv":["..."],"cwd":".","timeoutSec":600,"expectExitCode":0,"description":"...","acceptance":["..."]}}}
   ```
   规则：argv 是真实可执行程序与参数，cwd 相对工作区且不含 `..`；不得是 `true`/`echo`/`node -e "process.exit(0)"` 之类恒真命令；不得只检查文件存在；每条必须有 description 与 acceptance 引用。命令由后面的阶段实现并执行。
   - 平台命令必须实际尝试构建/冒烟；当前环境不可用时必须让命令失败并说明原因，不能返回成功。完成运行需要所有平台都有真实证据。
6. **写执行计划** `artifacts/plan.json`：覆盖全部 17 个工作包。结构：
   ```json
   {"schema_version":1,"packages":[{"id":"core-data-storage","paths":["..."],"verification":["core_tests","full_tests"],"owner":"single-writer: core-data-storage"}],"integrationOrder":["..."]}
   ```
   每个包的 `paths` 是工作区内实际相对目录/文件；`verification` 必须引用 verification.json 中的命令；`owner` 标注单写者；`integrationOrder` 包含全部包且依赖在前；同组并行包（work-packages.json 的 parallelGroup）实际路径不得重叠。
7. **写 handoff** `handoffs/architecture.json`（固定字段，见阶段任务书；长内容写路径）。`changed_files` 可为空（本阶段不写源码）。
8. 运行 gate：
   `node <builder-root>/checks/lifeos.mjs gate --run <run>`

## 门的硬要求（提交前自检）
- decisions.json 至少两个候选、明确 chosen.stack 与 risks 风险；不选"同时支持所有语言"之类逃避。
- verification.json 定义全部 13 个命令；明显的占位、恒真（含常见 shell/timeout/nice 等包装）或只查文件存在的命令会被静态检查拒绝。静态检查只是启发式防线；命令语义真实性必须由后续阶段和独立 verifier 复核。
- plan.json 覆盖 17 个工作包；依赖顺序正确；并行组路径不重叠。
- 目标契约不修改；不要靠降低验收让 gate 通过。
- 验证计划在 gate 通过后被冻结；后续修改会被判失败。若发现计划本身错误，向用户说明并新建运行，不要手改冻结文件。

## 完成后
- gate 通过后运行 `next --run <run>` 进入 core 阶段。
- 失败按 `modules/95-repair.md` 修复。
