> Load when: 当前阶段是 `core`，需要实现数据存储、领域基础与 TUI 外壳并跑通最小纵切。
> Reads: 当前任务书、`artifacts/decisions.json`、`artifacts/plan.json`、`artifacts/verification.json`、上一阶段 handoff、目标契约中 data-safety/security/accessibility/performance 与 core 工作包要求。
> Produces: 工作区里的真实源码与测试；`handoffs/core.json`；core_tests 与 tui_smoke 通过证据。

# 核心存储、领域模型与 TUI 外壳

目标：让 life-os 从空目录变成一个能启动、能保存数据、能安全退出的最小纵切。不要提前写后续功能族的完整界面。

## 实施
1. 按 `artifacts/plan.json` 的 core-data-storage 与 core-tui-shell 路径创建真实源码、测试与必要配置。工程初始化和构建脚本必须能复现。
2. **数据层**（目标契约 data-safety）：
   - 本地优先存储（按 ADR，例如 SQLite/事务日志/原子 JSON，但必须满足崩溃安全与并发写的基本要求）；
   - schema_version、迁移框架（至少一条真实迁移及其测试）、备份/恢复与导出/导入基础；
   - 输入校验、错误类型、路径安全（不越出配置的数据根），损坏数据给出可恢复错误而不是崩溃。
3. **TUI 外壳**：
   - 启动、帮助/退出、命令总线、基本导航、状态栏、错误/加载态；
   - 最低 80x24 可用；颜色不是唯一提示；键盘可达；
   - 主题/配置文件的基础读写与默认值；命令面板的骨架（后续阶段扩展）；
   - 快捷键与帮助的单一来源，避免 UI 与文档漂移。
4. **最小纵切**：能启动 TUI、创建一条演示数据（例如任务草稿）并重启后仍在；不要用空壳页面冒充完成。
5. 实现并运行 `core_tests` 与 `tui_smoke` 命令（命令必须在 architecture 阶段定义的 verification.json 中，已冻结；实现其引用脚本/测试，不要修改 verification.json）。`tui_smoke` 应有真实 PTY/终端或等价端到端验证，而不是只检查 --help。
6. 如有文档/架构更新，保持与代码一致；但不要修改目标契约或验收项。
7. 写 `handoffs/core.json`。记录实际命令结果与证据路径。`commands_run` 写 ID/结果，不贴完整日志。
8. 运行 gate。

## 完成判定
- `core_tests` 与 `tui_smoke` 真实退出 0；
- 数据重启保持、迁移/备份基础测试存在且通过；
- TUI 在 80x24 可启动并能完成最小纵切；
- 无伪检查、无 TODO/空实现；
- handoff 合法且未超长。

## 失败时
按 `modules/95-repair.md` 修复；不要修改冻结的 verification.json。若环境缺工具，记录为 blocker 并停止，不要伪称通过。

## 完成后
gate 通过后执行 `next --run <run>` 进入 features-a。
