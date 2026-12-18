// schema 迁移框架：v1→v2 真实迁移、迁移前备份、失败时保留原数据且不丢数据、缺迁移/备份失败的错误语义。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../../core/storage/store.mjs';
import { ErrorCodes } from '../../core/storage/errors.mjs';
import { CURRENT_SCHEMA_VERSION, validateDocument } from '../../core/storage/schema.mjs';
import { migrateV1toV2, runMigrations, migrations } from '../../core/storage/migrations.mjs';
import { tmpHome } from './helpers.mjs';

const NOW = '2026-12-17T08:00:00.000Z';

function v1Doc() {
  return {
    schemaVersion: 1,
    revision: 5,
    updatedAt: NOW,
    tasks: [
      { id: 't1', title: '旧任务', createdAt: NOW, updatedAt: NOW, status: 'done', priority: 'high', dueDate: '2026-01-02', tags: ['旧'], completedAt: NOW },
      { id: 't2', title: '缺字段任务', createdAt: NOW, updatedAt: NOW },
    ],
    notes: [{ id: 'n1', title: '旧笔记', content: '# 你好', createdAt: NOW, updatedAt: NOW, type: 'journal', date: '2026-01-01', tags: ['日记'], pinned: true }],
    habits: [{ id: 'h1', name: '晨跑', days: ['mon', 'wed'], createdAt: NOW, updatedAt: NOW }],
    settings: { theme: 'high-contrast', unicode: false },
  };
}

test('migrateV1toV2 是纯函数：不修改输入、补齐集合与默认值、保留业务数据', () => {
  assert.equal(typeof migrations[1], 'function');
  const input = v1Doc();
  const before = JSON.stringify(input);
  const out = migrateV1toV2(input, NOW);
  assert.equal(JSON.stringify(input), before, '输入文档未被修改');
  assert.equal(out.schemaVersion, 2);
  assert.equal(out.revision, 5);
  assert.equal(out.fromSchemaVersion, 1);
  assert.equal(out.migratedAt, NOW);
  assert.equal(out.collections.tasks.length, 2);
  const t1 = out.collections.tasks.find((x) => x.id === 't1');
  assert.equal(t1.title, '旧任务');
  assert.equal(t1.status, 'done');
  assert.equal(t1.priority, 'high');
  assert.equal(t1.dueDate, '2026-01-02');
  assert.deepEqual(t1.tags, ['旧']);
  const t2 = out.collections.tasks.find((x) => x.id === 't2');
  assert.equal(t2.status, 'open');
  assert.equal(t2.priority, 'medium');
  assert.equal(t2.dueDate, null);
  assert.deepEqual(t2.subtasks, []);
  assert.equal(out.collections.notes[0].type, 'journal');
  assert.equal(out.collections.notes[0].pinned, true);
  assert.equal(out.collections.habits[0].name, '晨跑');
  assert.deepEqual(out.collections.habits[0].days, ['mon', 'wed']);
  assert.equal(out.collections.settings.length, 1);
  assert.equal(out.collections.settings[0].theme, 'high-contrast');
  assert.equal(out.collections.settings[0].unicode, false);
  assert.equal(out.collections.settings[0].color, true, '未指定设置沿用默认值');
  assert.equal(out.collections.meta.length, 1);
  assert.deepEqual(out.collections.goals, []);
  assert.deepEqual(out.collections.plans, []);
  assert.deepEqual(out.collections.projects, []);
  assert.deepEqual(out.collections.milestones, []);
  assert.deepEqual(out.collections.alarms, []);
  assert.deepEqual(out.collections.trash, []);
  assert.equal(validateDocument(out), true);
});

test('migrateV1toV2 容忍 collections 容器形式、缺失 settings，并把非法字段归一化', () => {
  const out = migrateV1toV2({ schemaVersion: 1, collections: { tasks: [{ id: 'a', title: '容器任务', status: 'bogus', priority: 'nope', dueDate: 'bad', createdAt: NOW, updatedAt: NOW }] } }, NOW);
  assert.equal(out.collections.tasks[0].title, '容器任务');
  assert.equal(out.collections.tasks[0].status, 'open');
  assert.equal(out.collections.tasks[0].priority, 'medium');
  assert.equal(out.collections.tasks[0].dueDate, null);
  assert.equal(out.collections.settings[0].theme, 'cyberpunk');
  assert.equal(out.revision, 0);
  assert.equal(out.updatedAt, NOW);
  // 旧版本中已废弃的主题名/非布尔开关：迁移时归一为默认值，而不是让整次升级校验失败。
  const legacy = migrateV1toV2({ schemaVersion: 1, settings: { theme: 'dark', unicode: 'yes', color: 1 }, tasks: [] }, NOW);
  assert.equal(legacy.collections.settings[0].theme, 'cyberpunk');
  assert.equal(legacy.collections.settings[0].unicode, true);
  assert.equal(legacy.collections.settings[0].color, true);
});

test('Store.open 检测到 v1 数据自动迁移到当前版本，保留数据与 revision，并写入迁移前备份', (t) => {
  const home = tmpHome(t);
  const original = v1Doc();
  fs.writeFileSync(path.join(home, 'data.json'), JSON.stringify(original));
  const store = Store.open({ home });
  t.after(() => store.close());
  assert.equal(store.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(store.migratedFrom, 1);
  assert.equal(store.revision, 5);
  assert.deepEqual(store.list('tasks').map((x) => x.title).sort(), ['旧任务', '缺字段任务'].sort());
  assert.equal(store.list('notes')[0].content, '# 你好');
  assert.equal(store.settings().theme, 'high-contrast');
  assert.equal(store.settings().unicode, false);
  // 磁盘上的快照已重写为当前版本。
  const onDisk = JSON.parse(fs.readFileSync(path.join(home, 'data.json'), 'utf8'));
  assert.equal(onDisk.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(onDisk.migratedFrom, 1);
  assert.equal(onDisk.collections.tasks.length, 2);
  // 迁移前的原始文档备份存在且内容等价。
  const backups = fs.readdirSync(path.join(home, 'backups')).filter((n) => n.startsWith('pre-migration-v1-'));
  assert.equal(backups.length, 1);
  const pre = JSON.parse(fs.readFileSync(path.join(home, 'backups', backups[0]), 'utf8'));
  assert.equal(pre.schemaVersion, 1);
  assert.equal(pre.tasks[1].title, '缺字段任务');
  assert.equal(pre.settings.theme, 'high-contrast');
  assert.deepEqual(pre, original);
  // 旧快照保留为 data.json.bak。
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'data.json.bak'), 'utf8')).schemaVersion, 1);
  // 迁移后新写入正常，关闭再打开不再触发迁移。
  const created = store.transaction((tx) => tx.put('tasks', { title: '迁移后新建' })).result;
  assert.equal(created.title, '迁移后新建');
  store.close();
  const reopened = Store.open({ home });
  t.after(() => reopened.close());
  assert.equal(reopened.migratedFrom, null);
  assert.equal(reopened.list('tasks').length, 3);
  assert.equal(fs.readdirSync(path.join(home, 'backups')).filter((n) => n.startsWith('pre-migration-v1-')).length, 1);
});

test('runMigrations：缺少对应迁移函数时抛 MIGRATION_FAILED 且带 from', () => {
  assert.throws(
    () => runMigrations({ schemaVersion: 0, revision: 0 }),
    (err) => err.code === ErrorCodes.MIGRATION_FAILED && err.details && err.details.from === 0 && /缺少从 schemaVersion 0 开始的迁移/.test(err.message),
  );
  // 高于当前版本：拒绝降级（UNSUPPORTED_SCHEMA），不尝试填充结构。
  assert.throws(
    () => runMigrations({ schemaVersion: 7, revision: 0 }),
    (err) => err.code === ErrorCodes.UNSUPPORTED_SCHEMA && err.details.supported === CURRENT_SCHEMA_VERSION,
  );
  assert.throws(() => runMigrations({ revision: 0 }), (err) => err.code === ErrorCodes.MIGRATION_FAILED);
  assert.throws(() => runMigrations(null), (err) => err.code === ErrorCodes.MIGRATION_FAILED);
});

test('runMigrations：迁移前备份失败 → MIGRATION_FAILED（迁移前备份失败），原文档不变', () => {
  const doc = v1Doc();
  const before = JSON.stringify(doc);
  assert.throws(
    () => runMigrations(doc, { now: NOW, onBeforeStep: () => { throw new Error('磁盘只读'); } }),
    (err) => err.code === ErrorCodes.MIGRATION_FAILED && /迁移前备份失败：磁盘只读/.test(err.message) && err.details.from === 1,
  );
  assert.equal(JSON.stringify(doc), before);
});

test('runMigrations：onBeforeStep 收到旧版本号与旧文档，返回的备份路径记录在日志中', () => {
  const seen = [];
  const logged = [];
  const out = runMigrations(v1Doc(), {
    now: NOW,
    onBeforeStep: (version, current) => {
      seen.push([version, current.schemaVersion, version === 1 ? current.tasks.length : current.collections.tasks.length]);
      return `backups/before-v${version}.json`;
    },
    logger: { info: (evt, fields) => logged.push({ evt, fields }) },
  });
  assert.deepEqual(seen, [[1, 1, 2], [2, 2, 2], [3, 3, 2]]);
  assert.equal(out.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(logged.length, CURRENT_SCHEMA_VERSION - 1);
  assert.equal(logged[0].evt, 'migration.step');
  assert.equal(logged[0].fields.backup, 'backups/before-v1.json');
  assert.equal(logged[1].fields.backup, 'backups/before-v2.json');
  assert.equal(logged[2].evt, 'migration.step');
  assert.equal(logged[2].fields.backup, 'backups/before-v3.json');
});

test('migrateV2toV3 为旧目标补 horizon=short、为旧时间块补 taskId=null，且不修改输入', () => {
  const v2 = {
    schemaVersion: 2,
    revision: 9,
    updatedAt: NOW,
    collections: {
      goals: [{ id: 'g1', title: '旧目标', description: '', status: 'active', targetDate: null, progress: 20, createdAt: NOW, updatedAt: NOW, deletedAt: null }],
      plans: [{ id: 'p1', title: '旧计划', period: 'day', date: '2026-12-17', weekStart: null, month: null, timeBlocks: [{ id: 'b1', start: '09:00', end: '10:00', title: '块', note: '', done: false }], focus: [], notes: '', createdAt: NOW, updatedAt: NOW, deletedAt: null }],
    },
  };
  const before = JSON.stringify(v2);
  const out = runMigrations(v2, { now: NOW });
  assert.equal(JSON.stringify(v2), before);
  assert.equal(out.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(out.collections.goals[0].horizon, 'short');
  assert.equal(out.collections.goals[0].progress, 20);
  assert.equal(out.collections.plans[0].timeBlocks[0].taskId, null);
  assert.equal(out.collections.plans[0].timeBlocks[0].title, '块');
  assert.equal(out.fromSchemaVersion, 3);
});

test('迁移失败时 Store.open 抛 MIGRATION_FAILED，磁盘原始快照逐字节保留、锁被释放、不写部分结果', (t) => {
  const home = tmpHome(t);
  const original = '{"schemaVersion":0,"revision":3,"tasks":[{"id":"x","title":"不能丢"}]}';
  fs.writeFileSync(path.join(home, 'data.json'), original);
  assert.throws(() => Store.open({ home }), (err) => err.code === ErrorCodes.MIGRATION_FAILED);
  assert.equal(fs.readFileSync(path.join(home, 'data.json'), 'utf8'), original);
  assert.equal(fs.existsSync(path.join(home, 'lock')), false);
  assert.deepEqual(fs.readdirSync(path.join(home, 'backups')), [], '失败前不得留下半成品备份');
  assert.equal(fs.existsSync(path.join(home, 'journal.ndjson')), false);
});
