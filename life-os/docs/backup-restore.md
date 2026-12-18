# 备份、恢复、导出与迁移

本文说明 life-os 的数据存放在哪里、如何备份、如何恢复、如何导出导入，以及升级/迁移与回滚流程。

## 1. 数据目录与文件

数据目录默认位置（可用环境变量或 `--home` 覆盖）：

| 平台 | 默认数据目录 |
|---|---|
| Windows | `%APPDATA%\life-os` |
| Arch Linux（发布包已构建，未在对应宿主运行验证） | `${XDG_DATA_HOME:-~/.local/share}/life-os`；由 `resolveDataDir` 决定，`setup` 时打印 |

优先级：命令行 `--home <dir>` > 环境变量 `DSH_LIFEOS_HOME` 或 `LIFE_OS_HOME`（二者任一） > 平台默认。

目录内的主要内容（由 `core/storage/paths.mjs` 的 `layout()` 定义）：

| 文件/目录 | 说明 |
|---|---|
| `data.json` | 快照。格式含 `schemaVersion`、`revision`、`collections` 和 `checksum`（SHA-256）。
| `data.json.bak` | 上一次成功快照的备份（写入时保留）。
| `journal.ndjson` | 追加日志（WAL）：每行一条已提交事务，含事务前后的 revision。
| `lock` | 单实例锁（进程号、主机、会话、时间）。
| `backups/` | 手动/自动备份与恢复前的自动快照、导出文件（如 JSON 导出落在此处或用户指定位置）。
| `files/` 与 `files-trash/` | 文件工作区中被删除文件的回收站内容及其恢复元数据。
| `extensions/` | 用户扩展目录，每个扩展一个子目录（含 `extension.json`）。 |
| `exports/` | Markdown 导出目录（`exportMarkdown` 的输出位置）。 |

配置与状态/日志在独立的平台目录（例如 Windows `%APPDATA%\life-os` 与 `%LOCALAPPDATA%\life-os`，Linux `~/.config/life-os` 与 `~/.local/state/life-os`），不随数据目录移动；`config.json` 的取值可覆盖或补充数据内的 `settings` 记录。可通过 `LIFE_OS_CONFIG_DIR`、`LIFE_OS_STATE_DIR` 覆盖（如确实需要）。

> 备份数据目录（带 `data.json` 的那个目录）即可覆盖你的全部个人数据：任务、习惯及打卡、计划与目标、笔记、项目与里程碑、闹钟、设置、回收站、扩展。若同时想保留配置与日志，请一并复制配置/状态目录。

## 2. 存储如何保证崩溃安全

- 每次修改在内存中形成事务，事务提交时：先追加一条完整 JSON 行到 `journal.ndjson` 并 `fsync`，再应用到内存；达到阈值（默认见 `core/storage/store.mjs` 的 `compactThreshold` / `maxJournalBytes`）时自动压缩为新的 `data.json` 快照（原子写 + 旧快照转存 `.bak`）并截断日志。
- 启动时读取快照并校验内嵌 checksum；随后重放日志中 revision 衔接的事务。日志尾部未写完的半条记录（崩溃时常见）会被忽略而非报错。
- 若快照损坏（JSON 无法解析或校验和不匹配），自动尝试 `data.json.bak`；若日志某行损坏，截断到最后一条有效事务并在诊断/日志中记录；不可恢复时才抛出带修复提示的错误。备份/恢复/导入/迁移都经过校验与原子写。

## 3. 在应用内备份与恢复

「设置」视图：

| 按键 | 操作 | 行为 |
|---|---|---|
| `b` | 立即备份 | 生成带校验和的完整备份到 `backups/`，通知中显示文件名。 |
| `R` | 从备份恢复 | 列出 `backups/` 中可用备份；确认后先把当前状态自动备份一份（`pre-restore` 类快照），再校验并应用所选备份，成功后重载界面；若应用失败，当前数据不受影响。 |
| `E` | 导出为 JSON 文件… | 导出完整数据到指定路径（默认在数据目录 `exports/` 下），格式与备份负载相同并含校验。 |
| `I` | 从 JSON 文件导入… | 选择文件后可选「合并导入」或「替换导入」：合并保留现有记录、按记录时间取较新者；替换前自动备份当前数据，校验失败或格式不符不会应用。 |
| `M` | 导出为 Markdown 目录… | 把任务/笔记/计划/习惯/项目等按类别导出为 Markdown 文件（默认 `exports/` 下），便于阅读或迁移到其它笔记工具。 |
| `Enter` | 数据位置与版本 | 显示数据目录、配置目录、存储版本与记录数量。 |

具体按键以界面提示行为准；这些操作也可以通过命令面板（`Ctrl-P` 搜索「备份」「恢复」「导出」「导入」）执行。

### 备份文件格式（BACKUP_VERSION 1）

```json
{
  "format": "life-os-backup",
  "version": 1,
  "createdAt": "2026-12-17T08:00:00.000Z",
  "app": "life-os",
  "appVersion": "1.0.0",
  "schemaVersion": 4,
  "counts": { "tasks": 12 },
  "document": { "schemaVersion": 4, "revision": 123, "collections": { "...": [] } }
}
```

- `format` 必须为 `life-os-backup`，`version` 必须为 1；`document` 必须是合法数据文档且通过校验（含 checksum/记录校验，见 `core/storage/backup.mjs` 的 `verifyBackupPayload`）。
- 旧 schema 的备份在恢复/导入时会先走迁移链升级到当前 schema（v1→v2→v3→v4），迁移失败则拒绝应用并保持当前数据不变。
- 备份文件名包含时间戳与标签（`createBackup(store,{label})`），`listBackups(store)` 读取每份备份的格式、时间、schema 与计数；损坏的备份会在列表中标记为不可用而不会让列表失败。

## 4. 命令行与文件级恢复

```bash
# 1) 退出应用（Ctrl-Q），确认没有 life-os 进程在运行
node bin/life-os.mjs doctor
# 2) 手动复制备份副本（应用停止时）
#    Windows: Copy-Item -Recurse "$env:APPDATA\life-os" "D:\backup\life-os-2026-12-17"
#    Linux:   cp -a ~/.local/share/life-os ~/backup/life-os-2026-12-17
# 3) 恢复：把备份目录复制回数据目录位置（或使用 --home 指向恢复后的目录启动）
node bin/life-os.mjs doctor --home D:\backup\life-os-2026-12-17
node bin/life-os.mjs --home D:\backup\life-os-2026-12-17
```

从 `backups/` 的某一份备份恢复（应用内列表不可用时的等价操作）：退出应用后，把 `backups/<文件名>` 复制为 `data.json`，删除同目录的 `journal.ndjson`（避免旧日志被重放到旧快照上），再启动。启动前建议保留原 `data.json` 与 `journal.ndjson` 的副本。程序在加载到无法重放的日志时会给出明确错误并提示此步骤。

`doctor` 的作用：检查 Node 版本、数据目录可否创建/写入、快照与日志是否可读、schema 版本与支持范围、revision、备份目录与扩展目录状态；`doctor --json` 输出机器可读结果（字段 `ok`、`checks[]`）。`doctor --fix-lock` 仅在确认没有其它 life-os 进程运行时清除陈旧的 `lock` 文件。

环境变量：`DSH_LIFEOS_HOME` / `LIFE_OS_HOME` 指定数据目录；`LIFE_OS_CONFIG_DIR` / `LIFE_OS_STATE_DIR` 可覆盖配置/状态目录（用于测试或便携使用）。

## 5. 导入/导出的具体语义

- **合并导入（merge）**：读取导出文件，校验格式与 checksum；逐集合按记录 `id` 比较 `updatedAt`，仅当导入记录更新（或当前不存在）时写入；删除墓碑（`deletedAt`）同样按时间较新者生效。适合从另一台设备/旧备份把缺失内容带回当前库。
- **覆盖导入（replace）**：先校验，再自动备份当前数据，然后用导入文件整体替换所有集合，迁移到当前 schema 后写入并在内存中重载。适合完整还原到某个时间点。
- **JSON 导出**：写出与备份相同结构的负载到指定文件（默认 `exports/`），可在另一台机器通过导入使用；也可作为人工查看的纯 JSON。
- **Markdown 导出**：生成便于阅读/迁移的文件（目录结构含任务、笔记、项目、日记等），仅为输出副本，不回写数据；Markdown 导出可能不包含设置、闹钟、打卡原始记录等全部元数据，需要完整备份请用备份/JSON 导出。

## 6. Schema 迁移

- 当前 schema 版本为 4（`core/storage/schema.mjs` 的 `CURRENT_SCHEMA_VERSION`）。已知版本 1..4；更高版本会被明确拒绝（`UNSUPPORTED_SCHEMA`）而不是破坏数据。
- 迁移链（`core/storage/migrations.mjs`）：v1→v2（统一默认值/补齐缺省字段）、v2→v3（任务估时/子任务等字段补齐）、v3→v4（设置与新增集合的默认结构）。每一步都是纯函数，按序应用，记录日志；缺少从某版本到下一版本的迁移或迁移抛错时会失败并保持原数据不受损。
- 启动时若快照 schema 低于当前版本，会先备份当前数据，再迁移并写回新快照；迁移失败则原文件保留并在错误中说明。升级应用版本（降级同理）不会静默丢数据。

## 7. 回滚策略

1. **应用内失败**：恢复/导入失败不改动当前数据；成功前自动生成的快照可在「从备份恢复」列表中选回。
2. **升级后需要回滚到旧版本**：退出应用 → 用升级前的数据目录副本替换（升级前请始终先做备份；升级首次运行迁移前也会自动备份）→ 安装旧版本程序。旧版本遇到高于其支持的 schema 会拒绝打开并给出说明（见第 6 节），因此要使用升级前的备份目录，而不是仅替换程序。
3. **单条记录误删**：优先在「回收站」恢复；文件视图删除的文件同样在回收站。彻底删除/清空不可撤销，只能从更早的备份恢复。
4. **配置或扩展导致启动异常**：退出后移除/改名 `config.json` 或 `extensions/` 下相应扩展目录再启动；损坏的配置会被回退为默认值并在启动时告警，不会阻塞启动。

## 8. 自动备份与保留

- 存储层在压缩/迁移/恢复前会生成备份到 `backups/`；默认不自动删除旧备份，请定期清理过大的 `backups/` 目录。备份数量与大小不设硬上限，取决于你的修改频率与磁盘空间。
- 建议把重要备份另存到另一块磁盘或你信任的同步盘；life-os 本身不上传任何数据。

## 9. 安全提示

备份文件包含你的全部个人数据（明文 JSON）。请妥善保管，不要上传到公共位置；如果需要共享，请导出 Markdown 或手工删减 JSON。本应用不提供备份加密功能。
