<div align="center">

<img src="https://raw.githubusercontent.com/cloudy-wong/life-os-builder-public/main/assets/builder-hero.svg" alt="life-os-builder：架构、核心与功能、平台与质量、独立验证、打包发布" width="100%">

# life-os-builder

**把一句话需求，变成一套可验收的 life-os 交付流程。**

为 DSH 打造的分阶段编排器：进度写在磁盘上，门禁真正执行检查，最后由独立上下文验收。

<br>

<a href="https://github.com/cloudy-wong/life-os-builder-public/releases/download/v1.0.0/life-os-builder-1.0.0.zip"><img src="https://img.shields.io/badge/%E2%AC%87%20%E4%B8%8B%E8%BD%BD-life--os--builder--1.0.0.zip-6d28d9?style=for-the-badge&logo=github&logoColor=white" alt="下载 life-os-builder 1.0.0"></a>
<a href="#-快速开始"><img src="https://img.shields.io/badge/%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B-3%20%E8%A1%8C%E5%91%BD%E4%BB%A4-0ea5e9?style=for-the-badge&logo=gnubash&logoColor=white" alt="快速开始"></a>

[![Version](https://img.shields.io/badge/version-1.0.0-111827?style=flat-square)](VERSION)
[![Node.js ≥ 20](https://img.shields.io/badge/Node.js-%E2%89%A520-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square)](LICENSE)
[![DSH Skill](https://img.shields.io/badge/DSH-Skill-4F46E5?style=flat-square)](SKILL.md)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-0ea5e9?style=flat-square)

[快速开始](#-快速开始) · [工作原理](#-工作原理) · [命令速查](#-命令速查) · [自检与发布](#-自检与发布) · [文档导航](#-文档导航)

<sub>A DSH-executable staged orchestrator for building a production-grade, local-first life-os TUI — with resumable state, real quality gates, and independent verification.</sub>

</div>

---

> [!IMPORTANT]
> **这是编排器，不是 life-os 成品。** `builder/` 自身不包含目标应用的源码、可执行文件或发布归档；执行后，life-os 会生成在运行目录的 `workspace/` 中。
>
> 公开 monorepo 另在同级的 [`life-os/`](https://github.com/cloudy-wong/life-os-builder-public/tree/main/life-os) 目录保存了一次真实执行生成的成品源码，供直接阅读、运行和测试。它不属于本编排器包，也不是使用编排器的前置依赖。

## ✨ 为什么需要它

让 AI 连续几十轮做完一个完整的软件项目，最难的不是“写出一段代码”，而是让它**不跑偏、不虚报、能续接、能验收**。life-os-builder 把这些要求做成了机制：

| 常见困难 | 这里的做法 |
|---|---|
| 长任务跑到一半，上下文丢了就接不上 | **磁盘状态机**：当前阶段、尝试次数、门禁结果、验证状态和计划哈希都写入运行目录，新会话可以从 `status` / `next` 继续 |
| 模型说“完成了”，实际没跑过 | **真实门禁**：`gate` 会实际执行验证命令并记录退出码、耗时和日志；失败就不推进 |
| 验收标准越做越低 | **冻结验证计划**：`architecture` 阶段通过后，`artifacts/verification.json` 被哈希锁定，之后改动会被拒绝 |
| 写代码的一方给自己打满分 | **独立验证**：`verify` 阶段交给全新 DSH 会话或独立 subagent 核验，提交报告后才能进入打包 |
| 长提示词又贵又容易漂移 | **薄入口 + 按需加载**：常驻规则保持精简，每轮只读当前阶段任务书和对应模块 |
| 说不清时间与预算花在哪 | **如实记录**：每个阶段都要提交限定长度的交接摘要；`metrics` 汇总 Token、命令与阶段开销，未知值明确标为 `unknown` |

## 🖥️ 自测画面

<img src="https://raw.githubusercontent.com/cloudy-wong/life-os-builder-public/main/assets/screenshots/builder-tests.png" alt="life-os-builder 自测命令的真实终端输出" width="100%">

<p align="center"><sub><code>npm test</code> 真实运行的终端画面，展示输出末尾的自测结果</sub></p>

## ⚡ 快速开始

**你需要：** Node.js ≥ 20（控制器、检查、安装和打包只使用标准库，零 npm 依赖）；运行阶段任务需要 DSH；进入 `verify` 阶段需要一个全新的 DSH 会话或独立 subagent。本包自己**不会调用模型、不需要 API key，也不会自动启动新会话**。

```bash
git clone https://github.com/cloudy-wong/life-os-builder-public.git
cd life-os-builder-public/builder

# 也可以先下载 life-os-builder-1.0.0.zip，解压后进入解压目录；以下命令都在编排器目录里运行
node checks/lifeos.mjs doctor
node checks/lifeos.mjs init --run life-os-run
node checks/lifeos.mjs next --run life-os-run
```

`next` 会写出当前阶段的任务书 `prompts/<stage>.md`。接下来，在 DSH 里把编排器目录设为工作目录，输入：

> **执行 life-os-builder，生成完整生产级 life-os**

DSH 会读取 `AGENTS.md` 和任务书开始工作；你也可以按 [START-HERE.md](START-HERE.md) 一步一步手动推进。

### 一个阶段怎样算通过？

1. 📖 阅读 `next` 写出的 `prompts/<stage>.md`，以及任务书列出的当前阶段文件。
2. 🛠️ 在 `<run>/workspace/` 里编写真实的代码、测试和文档。
3. 📝 在 `<run>/handoffs/<stage>.json` 写固定字段的交接：摘要保持精简，长日志只写路径。
4. 🚪 运行 `node checks/lifeos.mjs gate --run life-os-run`，让门禁真正执行检查。
5. ➡️ 通过后再次 `next` 进入下一阶段；失败则参考 `modules/95-repair.md` 修复并重试。

默认每个阶段最多失败 **2 次**，全程最多失败 **12 次**；超过预算后运行进入 `blocked`，需要人工检查并用 `unblock` 恢复。

### 独立验证：写代码的人不给自己签字

```bash
node checks/lifeos.mjs verifier-packet --run life-os-run
# 把 verifier/packet.json（或 packet.md）交给全新的 DSH 会话 / 独立 subagent
node checks/lifeos.mjs verify --run life-os-run --report <report.json>
node checks/lifeos.mjs gate --run life-os-run
```

验证报告失败或无效时，应该修复真实问题、重新生成 packet，而不是修改报告“让它通过”。

## 🔄 工作原理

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
<summary><b>展开：每个阶段负责什么</b></summary>

<br>

| 阶段 | 主要职责 |
|---|---|
| `architecture` | 比较技术栈候选并记录架构决策；定义验证命令，为全部工作包写计划 |
| `core` | 存储、领域基础、TUI 外壳与最小可用纵切 |
| `features-a` | 任务、子任务、习惯、计划与日常待办 |
| `features-b` | 日记与随手笔记、项目、Markdown 渲染 |
| `features-c` | 文件与文件夹、代码阅读、闹钟、全局搜索、命令面板、主题、帮助与扩展 |
| `platforms` | 各平台入口、打包与真实平台验证证据 |
| `quality` | 测试矩阵、安全、无障碍、性能、文档与质量报告 |
| `verify` | 生成验证包，由独立上下文核验并提交报告 |
| `package` | 版本化产物、校验和、发布清单，运行进入 `done` |

</details>

<details>
<summary><b>展开：运行目录里会留下什么</b></summary>

<br>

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

</details>

## 🧭 命令速查

| 我想…… | 命令 |
|---|---|
| 查看帮助或检查环境 | `node checks/lifeos.mjs help` · `doctor [--run <run>] [--json]` |
| 开始一次新运行 | `node checks/lifeos.mjs init --run life-os-run` |
| 查看状态、下一步 | `node checks/lifeos.mjs status --run life-os-run` · `next --run life-os-run` |
| 执行阶段门禁 | `node checks/lifeos.mjs gate --run life-os-run`（加 `--stage <id>` 只复验历史阶段） |
| 独立验证 | `node checks/lifeos.mjs verifier-packet --run life-os-run` · `verify --run ... --report <file>` |
| 查看指标 | `node checks/lifeos.mjs metrics --run life-os-run [--json]` |
| 暂停 / 恢复 | `node checks/lifeos.mjs stop --run life-os-run --reason "<原因>"` · `unblock --run ... --reason "<依据>"` · `unlock --run ... --force` |
| 升级或重规划 | `node checks/lifeos.mjs upgrade --run life-os-run` · `replan --run ... --file <stages.json> --reason "<原因>"` |

> [!TIP]
> `replan` 只在尚无阶段通过门禁时允许，并且必须记录原因、备份旧计划；`gate --stage <id>` 只复验历史阶段，不会重复推进流程。`upgrade` 会迁移旧 schema 的运行状态并保留备份，遇到未知 schema 会拒绝。

<details>
<summary><b>可选：安装成 DSH Skill</b></summary>

<br>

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

- 只有 `--force` 才会覆盖已有安装；旧包 manifest 登记的文件会被替换，未登记的运行目录和用户数据保留。
- 卸载只删除 manifest 登记的文件；只有显式传入 `--delete-runs` 才会删除 `runs/` 或 `life-os-run/`，属于危险操作，请先看脚本帮助。

</details>

<details>
<summary><b>可选：自己构建发布包</b></summary>

<br>

```bash
node scripts/build-release.mjs [--out <dir>]
# 默认生成 dist/life-os-builder-1.0.0.zip 和对应的 .sha256
```

构建在隔离的临时副本里进行，不会改动源包。分发前请先解压并校验 SHA-256。

</details>

## 🧪 自检与发布

这些命令用于维护**编排器本身**：

| 命令 | 检查内容 |
|---|---|
| `npm run check` | 交付结构、`manifest.json`、链接、行数、目标规范和占位检查 |
| `npm test` | 控制器自测：门禁、锁、预算、验证报告、升级迁移等 **26 项** |
| `npm run accept` | 安装、覆盖升级、卸载、ZIP、干净环境与完整阶段流程夹具 **8 步** |

当前版本在 **Windows、Node.js v24.19.0** 上：`npm run check` 通过，`npm test` **26 / 26** 通过，`npm run accept` **8 / 8** 通过。命令在编排器目录中运行；生成出的 life-os 是否达标，仍由各阶段真实门禁与独立验证决定，不由这三项代替。

## 🚧 边界与已知限制

- **不是无人值守的自动开发者。** 控制器不调用模型，也不自动启动 DSH 会话；推进阶段、提供独立验证上下文需要 DSH 宿主或你按流程完成。
- **缺少环境就会阻塞。** 当前基线契约面向 Windows 10/11 x64 与 Arch Linux x86_64。缺少任一所需的工具链或验证环境时，对应命令会失败并使运行进入 `blocked`，不会拿其他平台的证据顶替。确实要改变目标范围时，应明确新建运行，而不是改冻结契约或验收来“过关”。
- **独立验证依赖流程约束。** 控制器会校验 nonce、上下文 id 和报告结构，但不能从密码学上证明报告是谁写的。请真正使用全新会话或独立 subagent，并限制运行目录权限。
- **门禁不等于数学证明。** 它保证验证命令真实执行、证据被记录、失败不推进；静态黑名单只能拦住明显的恒真或占位写法，代码正确性仍要由独立验证者复核。
- **状态文件有信任边界。** `upgrade` 不会信任与旧锚点冲突的快照；但手动改状态、降级并删除旧锚点不在防护范围内，请限制运行目录权限。

## 📚 文档导航

| 想了解 | 从这里开始 |
|---|---|
| 最短冷启动路径 | [START-HERE.md](START-HERE.md) · [INDEX.md](INDEX.md)（按需加载地图） |
| 架构、数据流与验证 | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| 背后的 LLM 工程原则 | [docs/LLM_PRINCIPLES.md](docs/LLM_PRINCIPLES.md) |
| 运行循环、失败恢复、发布与升级 | [docs/RUNBOOK.md](docs/RUNBOOK.md) |
| 风险、隐私与停机条件 | [docs/RISK_REGISTER.md](docs/RISK_REGISTER.md) |
| 设计来源与裁剪边界 | [docs/PROMPT_FOUNDRY_INHERITANCE.md](docs/PROMPT_FOUNDRY_INHERITANCE.md) |
| 目标契约（权威定义） | [seed/life-os.contract.md](seed/life-os.contract.md) · [seed/life-os.contract.json](seed/life-os.contract.json) |
| 文件清单与哈希 | [manifest.json](manifest.json) |

<details>
<summary><b>展开：编排器目录结构</b></summary>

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

</details>

## 🤝 参与贡献

欢迎提交 Issue 和 PR。请保持改动聚焦，并在提交前运行 `npm run check`、`npm test`；涉及安装、升级或打包时也请运行 `npm run accept`。

- 报告 Bug 时请附上最小复现、实际行为和期望行为。
- 不要通过修改 `seed/life-os.contract.*`、`config/` 或冻结的 `artifacts/verification.json` 绕过失败的门禁。
- 修改 `README.md` 等受 `manifest.json` 管理的文件后，请同步更新文件清单和哈希。

## 📄 许可证

[MIT](LICENSE) © 2026 life-os-builder contributors

生成出的 life-os 的许可证由使用者与执行过程决定；本编排器不替它做法律选择。
