# START-HERE · 最短路径

> 本包是 life-os 的**编排器**。执行它会在运行目录的 `workspace/` 中生成 life-os，而不是把 life-os 预先放在这里。

## 0. 条件
- Node.js ≥ 20。
- DSH 可执行者（读取本包并在 DSH 会话中工作）。
- 独立验证阶段需要一个**全新 DSH 会话或独立 subagent**。
- 目标工具链/两平台验证环境（Windows、Arch Linux）由后续阶段按技术栈决定；缺少会如实阻塞。

## 1. 检查与初始化
在 `life-os-builder` 根目录：
```bash
node checks/lifeos.mjs doctor
node checks/lifeos.mjs init --run life-os-run
node checks/lifeos.mjs next --run life-os-run
```
或直接对 DSH 说：
> 执行 life-os-builder，生成完整生产级 life-os

## 2. 每个阶段的循环
1. 打开 `next` 生成的 `life-os-run/prompts/<stage>.md` 与其中列出的当前阶段模块。
2. 只读任务书列出的文件；需要更多信息时按路径检索。
3. 在 `life-os-run/workspace/` 写真实代码、测试与文档；不要改目标契约或冻结的 `artifacts/verification.json`。
4. 写 `life-os-run/handoffs/<stage>.json`（固定字段，见模块）。摘要简短，长日志给路径。
5. 运行：
```bash
node checks/lifeos.mjs gate --run life-os-run
```
6. 通过后 `next --run life-os-run`；失败按提示与 `modules/95-repair.md` 修复，再次 gate。

需要换上下文时：保持磁盘状态不变，开新 DSH 会话，重新跑 `status` 和 `next`。

## 3. 独立验证（verify 阶段）
```bash
node checks/lifeos.mjs verifier-packet --run life-os-run
```
- 用全新 DSH 会话/独立 subagent，只给它 `verifier/packet.json`（或 `.md`）与 `modules/80-verify.md`。
- 它会复核目标契约、运行/核对命令、写出 report JSON（nonce、不同上下文 id、逐项 checks）。
- 提交：
```bash
node checks/lifeos.mjs verify --run life-os-run --report <report.json>
node checks/lifeos.mjs gate --run life-os-run
```
- report 失败/无效时，修代码或证据，再重新 packet 并重新验证；不要手改报告。

## 4. 最后
- `package` gate 通过后运行进入 `done`。
- life-os 产物位于 `life-os-run/workspace/`；发布清单在 `life-os-run/artifacts/release-manifest.json`。
- 报告产物位置、验证证据、已知限制与回滚方式。

## 常用诊断
```bash
node checks/lifeos.mjs status --run life-os-run --json
node checks/lifeos.mjs metrics --run life-os-run --json
node checks/lifeos.mjs doctor --run life-os-run
node checks/lifeos.mjs stop --run life-os-run --reason "<原因>"
node checks/lifeos.mjs unblock --run life-os-run --reason "<人工依据>"
```
详细规则见 `docs/RUNBOOK.md`；设计原理见 `docs/ARCHITECTURE.md` 与 `docs/LLM_PRINCIPLES.md`。
