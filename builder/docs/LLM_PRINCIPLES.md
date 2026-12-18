# LLM 原理与机制映射

> 目标不是声称“用 LLM 就能保证正确”，而是把已知约束变成可观察的流程、脚本和边界。每条都给出机制位置、失效边界与验证方式。

## 1. 上下文窗口有限（Limited context window）
- **含义/影响**：模型一次能看到的输入有限，长文档会挤掉关键约束；超限会截断/丢失上下文。任务越长越需要在窗口外保存信息。
- **机制**：薄入口 `AGENTS.md`/`SKILL.md`/`INDEX.md`；阶段按需加载（`INDEX.md` 与 `modules/`）；`next` 只生成当前阶段任务书与允许读取清单（`checks/lib/context.mjs`）；handoff 限长（`config/budgets.json` 的 `maxHandoffChars`）；长日志/源码只给路径。`metrics` 记录 prompt 字符数。
- **失效边界**：字符预算不等于 provider 的 token 计数，且执行者可能不遵守“只读列出的文件”。控制器只能约束提示包与门，不能强制模型注意力。
- **验证**：`node checks/selftest.mjs` 检查 prompt 不包含其他阶段模块正文、超大日志不进 prompt；`metrics --json` 查看字符与估算。

## 2. 注意力与指令层级衰减（Attention / instruction priority）
- **含义/影响**：长上下文中前部/末尾的关键约束容易权重下降；互相冲突的指令会被混合执行。越具体的阶段约束越容易在杂乱文档中丢失。
- **机制**：`AGENTS.md` 只放身份、硬边界与入口；阶段细节在模块；每个阶段 prompt 把“加载纪律/本阶段目标/门禁/handoff”放在固定位置并附上路径；不要求预读全部文件。危险边界（不伪造、不降验收、独立验证）在入口与模块内重复但简洁。
- **失效边界**：模型仍可能忽略或误读；需要 gate 与 verifier 检查语义。文档不能替代硬门。
- **验证**：入口/模块行数上限由 `checks/verify_delivery.mjs` 检查；gate 会检查实际产物/命令，而不只看模型是否说“已遵守”。

## 3. 外部记忆与状态（External memory / state）
- **含义/影响**：对话会压缩、遗忘或跨会话丢失；长任务的唯一可靠记忆是磁盘上的结构化状态。
- **机制**：`state.json` 记录阶段/尝试/哈希/verifier；`runtime.jsonl` 哈希链事件；`handoffs/` 固定字段；`plan/` 快照；`evidence/` 原始命令证据；`checks/lib/state.mjs` 原子写、锁、哈希校验。换 DSH 会话后从 `status`/`next` 恢复。
- **失效边界**：状态可被有写权限者手工篡改（哈希只防误改）；状态记录的是流程事实，不自动证明语义质量。不要手改；按命令操作。
- **验证**：`selftest` 覆盖 state 篡改、重复 init、锁、断点恢复、upgrade；`doctor` 检查计划哈希与 runtime 链。

## 4. 错误累积与漂移（Error accumulation / drift）
- **含义/影响**：多轮生成中早期小错会被后续步骤当作事实放大；模型可能为了“让检查通过”删除要求或改写验收。
- **机制**：每阶段真实 gate；`verification.json` 在 architecture 后冻结哈希；`plan/` 快照哈希；禁止删除验收；失败进入 gate 失败并限制重试；`replan` 仅能在无 gate 通过时使用；独立 verifier 复核最终证据。没有“宽松模式”。
- **失效边界**：新运行重新规划仍可能把错误写进计划；语义缺陷不一定被自动测试捕获。需要独立 verifier 与用户确认。
- **验证**：`selftest` 检查 gate 失败不推进、修改 verification 被拒、手改 state 被拒；`acceptance` 做完整阶段演练与安装验证。

## 5. 自证偏差（Self-verification bias）
- **含义/影响**：模型评判自己刚生成的产物会偏向确认“看起来对”；同一个上下文会复用相同的盲点与假设。
- **机制**：verify 阶段由 `verifier-packet` 生成随机 nonce 与 producer_context_id；必须由全新 DSH 会话/独立 subagent 按 packet 核验（`modules/80-verify.md`）；控制器校验 nonce、context id 不同、必需 checks、P0/P1 不得 pass；verify gate 再真实跑目标命令。生产者在 verify 阶段不能补写通过。
- **失效边界**：控制器无法密码学证明报告真的由不同会话写出；执行者必须遵守流程。恶意伪造不在技术防护范围。
- **验证**：`selftest` 覆盖缺/错 nonce、相同 context、空/失败/pass 报告；`verify --report` 拒绝无效报告。

## 6. 生成非确定性（Stochastic generation）
- **含义/影响**：同一意图可能生成不同实现；不可复现的检查与口头结论会让问题随机出现或消失。
- **机制**：确定性控制脚本（状态/门/哈希/计数）；验证命令由真实程序执行并留下退出码/耗时/日志；命令计划冻结；不同尝试使用不同证据目录；把“事实”留给测试/证据而不是生成文本。
- **失效边界**：模型生成代码的质量仍取决于测试覆盖；未覆盖行为可能随机失败。固定温度/种子不是本包可控项。
- **验证**：`selftest` 使用有效/无效夹具，要求检查在两类输入上分别正确；每次 gate 实跑命令并输出证据路径。

## 7. Token 与成本约束（Token/cost）
- **含义/影响**：token 与时间有成本；过长输入既贵又降低有效利用率；实际用量依赖 provider 统计。
- **机制**：`config/budgets.json` 限制 prompt/handoff/命令输出摘要/尝试；`next` 实测字符并拒绝超预算；handoff 是唯一压缩载体；`metrics` 区分估算与 reported actual，无报告时标 unknown；`stop`/`blocked` 防止无限重试；不自动循环重试。
- **失效边界**：控制器不调用模型，无法读取 provider usage；实际 token 若未写入 handoff.usage 就未知。字符/4 只是估算，不应被当作账单。
- **验证**：`selftest` 检查大日志不进 prompt、超限 handoff 被拒；`metrics` 输出 `usage_unknown_stages`。

## 8. 工具与环境边界（Tools / environment）
- **含义/影响**：LLM 不能凭空获得工具链与权限；Windows 与 Arch Linux 两平台的工具链、权限与终端环境差异会导致“本地看起来可以”的错误推断。
- **机制**：`doctor` 检查 Node≥20、包完整性、运行状态、计划哈希、锁与工具可发现性（不自动安装）；平台命令必须真实执行；不可验证平台使运行阻塞（`modules/60-platforms.md`、`modules/70-quality.md`）；失败码 ENV/TEST/GATE 区分；`unblock` 需人工原因。
- **失效边界**：doctor 只发现显式检查项；环境差异/权限问题可能在深层命令才暴露。跨平台产物最终需在相应环境验证。
- **验证**：`selftest` 覆盖环境/命令失败、阻塞、unblock；`acceptance` 在临时目录验证安装与全流程；`doctor --run` 检查运行健康。

## 共同兜底
- 原理只解释为何这样设计，不保证模型输出正确。
- 确定性脚本负责结构、哈希、预算、命令执行与门；独立 verifier 负责语义复核；用户负责最终接受/拒绝与不可逆动作确认。
- 交付前运行 `node checks/verify_delivery.mjs`、`node checks/selftest.mjs`、`node checks/acceptance.mjs` 并查看实际输出；不要以文档中的声明代替运行结果。
