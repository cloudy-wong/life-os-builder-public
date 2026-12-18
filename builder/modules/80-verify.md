> Load when: 当前阶段是 `verify`，需要生成独立验证包、在全新上下文中复核并提交 verifier 报告。
> Reads: 当前任务书、`verifier/packet.json`、`verifier/packet.md`、packet 指向的冻结目标契约（`plan/life-os.contract.md`）、`artifacts/quality-report.json`、`artifacts/verification.json`、证据索引、工作区产物。verifier 不得读生产者对话摘要作为证据。
> Produces: `verifier/packet.json`、`verifier/packet.md`、独立上下文产出的 `verifier/report.json`、`handoffs/verify.json`；verify gate 通过。

# 新上下文独立验证

本阶段的核心不是再跑一遍“看起来对”的测试，而是让**与生产者不同的上下文**检查契约、产物与证据，并留下可追溯报告。生产上下文不能自己写 verifier 报告来通过。

## 生产者步骤
1. 确认 quality gate 已通过、当前阶段是 verify。
2. 运行：
   `node <builder-root>/checks/lifeos.mjs verifier-packet --run <run>`
   这会生成新的 nonce、`verifier/packet.json`、`verifier/packet.md`，并在 state 里记录 packet 哈希。重复生成会使旧报告失效。
3. 启动**全新 DSH 会话或独立 subagent**（不能是当前生产会话续写，不能用 fork/复制生产上下文）。只把 packet.json、本模块和 packet 中列出的路径交给新的 verifier 上下文；不要给它生产者的聊天记录。
   - 若当前环境/用户无法提供独立上下文：不要伪造报告；让运行按失败/阻塞处理（例如 `unblock` 之后仍无法验证则保持 blocked 并说明）。
   - verifier 需要有自己的 `verifier_context_id`（宿主可提供会话 ID；否则使用它自己生成的唯一短 ID）。它必须与 packet 的 producer_context_id 不同。
4. verifier 按下方“verifier 任务”执行，产出 JSON 报告（一般写到 `<run>/verifier/verifier-report.json` 或临时路径），然后生产者运行：
   `node <builder-root>/checks/lifeos.mjs verify --run <run> --report <report.json>`
   - 报告无效或结果 fail 时，verify 会拒绝/记录失败；按 findings 修复代码或证据，重新运行 verifier-packet 并再次请独立上下文验证。不要让生产者代写或修改 verifier 报告。
5. 报告被接受（result=pass）后运行 gate；gate 会再次真实运行 verify 阶段要求的全部 13 个验证命令并校验报告、nonce、上下文与文件哈希。
6. 写 `handoffs/verify.json`（记录 packet/report 路径与结果，不贴完整报告）。运行 gate。

## verifier 任务（在独立上下文中执行）
1. 读 packet（含 nonce、producer_context_id、required_checks、verify_commands、test_commands、evidence_index、quality_report 路径）与目标契约；只以产物、命令输出、代码/测试和证据为准。
2. 独立运行或复核 verify_commands（full_tests、e2e、security_scan 等）；不要只复述生产者 handoff。可另外执行你认为必要的抽查。
3. 逐项覆盖 `required_checks`（通常 contract-coverage、feature-acceptance、platform-evidence、test-evidence、security-privacy、accessibility、performance、docs、release-readiness）：
   - 功能：对照目标契约 17 个功能族，检查是否有真实行为和测试，而不是空壳；
   - 平台：Windows 与 Arch Linux 两平台证据/命令是否真实，无跨平台替代；
   - 测试：单元/集成/PTY-TUI/迁移备份/安全/无障碍/性能/平台冒烟是否都覆盖，命令是否真的运行测试；
   - 质量：覆盖率阈值/例外、无 P0/P1、性能阈值、文档真实；
   - 安全/隐私：路径遍历、注入、日志/密钥、无默认遥测；
   - 如果 quality-report 有 coverage.exception，必须增加一条 `coverage-exception` 检查并明确认可或拒绝。
4. 发现 P0/P1 问题必须 `result: "fail"`，并在 findings 中给 severity/title/detail；不允许用 pass 掩盖。
5. 报告 JSON 字段（schema_version=1）：`nonce`、`verifier_context_id`、`result`（pass/fail）、`verified_at`（ISO）、`checks`（每个 required check：id/result/evidence）、`findings`、`evidence_paths`（pass 至少一条）。缺失必需检查、相同上下文 id、错误 nonce、pass 但存在 P0/P1 都会被控制器拒绝。
6. 不修改工作区源码、验收项或 verifier packet；你只验证与报告。报告失败后由生产上下文修复。

## 控制器的可验证边界
- 控制器能校验 nonce、报告结构和上下文 id 不同，但不能密码学证明“报告确实由另一个模型会话写出”。
- 因此必须遵守本模块流程；如果无法保证独立上下文，正确做法是停止/报告限制，而不是伪造。`verify` 命令的拒绝路径是硬门。

## 完成判定
- 合格 verifier 报告（result=pass）已提交且 verifier_context_id 与生产者不同；
- verify gate 再次运行全部 13 个验证命令通过；
- handoff 合规；
- 没有未解释的平台/功能缺口。

## 失败时
按 `modules/95-repair.md`；verifier fail 时不允许修改/重写旧报告。修复后重新 `verifier-packet` 并找新的独立上下文。

## 完成后
gate 通过后运行 `next --run <run>` 进入 package。
