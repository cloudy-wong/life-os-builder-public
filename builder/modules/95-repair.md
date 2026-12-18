> Load when: 任一 gate 失败、命令非零/超时、handoff 超限、独立验证失败，或运行进入 blocked。
> Reads: 当前任务书、gate 失败输出、当前阶段的证据日志路径、`runtime.jsonl` 中相关事件。
> Produces: 局部修复后的代码/产物/证据、重跑 gate 或受控 unblock 记录。

# 失败分类与局部修复

不要整篇重写，不要删验收项，不要修改冻结的 `artifacts/verification.json`，不要伪造命令输出或 verifier 报告。

## 失败码
- `ENV`：Node 版本/目录权限/目标工具链缺失。按 doctor 与失败日志确认环境；不要自动安装未授权系统依赖。
- `ARTIFACT`：缺少文件、坏 JSON、handoff 字段/格式错误。只修缺失/格式，不降低内容要求。
- `GATE`：验收条件不满足（如 architecture 计划缺工作包/验证命令无效/verification 被改/质量阈值不满足）。按具体错误修计划或产物；若需改已冻结的验证命令，正确路径是向用户说明并新建运行，不要手改冻结文件。
- `TEST`：验证命令非零或超时。读该命令的 evidence JSON 与 `logPath`（不要整份贴入上下文），复现最小用例，局部修复代码后重跑。
- `BUDGET`：prompt/handoff 超限。压缩 summary、把长日志/源码留为路径；不要删除关键决策/未决问题。
- `VERIFY`：独立验证失败/report 无效/上下文相同/nonce 错误。修复真实问题后重新 `verifier-packet`，请全新上下文重新验证；禁止生产者修改报告来“修好”。
- `USER`：用户 stop/拒绝。

## 修复循环
1. 只加载当前失败相关的任务书、handoff、证据路径；不要回头预读全部模块。
2. 用最小复现定位（命令、断言、坏数据、缺失文件）。
3. 做局部修改；补充/更新针对该缺陷的测试。
4. 重跑同一 gate；不要跳过或提前进入下一阶段。
5. 两次失败后运行进入 `blocked`（由控制器决定）。只有人工确认原因后才允许：
   `node <builder-root>/checks/lifeos.mjs unblock --run <run> --reason "<人工依据>"`
   然后继续本地修复与 gate。unblock 会保留历史证据与尝试记录。
6. 若修复需要改阶段计划/冻结的验证命令/目标契约：停止并向用户说明原因，建议新建运行；不要绕过门禁。

## 特别注意
- handoff 大小上限：summary 精简；delivered/decisions/open_issues 只保留关键项；日志写路径。
- 失败证据保存在 `evidence/<stage>/<门批次>/`；不要覆盖旧证据，新的 gate 会有新目录。
- 任何“删除测试/降低阈值/伪造 PASS/修改 verifier 报告/手改 state.json”的做法都违反本系统硬边界。
- 如果同一阻塞连续出现且环境无法修复，按 RUNBOOK 诚实收尾（`stop` 或在最终报告中记录 blocker），不冒充 done。
