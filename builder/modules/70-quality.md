> Load when: 当前阶段是 `quality`，需要完成生产级测试矩阵、质量报告、安全/无障碍/性能验证与文档。
> Reads: 当前任务书、`artifacts/verification.json`、`artifacts/platform-evidence.json`、上一阶段 handoff、目标契约 cross_cutting 与 quality_thresholds。
> Produces: 完整测试/文档/发布准备、`artifacts/quality-report.json`、`handoffs/quality.json`；lint/full_tests/e2e/security_scan/docs_check 通过。

# 质量、测试矩阵与文档

## 必须覆盖
- **测试**：核心领域单元；每功能族集成；关键流程 PTY/TUI 端到端；迁移/备份恢复；安全（路径遍历、符号链接、恶意 Markdown/ANSI、密钥不入日志）；无障碍/80x24；性能基准；两平台冒烟（已有）。
- **覆盖率**：核心领域行覆盖率目标 ≥70%（目标契约阈值）。低于阈值必须写 `coverage.exception`（reason/scope/evidence），且独立 verifier 必须明确认可；否则 quality gate 失败。
- **性能**：桌面启动 ≤3s；1 万条任务交互 ≤200ms；搜索 ≤1s；记录参考硬件/环境与测量方法。
- **文档**：各平台安装/运行、用户指南、快捷键、备份/恢复、故障排查、架构、开发者指南、变更记录。文档路径在工作区存在。
- **缺陷**：无未关闭 P0/P1。

## 做法
1. 按 plan 的 quality-test-docs 路径补齐/修正测试、基准、安全扫描与文档。测试命令必须是真实测试，不能是只查文件或恒真命令。
2. 实现/运行 `lint`、`full_tests`、`e2e`、`security_scan`、`docs_check`（定义见冻结的 verification.json）；不要修改 verification.json。
3. 写 `artifacts/quality-report.json`，结构见模板。字段必须真实反映结果：tests 五项（unit/integration/tui/migration_backup/platforms）为 true；work_packages_completed 必须列出 config/work-packages.json 的全部 17 个工作包；coverage.core_line_percent；security.status=passed；accessibility 的 min_terminal/keyboard_only/color_not_only；performance 三项；docs 至少 4 个实际存在的文档路径；open_defects p0/p1=0。需要覆盖率例外时写 coverage.exception。
4. 生成/更新 CHANGELOG、LICENSE 等发布准备材料；发布打包在 package 阶段做。
5. 写 `handoffs/quality.json`，运行 gate。

## 完成判定
- 五个质量命令全部退出 0；
- quality-report 字段齐全且与实际结果一致；
- 安全、无障碍、性能、迁移/备份测试存在并实际通过；
- 文档路径存在且内容可照做；
- 没有用数值/文字谎报未运行的结果。

## 失败时
按 `modules/95-repair.md` 修复，不要降低阈值或删除测试。若独立 verifier 之后发现覆盖不足，按 verify 阶段失败处理。

## 完成后
gate 通过后运行 `next --run <run>` 进入 verify。
