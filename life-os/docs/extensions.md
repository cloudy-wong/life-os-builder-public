# life-os 扩展开发指南

life-os 提供轻量的**本地扩展机制**：扩展是一个放在扩展目录里的文件夹，通过公开的 `activate(api)` 入口注册命令、视图和一次性的数据迁移。扩展默认不启用，必须在「设置 → 扩展管理」（快捷键 `x`）里手动启用；示例扩展 `extensions/example-hello` 就是按本文档的 API 编写的。

> 安全提示：扩展是与 life-os **同一进程**执行的受信本地代码，拥有完整的 Node.js 权限，能读写你的文件与数据。只启用你信任的扩展。启用/停用是本地操作，不需要联网。

## 1. 目录与清单

应用启动时会扫描以下位置（按顺序）：

1. 程序自带的 `<life-os 根目录>/extensions/`
2. 用户数据目录下的 `<数据目录>/extensions/`（`life-os doctor` 可查看数据目录）

每个扩展是其中一个子目录，必须包含 `extension.json`：

```json
{
  "id": "example-hello",
  "name": "示例扩展：问候与数据迁移",
  "version": "1.0.0",
  "description": "演示扩展机制：注册命令面板命令，并通过数据迁移扩展点写入一次性的激活标记。",
  "main": "index.mjs"
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 小写字母/数字/`._-` 组成，以字母或数字开头，最长 41 字符；必须全目录唯一，重复的会被忽略并记录警告 |
| `name` | 否 | 显示名称，缺省为 `id` |
| `version` | 否 | 版本字符串，缺省 `0.0.0` |
| `description` | 否 | 说明文字，显示在扩展管理列表里 |
| `main` | 否 | 入口文件（相对扩展目录），缺省 `index.mjs`；解析后必须仍在扩展目录内，否则该扩展被忽略 |

清单无法解析、缺少入口、入口路径越界的扩展不会加载，也不会影响其他扩展；警告收集在 `ExtensionHost.warnings` 中。

## 2. 启用与生命周期

- 启用的扩展 id 列表保存在设置的 `extensions.enabled` 中；**未启用的扩展不会被执行**。
- 启动时 `ExtensionHost.discover()` 发现清单，`loadEnabled()` 逐个激活已启用扩展，`runDataMigrations()` 应用它们注册的数据迁移。
- 在「设置 → 扩展管理」里按 `Enter` 启用或停用。启用会立即注册其命令/视图并应用迁移；停用会执行已注册的清理函数、移除命令、视图及自动生成的跳转命令，并从启用列表里移除。
- 示例扩展默认禁用。它的命令是 `ext.example-hello.greet`（在命令面板搜「打个招呼」），启用后会通过数据迁移在 `meta` 记录里写入 `exampleExtension.activatedAt`；再次执行命令时会读到这个标记。

## 3. 入口模块

入口文件导出 `activate(api)`（可以是 `async` 函数）：

```js
export const name = 'example-hello';

export async function activate(api) {
  api.log('正在激活'); // 写入宿主日志

  api.registerCommand({
    id: 'greet',                 // 自动加前缀 → ext.example-hello.greet
    title: '打个招呼',
    description: '在状态栏显示一条问候',
    run: async (app) => {
      app.notify('👋 你好！', 'ok');
    },
  });

  api.registerDataMigration({
    id: 'mark-activated',
    description: '一次性写入激活时间',
    migrate(doc) {
      const meta = Array.isArray(doc.collections.meta) ? doc.collections.meta[0] : null;
      if (meta) meta.exampleExtension = { activatedAt: new Date().toISOString() };
      return doc;
    },
  });

  api.onDispose(() => api.log('已停用'));
}
```

### `api` 对象

| 成员 | 说明 |
| --- | --- |
| `api.id` | 当前扩展 id（来自清单） |
| `api.app` | 正在运行的 TUI 应用实例（可调用 `app.notify(message, level)`、`app.activateView(id)`、`app.runCommand(id)`、`app.openModal(...)`、`app.closeModal(...)`、`app.refreshAll()` 等；可注册视图/命令的视图接口见 `core/registry.mjs` 与各内置视图） |
| `api.store` | 应用存储实例（`api.store.find(collection, id)`、`api.store.list(collection)`、`api.store.transaction(tx => tx.put(...))`、`api.store.notify` 不存在；数据变更请走 `transaction`） |
| `api.host` | 扩展宿主 `ExtensionHost`（`list()`、`isEnabled(id)`、`errors`、`warnings`、`logs`） |
| `api.log(...args)` | 写一条宿主日志（保留最近 500 条） |
| `api.notify(message, level)` | 向用户发通知，`level` 为 `info`/`ok`/`warn`/`error` |
| `api.registerCommand(def)` | 注册命令，返回取消注册函数（见下） |
| `api.registerView(view)` | 注册一个视图对象（`{id, title, activate, render, handleKey, ...}`）；同时生成全局命令 `view.goto.<id>`，停用时一并移除 |
| `api.registerDataMigration(def)` | 注册数据迁移（见下） |
| `api.onDispose(fn)` | 登记停用/回滚时调用的清理函数 |

### `registerCommand(def)`

```js
api.registerCommand({
  id: 'ping',                   // 最终命令 id：ext.<扩展id>.ping；若以 "ext." 开头则原样使用
  title: 'Ping',                // 命令面板与帮助里显示的名称
  description: '做点什么',       // 可选说明
  group: '扩展',                 // 可选分组，缺省「扩展」
  keys: [],                     // 可选快捷键（与内置命令冲突时注册会失败，扩展激活随之回滚）
  views: '*',                   // 可选：限定在哪些视图可用；缺省为全局 '*'
  hidden: false,                // 可选：不出现在命令面板
  enabled: (app) => true,       // 可选：当前是否可用
  run: async (app, args) => { /* ... */ },
});
```

- 命令注册到核心命令总线，出现在命令面板（`Ctrl-p`），也可以通过 `app.runCommand(id)` 调用。
- `run` 抛出的异常会被宿主捕获并通知「扩展命令执行失败（名称）：…」，不会中止应用；错误记录在 `host.errors`（`phase: 'command'`）。
- 返回值即取消注册函数；停用扩展时宿主会统一清理。

### `registerDataMigration(def)`

```js
api.registerDataMigration({
  id: 'backfill-tags',          // 同一扩展内唯一；应用记录键为 "<扩展id>::<id>"
  description: '为旧任务补 tags',
  toSchema: 3,                  // 可选正整数；高于当前 schemaVersion 时不执行并记录错误
  migrate(doc) {                // 必须是同步函数
    // doc 是完整的导出文档：{ schemaVersion, collections: { tasks: [...], ... } }
    // 原地修改 doc 或返回一个新文档均可
    return doc;
  },
});
```

- 只有已激活（已启用并成功加载）的扩展所注册的迁移才会被应用。
- 迁移成功后应用会以 `replaceDocument` 写回整份文档，并把键 `<扩展id>::<id>` 追加到 `meta.extensionMigrations`；**每个迁移只应用一次**。
- 迁移失败（抛错、返回 Promise、`toSchema` 高于当前版本）只影响该迁移：记录错误（`phase: 'migrate'`），不写入已应用标记，下次启动/再次调用会重试；其他扩展不受影响。
- 迁移在扩展启用时立即执行一次（设置界面启用流程会调用 `host.runDataMigrations()`），并随每次启动重试未完成的项。

## 4. 错误隔离

- 清单损坏/非法 → 警告并跳过该目录。
- 激活阶段抛错（`activate` 异常、返回非函数、注册非法命令等）→ 回滚该扩展已经注册的命令/视图/迁移，扩展保持禁用、不写入启用列表，通知「扩展加载失败（名称）：原因」，错误记录 `phase: 'activate'`。
- 已启用但找不到清单 → 启动时记录 `phase: 'discover'` 的错误并给出警告通知。
- 命令执行期异常、迁移失败 → 各自记录并通知，应用继续运行。
- 诊断信息可通过 `app.extHost.errors`、`app.extHost.warnings`、`app.extHost.logs` 查看；测试覆盖见 `test/features-c/extensions.test.mjs`。

## 5. 最小示例

完整的可运行示例见 [`extensions/example-hello/extension.json`](../extensions/example-hello/extension.json) 与 [`extensions/example-hello/index.mjs`](../extensions/example-hello/index.mjs)。把你自己按同样结构写的扩展放进 `<数据目录>/extensions/<目录>/`，重启 life-os 后在「设置 → 扩展管理」启用即可。
