> Load when: 当前阶段是 `features-b`，需要实现日记/随手笔记、项目管理与 Markdown 渲染。
> Reads: 当前任务书、`artifacts/plan.json`、`artifacts/verification.json`、上一阶段 handoff、目标契约中 journal-notes/projects/markdown 与 security/accessibility/performance。
> Produces: 工作区真实功能代码、测试、`handoffs/features-b.json`；feature_b_tests 通过。

# 功能族 B：日记笔记、项目与 Markdown

## 实现范围
- **日记与随手笔记**：创建/编辑/删除、Markdown 正文、时间戳、标签、搜索、自动保存与恢复、按日期/标签浏览。
- **项目管理**：元数据与状态；关联任务/笔记/文件入口；里程碑与进度；搜索/筛选；删除项目不静默毁坏关联数据。
- **Markdown 渲染**：标题、列表、强调、引用、代码块/高亮、表格、链接；终端宽度适配与滚动；**安全第一**：不可执行代码、不渲染原始 HTML、不让 ANSI/控制序列逃逸破坏终端；异常/恶意输入有降级。

## 做法
1. 按 plan 的 feature-journal-notes、feature-projects、feature-markdown-render 路径实现。
2. 笔记/项目使用 core 存储与迁移；新增关系写清外键/清理/撤销策略。
3. Markdown 渲染器要做真实语法测试与异常输入测试（恶意 ANSI、超长行、未闭合代码块、恶意链接/HTML）。不要在 TUI 中直接输出不经清理的原始控制字符。
4. 每个功能族至少有单元、集成与 TUI 证据；项目进度与关联任务要一致。
5. 实现并运行 `feature_b_tests`；不要改冻结的 verification.json。
6. 写 `handoffs/features-b.json`，运行 gate。

## 完成判定
- `feature_b_tests` 退出 0；
- 笔记自动保存/重启保持，项目关联/进度测试通过；
- Markdown 安全用例通过，不产生终端注入；
- 无占位页面或未实现按钮；无开放 P0/P1。

## 失败时
按 `modules/95-repair.md` 修复，读证据不读整份历史。不要降低安全检查或删渲染语法来过关。

## 完成后
gate 通过后运行 `next --run <run>` 进入 features-c。
