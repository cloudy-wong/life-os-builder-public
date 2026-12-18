// 示例扩展：只使用公开的扩展 API（registerCommand / registerDataMigration / onDispose）。
export const name = 'example-hello';

export async function activate(api) {
  api.log('example-hello 正在激活');

  api.registerCommand({
    id: 'ext.example-hello.greet',
    title: '示例扩展：打个招呼',
    description: '在状态栏显示一条来自示例扩展的问候（验证扩展命令已注册生效）',
    group: '扩展',
    run: async (app) => {
      const meta = api.store.find('meta', 'meta') || {};
      const when = meta.exampleExtension && meta.exampleExtension.activatedAt ? meta.exampleExtension.activatedAt : '尚未执行迁移';
      app.notify(`👋 来自示例扩展的问候（数据迁移标记：${when}）`, 'ok');
    },
  });

  // 数据迁移扩展点：每个迁移只应用一次，记录在 meta.extensionMigrations。
  api.registerDataMigration({
    id: 'mark-activated',
    description: '在 meta 中记录示例扩展的首次激活时间',
    migrate(doc) {
      const meta = Array.isArray(doc.collections.meta) ? doc.collections.meta[0] : null;
      if (meta) meta.exampleExtension = { activatedAt: new Date().toISOString() };
      return doc;
    },
  });

  api.onDispose(() => {
    api.log('example-hello 已停用');
  });
}
