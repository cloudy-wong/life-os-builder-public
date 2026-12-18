> Load when: 当前阶段是 `features-a`，需要实现任务、习惯、计划规划与日常待办。
> Reads: 当前任务书、`artifacts/plan.json`、`artifacts/verification.json`、上一阶段 handoff、目标契约中 tasks/habits/planning/daily-todo 与 data-safety/security/accessibility/performance。
> Produces: 工作区真实功能代码、测试、`handoffs/features-a.json`；feature_a_tests 通过。

# 功能族 A：任务、习惯、计划、日常待办

本阶段必须在既有核心存储与 TUI 外壳上实现真实可用的功能，不是画空页面。全部行为以目标契约为最低要求。

## 实现范围
- **任务管理**：创建/编辑/完成/恢复/删除（有确认或回收策略）；状态、优先级、到期、标签、备注、子任务；筛选、排序、搜索；持久化与输入校验。
- **习惯管理**：习惯与频率定义；打卡、跳过/例外及原因；连续记录、历史与统计；撤销最近打卡；跨日边界正确。
- **计划规划**：短期/长期目标；日/周/月计划；时间块与任务关联；完成状态与结转。
- **日常待办**：今日视图聚合；完成、改期、结转；快速添加、删除确认；日期/时区边界处理。

## 做法
1. 按 `artifacts/plan.json` 的 feature-tasks、feature-habits、feature-planning-daily 路径写源码、迁移、测试与 TUI 视图。
2. 复用 core 的存储与命令总线；需要新增数据表/字段时写 schema 迁移并加迁移测试，不得重置用户数据。
3. 每个功能族至少有：领域/存储单测、集成测试（CRUD、持久化、边界）、TUI 级证据（关键操作与空/错状态）。
4. 空状态、校验错误、数据缺失、撤销/失败提示要可理解；80x24 下主要流程可用；颜色不是唯一状态提示。
5. 实现 `feature_a_tests` 引用的测试脚本；不要修改冻结的 `artifacts/verification.json`。命令必须实际运行功能测试并退出 0。
6. 更新必要的用户文档/快捷键，但不要修改目标契约或降低验收。
7. 写 `handoffs/features-a.json` 并运行 gate。

## 完成判定
- `feature_a_tests` 退出 0；
- 四个功能族均有真实行为与测试，不是占位；
- 迁移、重启持久化、异常路径测试存在；
- handoff 合规，命令与证据路径可追溯；
- 无开放 P0/P1。

## 失败时
读 gate 失败原因与 `evidence/<stage>/...` 对应日志，按 `modules/95-repair.md` 局部修复。不要通过删测试、放宽断言或修改 verification.json 过关。

## 完成后
gate 通过后运行 `next --run <run>` 进入 features-b。
