# ARCHITECTURE · life-os-builder

## 定位
life-os-builder 是 DSH 可执行的编排系统：它不实现 life-os，而是在一次受控运行中把需求变成目标契约、阶段计划、验证命令、证据、独立验证与最终产物。核心设计目标是让长程 LLM 执行可恢复、可计量、可检查、避免自证。

## 组件

| 组件 | 文件 | 职责 |
|---|---|---|
| 薄入口 | `AGENTS.md`、`SKILL.md` | 身份、硬边界、冷启动命令、路由 |
| 加载地图 | `INDEX.md` | 阶段/任务到模块与文档的按需触发 |
| 阶段模块 | `modules/10-*.md` … `90-*.md`、`95-repair.md` | 每阶段目标、步骤、产物、门禁、修复 |
| 阶段与预算 | `config/stages.json`、`config/budgets.json` | 9 阶段顺序、必需产物/命令、补丁/尝试/字符预算 |
| 工作包 | `config/work-packages.json` | 17 个可验收包、依赖、写范围、并行组 |
| 目标契约 | `seed/life-os.contract.json`、`seed/life-os.contract.md` | 两平台/17 功能族/横切质量的可验收要求 |
| 控制器 | `checks/lifeos.mjs` + `checks/lib/*` | 状态机、锁、上下文、门、证据、verifier、replan、upgrade、metrics |
| 自查 | `checks/verify_delivery.mjs`、`selftest.mjs`、`acceptance.mjs` | 交付物结构与行为验证 |
| 安装/发布 | `scripts/install.mjs`、`scripts/build-release.mjs` | DSH skill 安装、ZIP 与 SHA256、manifest |
| 文档 | `README.md`、`START-HERE.md`、`docs/*` | 使用、原理、运维、风险、Prompt Foundry 继承/裁剪 |

控制器只用 Node.js 20+ 标准库（无 npm 依赖）；安装/发布脚本也一样。

## 运行目录
`init` 创建（默认 `./life-os-run`；可用 `--run`）：

- `state.json` / `state.md`：唯一事实来源；当前阶段、状态、尝试、计划哈希、verifier、failure。
- `runtime.jsonl`：追加式事件流；每条含 `prevHash`/`hash` 哈希链，便于发现损坏。
- `plan/`：`stages.json`、`budgets.json`、`work-packages.json`、`life-os.contract.json` 的初始化快照；state 记录 SHA-256。
- `prompts/`：`next` 生成的当前阶段任务书与上下文清单。
- `handoffs/`：各阶段固定字段 JSON（≤预算字符数）。
- `artifacts/`：架构决策、验证命令计划、质量报告、平台证据、发布清单。
- `evidence/<stage>/<gate-batch>/`：每个命令的证据 JSON 与脱敏日志。
- `verifier/`：packet、report、历史归档。
- `workspace/`：life-os 代码与产物的唯一位置（交付包不包含）。

## 状态机
阶段固定为：
`architecture → core → features-a → features-b → features-c → platforms → quality → verify → package → done`

- `current_stage` 只在 gate 成功时前进一步。`stage_attempts` 记录各阶段失败次数；`total_failed_gates` 记录自上次 init/unblock 以来的失败次数。
- 状态值为 `active | blocked | done | stopped`。失败达到阈值（默认每阶段 2 次、总计 12 次）进入 `blocked`；`unblock --reason` 经人工确认后恢复并保留历史证据；`stop --reason` 终止。
- 每次写入 state 前计算规范化哈希（去掉 `integrity` 后哈希），并保存；读取时校验。`runtime.jsonl` 使用事件哈希链。确定损坏/手改会拒绝继续；这防误改，不防御拥有写权限者恶意重算。
- 变更命令使用 `.lock` 互斥文件（`open('wx')`）；退出时清理。遗留锁需 `unlock --force` 显式清理。
- 状态/证据/计划文件使用临时文件 + 原子 rename 写入（Node API，跨 Windows/Linux）。

## init 与计划冻结
- `init` 校验包内静态配置（阶段、预算、工作包、目标契约、模块存在），将配置快照写入 `plan/` 并记录哈希。之后的 `status`/`next`/`gate` 都校验快照哈希；运行中不直接信任安装目录后续变化。
- `replan --file ... --reason ...` 只允许在尚无任何 gate 通过时使用：验证新计划、备份旧计划、重写快照、更新哈希并记录原因；一旦有阶段通过则拒绝。
- `architecture` gate 成功后，state 记录 `verification_sha256`。后续 gate 重新计算 `artifacts/verification.json` 哈希；不一致被视为篡改验收并失败。这是“不能删验收过关”的硬机制。
- 阶段冻结后如需修改验收计划：停止并向用户说明，建议新建运行（或未来通过版本升级机制）。不要原地删除验收。

## 上下文工程
- `next` 生成 `<run>/prompts/<stage>.md` 与 `<run>/prompts/<stage>.context.json`。
- task 文件只包含：环境与运行摘要、当前阶段目标、允许读取的文件（绝对路径、角色、字符数）、必读模块、验证命令 ID、budget、固定字段 handoff 要求、上一阶段 handoff 的摘要字段。
- 默认不内联其他阶段模块、完整日志、源码或历史 gate 输出；需要时按路径检索。若上一阶段摘要导致超预算，先裁剪摘要字段；仍超则拒绝生成并给出修复建议。
- `handoff` 字段：`stage, summary, delivered, changed_files, commands_run, decisions, open_issues, next_inputs, executor_context_id`，可选 `usage`。大小由 `budgets.maxHandoffChars` 限制。
- 预算：prompt/context ≤ 30000 字符、handoff ≤ 8000 字符、命令输出摘要 ≤ 2000 字符、每阶段失败尝试 2、总失败尝试 12（可在 config 覆盖，但需在初始化前的计划里体现）。
- `metrics` 只把 prompt 字符/4 标记为估算；实际 token 仅从 handoff.usage 读取，缺失阶段标记 unknown。

## 真实阶段门
gate 顺序（当前或历史阶段）：
1. 读取并校验 state（哈希）、计划快照、handoff 存在/字段/大小；
2. 校验工作区与冻结的 verification 计划；architecture 阶段校验 decisions/verification/plan 三个特殊产物；
3. 对 `requiredCommands`：从 `artifacts/verification.json` 读取命令定义，静态检查明显占位/恒真/仅文件存在（这是启发式，不能证明语义）；在 `workspace` 下用 `spawn` 直接执行（无 shell）；捕获 stdout/stderr、退出码、超时、耗时；证据写到 `evidence/<stage>/<gate-batch>/<id>.json`，日志脱敏；命令失败即 gate 失败；
4. 校验本阶段必需产物存在、非空、JSON 可解析；
5. 特殊门：
   - `platforms`：`platform-evidence.json` 两平台全部 `passed` 且证据非空；
   - `quality`：`quality-report.json` 覆盖测试/安全/无障碍/性能/文档/覆盖率/缺陷阈值；覆盖率例外需写 reason/scope/evidence，后续 verifier 必须补 `coverage-exception` 检查；
   - `verify`：state 中 verifier 报告已提交、pass、nonce 正确、context id 不同、报告文件哈希一致、必需检查齐全；同时重跑全部 13 个验证命令；
   - `release`：`release-manifest.json` 两平台产物存在、sha256 实际重算一致、文档/许可证/变更记录存在；同时重跑全部 13 个验证命令。
6. 全部通过才推进 current_stage。失败记录当前尝试与失败摘要，不推进。

gate 使用唯一 `gate-<timestamp>-<rand>` 证据目录，保留不同尝试的证据；成功阶段的 gate 记录与证据不会被后续阶段移除。

## 验证命令计划（目标）
`artifacts/verification.json` 由 architecture 阶段生成，必须定义 13 个 ID：
`core_tests, tui_smoke, feature_a_tests, feature_b_tests, feature_c_tests, platform_windows, platform_arch, lint, full_tests, e2e, security_scan, docs_check, build_release`。
每个命令有 `argv`、`cwd`、`timeoutSec`、`expectExitCode`、`description`、`acceptance`。命令必须真实运行测试/构建，不得是明显的恒真/占位命令；静态黑名单只能拦截部分形式，独立 verifier 必须复核测试语义与命令内容。architecture gate 通过后该文件冻结。

## 独立验证
- `verifier-packet` 在 verify 阶段生成随机 nonce、producer_context_id、目标契约哈希、验证命令、证据索引、质量报告哈希与 required_checks，写入 `verifier/packet.json` 和 `packet.md`。
- 独立上下文（新 DSH 会话或独立 subagent）按 `modules/80-verify.md` 核验并写 report JSON。报告需有相同 nonce、不同的 verifier_context_id、逐项 checks 与 findings。
- `verify --report` 校验字段、nonce、上下文不同；pass 必须覆盖全部必需检查、无 P0/P1 finding、至少一条 evidence_paths；若有 coverage.exception，必须额外有 `coverage-exception` 检查通过。合格报告写入 `verifier/report.json` 并记录哈希；verify gate 还会重跑目标检查。
- 限制：控制器不能密码学证明报告作者；独立性依赖执行者遵守流程。见 `docs/RUNBOOK.md` 与 `RISK_REGISTER.md`。

## 目标产品契约与工作包
- `seed/life-os.contract.*` 定义两平台（Windows 与 Arch Linux）、17 功能族、7 项横切、质量阈值、13 个测试命令 ID 与非目标。
- `config/work-packages.json` 定义 17 个工作包（覆盖 17 功能、2 平台，另含 foundation/quality/release），带依赖、写范围、并行组、验收与预算。`architecture` 的 `plan.json` 必须把所有包映射到实际路径、验证命令和单写者，并按依赖排序；同组并行路径不得重叠。
- 目标技术栈由 architecture 的 ADR 选择；控制器对栈保持中立，通过 verification 命令执行真实检查。

## 安装与发布
- `scripts/install.mjs` 用 manifest 管理复制/升级/卸载，拒绝安装到源树内部；覆盖升级只替换旧 manifest 登记文件，保留 runs 等未管理数据。
- `scripts/build-release.mjs` 在隔离临时副本中生成 manifest、运行 `verify_delivery`/`selftest`，再用内置 store ZIP 实现打包（无第三方工具），生成 `.zip` 与 `.sha256`；不修改源包（只读源包可构建）。
- 交付物 manifest 列出入口、版本、schema、scope/non-goals、task_checks 与每个文件的 sha256；manifest 本身不自哈希，ZIP 哈希覆盖完整包。

## 失败与限制
- 缺 Node≥20/工具链/权限、验证命令失败、handoff 超限、预算耗尽、独立验证失败都会使运行失败/阻塞；不会自动跳过验收。
- 控制器不调用模型、不控制 provider token 用量、不管理凭据、不自动开新会话；真实 token 用量只有执行者上报才准确。
- 当前主机无法验证某个平台时，运行停留在 platforms gate（blocked），需要在对应环境验证；无平台替代。
- 状态/日志哈希防止误改，不防御拥有写权限并重算哈希的恶意行为；`upgrade` 的 v0 迁移会在旧状态携带 `plan_hashes`/`verification_sha256` 时比对，若手改状态降级 schema 并删除这些锚点，迁移会重新锚定当前快照，这属于文档声明的信任边界之外。生产使用应限制权限并在可信环境执行。
