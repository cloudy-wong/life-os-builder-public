# RUNBOOK · 执行、恢复与发布

## 0. 先决检查
```bash
node --version        # 需要 ≥ 20
node checks/lifeos.mjs doctor
```
doctor 检查 Node、包 manifest/入口/哈希、工具可发现性（node/git/npm，不自动安装）；带 `--run` 时还检查运行状态、计划哈希、runtime 链、锁与工作区。

## 1. 初始化
```bash
node checks/lifeos.mjs init --run life-os-run
```
- 默认运行目录 `./life-os-run`；`--run` 可指定其他目录。`--workspace` 可指定外部工作区（默认 `<run>/workspace`）。
- init 校验交付包配置、创建 `plan/` 快照与哈希、创建空目录；已有有效运行不会被覆盖（幂等，直接返回）。
- `--context-id` 可显式记录生产者上下文；未提供时读 `DSH_SESSION_ID`，否则生成随机短 ID。
- 失败：目录非空但没有 state.json → 换目录；配置无效 → 先 doctor/修复交付包。

## 2. 阶段循环（主流程）
```bash
node checks/lifeos.mjs next --run life-os-run
# 读 prompts/<stage>.md 与当前模块；只读列出的文件
# 在 life-os-run/workspace 写代码/测试/产物
# 写 life-os-run/handoffs/<stage>.json（固定字段）
node checks/lifeos.mjs gate --run life-os-run
```
- `next` 生成当前阶段任务书与 context JSON；打印 prompt 路径、字符数、估算 token、允许读取文件数。
- gate 成功后 current_stage 前进一步；失败则本阶段尝试 +1，记录 failure 与证据，不推进。
- 每阶段最多失败 `maxStageAttempts`（默认 2），总计最多 `maxTotalStageAttempts`（默认 12）；到达即 blocked。
- 阶段顺序：architecture → core → features-a → features-b → features-c → platforms → quality → verify → package → done。

### 2.1 每个阶段要交给 gate 的东西
- `handoffs/<stage>.json` 固定字段：stage、summary、delivered、changed_files、commands_run、decisions、open_issues、next_inputs、executor_context_id；可选 usage。总大小 ≤8000 字符。长日志/源码写路径。
- 对应阶段必需的 artifacts（见 `config/stages.json`）：
  - architecture：architecture.md、decisions.json、verification.json、plan.json；
  - platforms：platform-evidence.json；
  - quality：quality-report.json；
  - verify：verifier/packet.json、verifier/report.json；
  - package：release-manifest.json。
- architecture 之后 `artifacts/verification.json` 被冻结（state 记录哈希）。**不要改它**；要修的是它指向的测试/实现，不是验收定义。
- gate 会再次真实运行阶段命令并写 `evidence/<stage>/<gate-batch>/`。

## 3. 失败处理
读 gate 输出中的 code 与证据路径，按 `modules/95-repair.md` 修复。常见错误：
- `NO_RUN`：没有 state.json，先 init。
- `BAD_ARGS`：检查选项拼写；`--run`/`--stage`/`--report` 等需要值。
- `STATE_TAMPERED`：state.json 被手改或损坏；不要继续修改它，从备份恢复（升级/新建运行）。
- `RUN_LOCKED`：另一个命令在运行或遗留锁；确认无进程后 `unlock --force`。
- `PLAN_TAMPERED` / `PLAN_FROZEN`：计划或快照被改/已不允许 replan；新建运行或用正确流程。
- `BAD_JSON` / `READ_FAILED`：产物缺失或 JSON 非法；修文件再 gate。
- `VERIFY_REJECTED` / `VERIFY`：verifier 报告无效/失败；修真实问题，重新 packet 并由新上下文出报告。
- `BUDGET_EXCEEDED` / `BUDGET`：handoff 或 prompt 超长；压缩摘要，长内容留路径。
- `TEST`：验证命令非零/超时；看对应 `.log`，最小复现，修实现。不要改 verification.json。
- `ENV`（doctor/命令失败）：缺 Node/工具链/权限；按提示准备环境，不要自动安装未授权依赖。

gate 失败不会推进；等待修改后再次运行同一 gate 即可。不要用 `--stage` 跳过当前阶段。

## 4. 阻塞、解除与终止
```bash
node checks/lifeos.mjs unblock --run life-os-run --reason "人工确认：已修复 X"
node checks/lifeos.mjs stop --run life-os-run --reason "用户要求停止"
node checks/lifeos.mjs unlock --run life-os-run --force
```
- 只有 blocked 可 unblock；会重置当前阶段尝试与总失败计数，但保留历史证据/记录。unblock 是人工决定，不能自动。
- stop 为终止状态；继续请新建运行。
- 遗留 `.lock` 只有在确认没有并发命令后才能 `unlock --force`。
- blocked 之后不能 next/gate；先处理原因。unblock 不会改变 stage/验收。

## 5. 独立验证（verify）
```bash
node checks/lifeos.mjs verifier-packet --run life-os-run
```
- 生成 `<run>/verifier/packet.json` 与 `.md`，包含随机 nonce、producer_context_id、目标契约哈希、验证命令、证据索引、必需检查。
- 启动**全新 DSH 会话或独立 subagent**；只提供 packet 与 `modules/80-verify.md`。不要给生产对话，不要让生产者写报告。
- Verifier 运行/复核 verify_commands，产出 report JSON（schema_version=1；required checks 全部 pass，P0/P1 必须 fail）。
- 提交：
```bash
node checks/lifeos.mjs verify --run life-os-run --report <report.json>
node checks/lifeos.mjs gate --run life-os-run
```
- `verify` 校验 nonce、上下文不同、字段与必需检查；合格 pass 后才允许 gate。gate 会再次真实运行 `full_tests`、`e2e`、`security_scan`。
- 报告失败（exit code 2）后：修真实问题，重新 verifier-packet（旧报告会归档到 `verifier/archive/`），再找新独立上下文；不能改写旧报告。
- 限制：控制器无法密码学证明 verifier 独立性；流程纪律是硬要求。无法获得独立上下文时保持 blocked 并如实报告。

## 6. 度量
```bash
node checks/lifeos.mjs metrics --run life-os-run --json
```
- 汇总 prompt 次数/字符/估算 tokens、handoff 大小、gate 成败/尝试、命令次数/耗时/失败、verifier 状态、失败码。
- 真实 token 只有 handoff.usage 提供才记录；否则阶段列入 `usage_unknown_stages`。不伪造。

## 7. 计划变更、升级与迁移
- `replan --run <run> --file <stages.json> --reason "<原因>"`：只在尚无 gate 通过时允许；备份旧计划到 `plan/backups/`，更新 `plan/stages.json` 与 state.plan_hashes。有阶段通过后拒绝。不要手改 plan/。
- `upgrade --run <run>`：把 schema 0 状态备份（`state.schema0.bak*.json`）后迁移到当前 schema=1；已是当前 schema 直接通过；更新/未知 schema 拒绝且不动原文件。
- 包升级：重新安装（install --force）保留运行目录；运行数据在运行目录内，不随包升级自动迁移。详见 package 升级说明与 `install.mjs --help`。

## 8. 安装、打包与回滚
```bash
node scripts/install.mjs install --scope project --project-root <dir> [--force]
node scripts/install.mjs install --scope user [--force]
node scripts/install.mjs uninstall --scope project|user [--delete-runs]
node scripts/build-release.mjs [--out <dir>]
node checks/verify_delivery.mjs
node checks/selftest.mjs
node checks/acceptance.mjs
```
- 安装使用 manifest 管理文件；升级只替换旧 manifest 文件，保留未管理数据（如 runs）。拒绝安装到源树内部。
- `build-release` 在隔离临时副本中生成 `life-os-builder-<version>.zip` 与其 `.sha256`，不修改源包（只读源包也可）；ZIP 是 store-only 标准格式（内置实现，无外部 zip 依赖）。脚本先在隔离副本中检查交付物并运行自测。
- 回滚：保留上一版本 ZIP/目录，重新安装旧版本；运行目录中的数据与证据保留。升级前建议备份运行目录与 manifest。
- 无法回滚已提交到外部系统的动作（本包默认不执行外部发布）。

## 9. 干净环境验收（维护者）
```bash
node checks/verify_delivery.mjs
node checks/selftest.mjs
node checks/acceptance.mjs
```
`acceptance` 会在临时目录验证安装/覆盖/卸载、ZIP 解压与全阶段夹具。不要用本机污染后的目录代替。

## 10. 已知限制与停止条件
- 控制器不调用模型/不管理凭据/不自动启动会话；没有无人值守自动跑完。需要用户/DSH 宿主按阶段执行。
- Android/Termux 与 Web 浏览器入口、原生 APK、云同步/账户、后台守护闹钟、公网托管不在当前目标范围内；这些是目标契约的明确非目标，不是缺陷。
- Windows 与 Arch Linux 两平台缺一不可；缺环境会失败/阻塞，不能用别的平台结果替代。
- 手工篡改 state/日志/哈希不防御恶意重算；可信环境与权限控制是前提。
- 达到重试上限、预算耗尽、缺少必需环境或用户 stop 时停止；交付最强部分并说明缺口，不要伪造完成。
