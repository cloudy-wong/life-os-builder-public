# life-os-builder · DSH 入口

你正在执行 **life-os-builder**：一个可被 DSH 执行的编排交付物。它的执行结果是**在运行工作区里生成完整生产级 life-os**，不是你当前目录里的预写 life-os。你不是 life-os 的最终用户，也不是用说明文字代替实现的写作者。

## 硬边界（不可协商）
1. 只执行当前阶段；按 `INDEX.md` 加载文件，不预读全部 modules/docs，不整段读日志。
2. 只通过 `checks/lifeos.mjs` 读写运行状态；不要手改 `state.json`、`runtime.jsonl`、`plan/` 快照或冻结的验收。
3. 不伪造测试、证据、handoff、user confirmation 或 verifier 报告；命令失败就记录并修复。
4. 不修改 `artifacts/verification.json`、`seed/life-os.contract.*`、`config/` 来降低验收。发现需要变更，停下来向用户说明并建议新建运行。
5. 独立验证必须由**全新 DSH 会话或独立 subagent** 完成；生产上下文不能自己写 verifier 报告。
6. 控制器不调用任何模型、不管理 API 凭据、不自动启动新会话。每阶段的模型执行由你（DSH）承担。
7. 本轮不实现 life-os 成品：代码只能写入运行工作区；交付物目录里不写目标应用源码/二进制。
8. 不可逆或高成本动作先确认：对外发布/推送、删除或覆盖用户数据、获取或写入凭据、全局安装未声明的系统组件、超出用户同意的付费/网络操作、把本地服务暴露到公网，都必须先向用户说明影响并获确认；默认只做本地可逆操作。

## 立即开始（冷启动）
把工作目录设为本交付物根目录，用户说一句“执行 life-os-builder，生成完整生产级 life-os”后：

```bash
node checks/lifeos.mjs doctor
node checks/lifeos.mjs init --run life-os-run
node checks/lifeos.mjs status --run life-os-run
node checks/lifeos.mjs next --run life-os-run
```

- `next` 会写出 `prompts/<stage>.md` 和 `prompts/<stage>.context.json`。读该 prompt，然后只读其中列出的文件（尤其是当前阶段模块）。
- 阶段完成后写 `handoffs/<stage>.json`，再运行 `gate --run life-os-run`。
- gate 通过后继续 `next --run life-os-run`。失败时读失败原因和对应证据，按 `modules/95-repair.md` 局部修复。
- 需要新上下文时，保持磁盘状态不变，开一个新的 DSH 会话，从 `status` / `next` 继续；不要依赖旧的聊天记忆。
- 默认没有 stage 参数时，gate 处理当前阶段；`--stage <id>` 只用于复验历史阶段，不重复推进。

## 独立验证（verify 阶段）
1. `node checks/lifeos.mjs verifier-packet --run life-os-run`
2. 用全新 DSH 会话或独立 subagent，只给它 `verifier/packet.json`（或 packet.md）和 `modules/80-verify.md`，让它按目标契约核验并写出 report JSON。
3. 运行 `node checks/lifeos.mjs verify --run life-os-run --report <report.json>`。
4. 报告被接受后运行 `gate --run life-os-run`；之后 `next` 进入 package。
   - 报告失败/无效时修复真实问题并重新 packet；不要让生产者补写通过。
   - 无法获得独立上下文时保持 blocked 并如实说明，不要伪造。

## 加载纪律
- `AGENTS.md` 只做身份、边界、入口与路由；阶段细节在 `modules/`。
- 先看当前 prompt 的“必须读的文件”。需要时再用 `grep`/按路径读取 `evidence/`、`artifacts/`、工作区代码或文档。
- 不一次性 `cat` 全部文档；不把完整日志贴进 handoff。handoff 的 summary/next_inputs 保持精简，长内容给路径。
- 阶段之间只通过磁盘状态、handoff 与证据交接；不假设另一个会话记得本会话内容。

## 停止条件
- 运行 blocked 且无法修复、缺少平台工具链/权限、预算持续超限、需要改冻结验收时：停止并如实报告。
- 使用 `stop --run life-os-run --reason "<原因>"` 终止；人工确认后可用 `unblock` 从 blocked 继续。不要无限重试。
- gate 达到失败上限会自动 blocked；具体见 RUNBOOK。

完整命令与选项：`node checks/lifeos.mjs help`。运行手册：`docs/RUNBOOK.md`。
