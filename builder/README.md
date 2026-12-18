<div align="center">

# life-os-builder

**把一句话需求，变成一套可验收的 life-os 交付流程。**

为 DSH 打造的分阶段编排器：可恢复的磁盘状态、真实的阶段门禁、Token 预算与独立验证。

[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%E2%89%A520-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![DSH Skill](https://img.shields.io/badge/DSH-Skill-4F46E5?style=flat-square)](SKILL.md)
[![Version](https://img.shields.io/badge/version-1.0.0-111827?style=flat-square)](VERSION)

[快速开始](#快速开始) · [工作原理](#工作原理) · [命令速查](#命令速查) · [文档导航](#文档导航)

<sub>A DSH-executable staged orchestrator for building a production-grade, local-first life-os TUI — with resumable state, real quality gates, and independent verification.</sub>

</div>

---

> [!IMPORTANT]
> **本目录是编排器，不是 life-os 成品。** `builder/` 自身不包含目标应用的源码、可执行文件或发布归档；执行后，life-os 会生成在运行目录的 `workspace/` 中。公开 monorepo 另在同级 `../life-os/` 归档了一次真实执行的成品源码，供直接阅读、测试与构建；它不属于本编排器包，也不是运行编排器的前置依赖。

## 为什么是 life-os-builder？

长周期的 AI 构建任务，难的往往不是“写出一段代码”，而是让几十轮工作**不跑偏、不虚报、可续接、可验收**。life-os-builder 把这些要求做成了机制：

| 常见问题 | 本项目的回答 |
|---|---|
| 上下文丢失，阶段无法续接 | **磁盘状态机**：阶段、尝试、门禁、验证与计划哈希都写入运行目录；换个 DSH 会话也能从 `status` / `next` 继续 |
| 模型说“完成了”，实际没有 | **真实门禁**：`gate` 真正执行验证命令并记录退出码、耗时与日志；失败不推进 |
| 验收标准越修越低 | **冻结验证计划**：`architecture` 阶段通过后，`artifacts/verification.json` 的哈希被锁定，后续修改会被拒绝 |
| 生产者自己给自己打分 | **独立验证**：`verify` 阶段交给全新 DSH 会话或独立 subagent 核验并提交报告 |
| 长提示词既贵又容易漂移 | **薄入口 + 按需加载**：常驻规则精简，每轮只加载当前阶段任务书与对应模块 |
| 说不清成本花在哪 | **诚实度量**：handoff 有字符上限，`metrics` 汇总可观察的预算与 Token 指标；未知值标为 `unknown` |

## 快速开始

### 环境要求

- **Node.js ≥ 20**：控制器、检查、安装与打包脚本只使用标准库，**零 npm 依赖**。
- **DSH**：负责按阶段执行任务书。本包不会自行调用模型、不需要 API key，也不会自动启动新会话。
- **目标工具链与平台验证环境**：技术栈由 `architecture` 阶段选定；缺少所需环境时，运行会如实阻塞，而不是伪造通过。
- **独立验证上下文**：`verify` 阶段需要一个全新 DSH 会话或独立 subagent。

### 上手

```bash
git clone https://github.com/cloudy-wong/life-os-builder-public.git
cd life-os-builder-public/builder
# 或解压 life-os-builder-1.0.0.zip 后进入解压目录；以下命令均以本编排器目录为工作目录

node checks/lifeos.mjs doctor
node checks/lifeos.mjs init --run life-os-run
node checks/lifeos.mjs next --run life-os-run
```

接下来，把工作目录设为本编排器目录（公开 monorepo 中为 `builder/`），在 DSH 中直接说：

> **执行 life-os-builder，生成完整生产级 life-os**

DSH 会读取 `AGENTS.md` 与 `next` 生成的当前阶段任务书。你也可以按 [START-HERE.md](START-HERE.md) 逐步手动推进。

### 一个阶段如何“过门”

1. 读取 `next` 写出的 `prompts/<stage>.md`，以及其中列出的当前阶段模块。
2. 在 `<run>/workspace/` 中编写真实的代码、测试与文档。
3. 在 `<run>/handoffs/<stage>.json` 写入固定字段交接：摘要保持精简，长日志只给路径。
4. 运行门禁：`node checks/lifeos.mjs gate --run life-os-run`。
5. 通过后再次 `next` 进入下一阶段；失败则按 `modules/95-repair.md` 修复并重试。

默认情况下，每个阶段最多失败 2 次、全程最多失败 12 次；超出预算后运行自动进入 `blocked`，需要人工检查并使用 `unblock` 恢复。

### 独立验证：生产者不给自己签字

```bash
node checks/lifeos.mjs verifier-packet --run life-os-run
# 把 verifier/packet.json（或 packet.md）交给全新 DSH 会话 / 独立 subagent
node checks/lifeos.mjs verify --run life-os-run --report <report.json>
node checks/lifeos.mjs gate --run life-os-run
```

报告失败或无效时，应修复真实问题并重新生成 packet，而不是修改报告来“让它通过”。

## 工作原理

```mermaid
flowchart TD
    A["doctor / init"] --> B["next：当前阶段任务书"]
    B --> C["在 workspace 实现<br/>写测试与证据"]
    C --> D["写 handoff"]
    D --> E{"gate：真实执行验证命令"}
    E -- "未通过：修复后重试" --> C
    E -- "通过，还有阶段" --> B
    E -- "verify 阶段：生成 packet" --> F["全新 DSH 会话 / 独立 subagent 核验"]
    F --> G{"verify 报告被接受？"}
    G -- "否：修复后重新 packet" --> C
    G -- "是" --> H["package → done"]
```

**九个阶段：**

`architecture` → `core` → `features-a` → `features-b` → `features-c` → `platforms` → `quality` → `verify` → `package`

<details>
<summary><b>各阶段的职责</b></summary>

| 阶段 | 主要职责 |
|---|---|
| `architecture` | 比较技术栈候选并写 ADR；定义 13 个验证命令；为全部 17 个工作包写计划 |
| `core` | 存储、领域基础、TUI 外壳与最小纵切 |
| `features-a` | 任务、习惯、计划规划、日常待办 |
| `features-b` | 日记/随手笔记、项目、Markdown 渲染 |
| `features-c` | 文件与文件夹、代码阅读、项目代码阅读、闹钟、全局搜索、命令面板、主题、帮助与扩展 |
| `platforms` | 各平台入口、打包与平台验证证据 |
| `quality` | 测试矩阵、安全、无障碍、性能、文档与质量报告 |
| `verify` | 生成 verifier packet，由独立上下文核验并提交报告 |
| `package` | 版本化产物、校验和、发布清单，运行进入 `done` |

</details>

### 运行产物

默认运行目录为 `life-os-run/`（也可用 `--run <run>` 指定）：

| 路径（相对 `<run>/`） | 内容 |
|---|---|
| `state.json` / `state.md` | 当前阶段、尝试、阻塞、验证状态与哈希链 |
| `runtime.jsonl` | 追加式哈希链事件日志 |
| `plan/` | 初始化时的阶段、预算、工作包与目标契约快照 |
| `prompts/` | 当前阶段任务书与上下文清单 |
| `handoffs/` | 各阶段固定字段交接 |
| `artifacts/` | 架构、验证计划、质量报告、平台证据、发布清单 |
| `evidence/<stage>/<gate>/` | 每条验证命令的证据 JSON 与脱敏日志 |
| `verifier/` | packet、report 与历史归档 |
| `workspace/` | **life-os 的真实代码与产物** |

## 命令速查

```bash
# 帮助与诊断
node checks/lifeos.mjs help
node checks/lifeos.mjs doctor [--run <run>] [--json]

# 启动与推进
node checks/lifeos.mjs init --run life-os-run
node checks/lifeos.mjs status --run life-os-run [--json]
node checks/lifeos.mjs next --run life-os-run [--json]
node checks/lifeos.mjs gate --run life-os-run [--stage <id>] [--json]

# 独立验证
node checks/lifeos.mjs verifier-packet --run life-os-run
node checks/lifeos.mjs verify --run life-os-run --report <report.json>

# 度量与恢复
node checks/lifeos.mjs metrics --run life-os-run [--json]
node checks/lifeos.mjs stop --run life-os-run --reason "<原因>"
node checks/lifeos.mjs unblock --run life-os-run --reason "<人工依据>"
node checks/lifeos.mjs unlock --run life-os-run --force
node checks/lifeos.mjs upgrade --run life-os-run
node checks/lifeos.mjs replan --run life-os-run --file <stages.json> --reason "<原因>"
```

- `gate --stage <id>` 只复验历史阶段，不会重复推进流程。
- `replan` 只在尚无阶段通过 gate 时允许，且必须记录原因并备份旧计划。
- `upgrade` 迁移旧 schema 的运行状态（当前 schema=1）并保留备份；遇到更新或未知 schema 会拒绝。

## 安装为 DSH Skill（可选）

```bash
# 项目级：<project>/.dsh/skills/life-os-builder
node scripts/install.mjs install --scope project --project-root <project-root>

# 用户级：${DSH_HOME:-~/.dsh}/skills/life-os-builder
node scripts/install.mjs install --scope user

# 覆盖升级（保留已有运行数据；拒绝装到源树内部）
node scripts/install.mjs install --scope project --force

# 卸载（默认保留运行数据）
node scripts/install.mjs uninstall --scope project
```

- 只有 `--force` 才允许覆盖已有安装；旧包 manifest 登记的文件会被替换，未登记的用户数据与运行目录保留。
- 卸载只删除 manifest 登记的文件；只有显式传入 `--delete-runs` 才会删除顶层 `runs/` 或 `life-os-run/`（危险操作，见脚本帮助）。
- 升级或回滚不会改动独立运行目录；保留上一版本目录/ZIP 即可回滚。

### 构建发布包

```bash
node scripts/build-release.mjs [--out <dir>]
# 默认生成 dist/life-os-builder-1.0.0.zip 与 .sha256
```

构建在隔离临时副本中进行，不会修改源包；安装前请先解压并校验 SHA-256。

## 自测与质量检查

```bash
npm run check      # 结构、manifest、链接、行数、目标规范与占位检查
npm test           # 控制器自测：门、锁、预算、verifier、upgrade
npm run accept     # 安装、ZIP、干净环境与全流程夹具
```

这些命令用于维护**编排器本身**；生成出的 life-os 是否达标，由各阶段真实门禁与独立验证决定。

## 目标 life-os（由执行生成；成品源码另见公开仓库的 `../life-os/`）

以下内容全部由执行过程在 `<run>/workspace/` 中生成，本编排器包不预置实现。公开 monorepo 的 `../life-os/` 是 2026-12-18 一次真实执行所生成并归档的成品源码（Windows 与 Arch Linux 两端纯终端 TUI），带有自己的 README、测试与发布包；它不参与编排器运行，也不是使用编排器的前置依赖。在干净目录执行本编排器时，仍会按冻结目标契约在 `<run>/workspace/` 重新生成：

- **目标平台**：Windows 10/11 x64 与 Arch Linux x86_64（仅这两个平台）。
- **核心功能**：任务、习惯、计划规划、日常待办、日记/随手笔记、项目、文件与文件夹管理、Markdown 渲染、代码阅读、项目代码阅读、闹钟管理。
- **交互与扩展**：命令面板、全局搜索、主题/配置、帮助与引导、快捷键说明、可扩展的命令注册与数据迁移机制。
- **生产级横切**：本地优先持久化、崩溃安全、迁移、备份/导出/导入、安全与隐私、无障碍、性能阈值、完整测试矩阵、文档、版本化产物与校验和。
- **明确的非目标**：Android/Termux 与 Web 浏览器入口、原生 Android APK、云账号与实时同步、多人协作、关闭应用后的后台守护闹钟、默认遥测或远程上报、公网托管。

目标与验收的权威定义见 [seed/life-os.contract.md](seed/life-os.contract.md) 及机器可读的 [seed/life-os.contract.json](seed/life-os.contract.json)。

## 边界与已知限制

- **不是无人值守的自动开发者**：控制器不调用模型，也不自动启动 DSH 会话；推进阶段、提供独立验证上下文需要 DSH 宿主或你按流程完成。
- **缺少环境就会阻塞**：当前基线契约包含两个目标平台（Windows 10/11 x64 与 Arch Linux x86_64）。缺少任一所需的工具链或验证环境时，对应命令会失败并使运行阻塞，不会用其他平台的证据替代。需要改变目标范围时，应明确新建运行，而不是修改冻结契约或验收来“过关”。
- **独立验证依赖流程约束**：控制器能校验 nonce、上下文 id 与报告结构，但无法从密码学上证明报告作者；请真正使用全新会话/独立 subagent，并限制运行目录权限。
- **门禁不是正确性的数学证明**：它保证命令真实执行、证据被记录、失败不推进；但 LLM 生成的代码仍可能有缺陷。验证命令的静态黑名单只能拦截明显的恒真/占位写法，独立 verifier 必须复核命令内容与测试覆盖。
- **状态文件的信任边界**：`upgrade` 不会信任与旧锚点冲突的快照；但手改状态、降级并删除旧锚点属于信任边界之外，请限制运行目录权限。

## 本编排器包结构（公开 monorepo 中位于 `builder/`）

```text
.
├─ AGENTS.md            # DSH 入口：身份、硬边界、路由
├─ INDEX.md             # 按需加载地图：阶段 → 模块
├─ SKILL.md             # DSH skill 入口
├─ START-HERE.md        # 最短冷启动路径
├─ checks/              # 控制器、门禁、自测、交付校验与安装验收
├─ modules/             # 9 个阶段模块 + 修复模块
├─ config/              # 阶段、预算与工作包定义
├─ seed/                # life-os 目标契约（Markdown + JSON）
├─ templates/           # handoff、验证计划、报告模板
├─ scripts/             # install.mjs、build-release.mjs
├─ docs/                # 架构、LLM 原则、手册、风险与设计继承
├─ manifest.json        # 基线文件清单与 SHA-256
├─ package.json         # 元数据与自检脚本
├─ VERSION
└─ LICENSE
```

## 文档导航

| 文档 | 内容 |
|---|---|
| [START-HERE.md](START-HERE.md) | 最短冷启动路径 |
| [INDEX.md](INDEX.md) | 按需加载地图 |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | 组件、状态机、数据流、门禁与验证 |
| [LLM_PRINCIPLES.md](docs/LLM_PRINCIPLES.md) | 8 项 LLM 工程原则与机制的映射 |
| [RUNBOOK.md](docs/RUNBOOK.md) | 执行循环、失败与恢复、发布与升级 |
| [RISK_REGISTER.md](docs/RISK_REGISTER.md) | 风险、隐私与停机条件 |
| [PROMPT_FOUNDRY_INHERITANCE.md](docs/PROMPT_FOUNDRY_INHERITANCE.md) | 与 Prompt Foundry 的继承、裁剪与边界 |
| [manifest.json](manifest.json) | 基线文件清单与 SHA-256 |

## 参与贡献

欢迎提交 Issue 和 PR。请保持改动聚焦，并在提交前运行 `npm run check` 与 `npm test`：

- Bug 修复请附上最小复现、实际行为与期望行为。
- 不要通过修改 `seed/life-os.contract.*`、`config/` 或冻结的 `artifacts/verification.json` 来绕过失败的验收。
- 修改 `README.md` 等受 manifest 管理的文件后，请同步更新 `manifest.json` 中的哈希与清单。

## 许可

[MIT](LICENSE) © 2026 life-os-builder contributors

生成出的 life-os 的许可由使用者与执行过程决定；本编排器不替它做法律选择。
