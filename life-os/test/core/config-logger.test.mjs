// 配置读写/校验/回退，日志脱敏与级别过滤，路径解析与日期工具。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_CONFIG, configFilePath, mergeConfig, validateConfig, loadConfig, saveConfig, setConfigValue } from '../../core/storage/config.mjs';
import { Logger, createLogger, redactValue, redactFields, REDACTED } from '../../core/storage/logger.mjs';
import { resolveDataDir, resolveConfigDir, resolveStateDir, layout } from '../../core/storage/paths.mjs';
import { isValidDateKey, isValidTimeKey, addDaysKey, dateRangeKeys, startOfWeek, localDateKey, humanDate } from '../../core/storage/datetime.mjs';
import { ErrorCodes } from '../../core/storage/errors.mjs';
import { tmpHome } from './helpers.mjs';

test('配置：缺失时返回默认值，保存后重新读取保持配置，部分配置与默认值深度合并', (t) => {
  const dir = tmpHome(t);
  assert.deepEqual(loadConfig(dir), { ...DEFAULT_CONFIG });
  const cfg = setConfigValue({ ...DEFAULT_CONFIG }, 'theme', 'high-contrast');
  assert.equal(cfg.theme, 'high-contrast');
  assert.equal(DEFAULT_CONFIG.theme, 'cyberpunk', '默认主题为赛博朋克且默认配置不被修改');
  const cfg2 = setConfigValue(cfg, 'alarms.snoozeMinutes', '9');
  assert.equal(cfg2.alarms.snoozeMinutes, 9);
  assert.equal(cfg2.alarms.sound, false);
  assert.equal(cfg.alarms.snoozeMinutes, 5, 'setConfigValue 不修改旧对象');
  const cfg3 = setConfigValue(cfg2, 'logging.file', 'false');
  assert.equal(cfg3.logging.file, false);
  saveConfig(dir, cfg3);
  assert.ok(fs.existsSync(configFilePath(dir)));
  assert.deepEqual(loadConfig(dir), cfg3);
  // 手工写入只含部分字段的配置：其余字段取默认值，未知字段被忽略。
  fs.writeFileSync(configFilePath(dir), JSON.stringify({ theme: 'book', web: { port: 6000 }, unknownKey: 'ignored', extensions: { enabled: ['demo'] } }));
  const partial = loadConfig(dir);
  assert.equal(partial.theme, 'book');
  assert.equal('web' in partial, false, '已移除的 Web 配置不再被接受或回写');
  assert.equal(partial.unicode, true);
  assert.deepEqual(partial.extensions.enabled, ['demo']);
  assert.equal(partial.extensions.loadSample, false);
  assert.equal('unknownKey' in partial, false);
});

test('配置：损坏的 JSON 或非法取值回退默认并给出可读警告；validateConfig 拒绝非法值', (t) => {
  const dir = tmpHome(t);
  fs.writeFileSync(configFilePath(dir), '{ broken json');
  const warnings = [];
  const cfg = loadConfig(dir, { warnings });
  assert.equal(cfg.theme, 'cyberpunk');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /配置文件损坏，已使用默认配置/);
  // 非法取值（未知主题）同样回退。
  fs.writeFileSync(configFilePath(dir), JSON.stringify({ theme: 'neon-rainbow' }));
  const w2 = [];
  assert.equal(loadConfig(dir, { warnings: w2 }).theme, 'cyberpunk');
  assert.equal(w2.length, 1);
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, theme: 'neon' }), (err) => err.code === ErrorCodes.VALIDATION && /theme/.test(err.message));
  for (const name of ['cyberpunk', 'book', 'fashion', 'high-contrast', 'default']) assert.equal(validateConfig({ ...DEFAULT_CONFIG, theme: name }).theme, name);
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, unicode: 'yes' }), /unicode/);
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, logging: { level: 'loud' } }), /logging\.level/);
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, extensions: { enabled: 'x' } }), /extensions\.enabled/);
  assert.throws(() => saveConfig(dir, { ...DEFAULT_CONFIG, theme: 'neon' }), (err) => err.code === ErrorCodes.VALIDATION);
  assert.throws(() => setConfigValue({ ...DEFAULT_CONFIG }, 'theme', 'neon'), (err) => err.code === ErrorCodes.VALIDATION);
  // mergeConfig 忽略非对象补丁与未知键。
  assert.deepEqual(mergeConfig(DEFAULT_CONFIG, null), { ...DEFAULT_CONFIG });
  assert.equal('zzz' in mergeConfig(DEFAULT_CONFIG, { zzz: 1, color: false }), false);
  assert.equal(mergeConfig(DEFAULT_CONFIG, { zzz: 1, color: false }).color, false);
});

test('日志脱敏：按敏感字段名整体替换，字符串中的 Bearer/sk-/ghp_/AKIA 凭据被替换，嵌套与数组递归处理', (t) => {
  assert.equal(redactValue('password', 'p@ss'), REDACTED);
  assert.equal(redactValue('apiKey', 'abc'), REDACTED);
  assert.equal(redactValue('title', 'hello'), 'hello');
  assert.equal(redactFields('Authorization: Bearer abcdefgh12345678'), 'Authorization: [REDACTED]');
  const input = {
    user: 'alice',
    password: 'hunter2',
    nested: { accessToken: 'tok-123', note: 'key sk-abcdefghijklmnop leaked', items: ['ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345', 'plain'] },
    headers: { Authorization: 'Bearer 1234567890abcdef', Cookie: 'sid=abc' },
    aws: 'AKIA' + 'EXAMPLEFAKEKEY01', // 测试用假值：拼接以免被秘密扫描误报
  };
  const redacted = redactFields(input);
  assert.equal(redacted.user, 'alice');
  assert.equal(redacted.password, REDACTED);
  assert.equal(redacted.nested.accessToken, REDACTED);
  assert.equal(redacted.nested.note, `key ${REDACTED} leaked`);
  assert.equal(redacted.nested.items[0], REDACTED);
  assert.equal(redacted.nested.items[1], 'plain');
  assert.equal(redacted.headers.Authorization, REDACTED);
  assert.equal(redacted.headers.Cookie, REDACTED);
  assert.equal(redacted.aws, REDACTED);
  // 原对象未被改动。
  assert.equal(input.password, 'hunter2');
});

test('Logger：级别过滤、写入 JSON 行文件、脱敏后的条目可被解析且不含敏感值', (t) => {
  const dir = tmpHome(t);
  const logger = createLogger({ stateDir: dir, level: 'info', base: { app: 'life-os' } });
  assert.equal(logger.debug('debug.event', { a: 1 }), null, '低于 info 级别被过滤');
  const entry = logger.info('task.created', { title: '买牛奶', apiKey: 'sk-secretsecretsecret', extra: 'Bearer abcdefghijklmnop' });
  assert.equal(entry.title, '买牛奶');
  assert.equal(entry.apiKey, REDACTED);
  assert.equal(entry.extra, REDACTED);
  assert.equal(entry.app, 'life-os');
  assert.ok(entry.ts);
  logger.warn('task.warn', { password: 'p' });
  logger.error('task.error', { err: 'boom' });
  const logFile = path.join(dir, 'life-os.log');
  const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.deepEqual(lines.map((l) => l.level), ['info', 'warn', 'error']);
  assert.ok(!fs.readFileSync(logFile, 'utf8').includes('sk-secretsecretsecret'));
  assert.ok(!fs.readFileSync(logFile, 'utf8').includes('abcdefghijklmnop'));
  // 级别设为 silent：什么也不记录。
  const quiet = new Logger({ level: 'silent' });
  assert.equal(quiet.error('x', {}), null);
  assert.equal(quiet.entries.length, 0);
  // child 继承配置并合并 base。
  const child = logger.child({ component: 'tasks' });
  const cEntry = child.info('child.event', { ok: true });
  assert.equal(cEntry.app, 'life-os');
  assert.equal(cEntry.component, 'tasks');
  assert.equal(quiet.enabled('error'), false);
  // sink 回调收到 JSON 行。
  const seen = [];
  const withSink = new Logger({ level: 'debug', sink: (level, line) => seen.push([level, line]) });
  withSink.debug('dbg', { n: 1 });
  assert.equal(seen.length, 1);
  assert.equal(JSON.parse(seen[0][1]).n, 1);
  // 日志文件写失败（路径是目录）不影响业务返回。
  const broken = new Logger({ level: 'info', file: dir });
  assert.ok(broken.info('still.works', { ok: true }));
});

test('路径解析：环境变量覆盖、Windows 默认目录与布局', () => {
  const env = { LIFE_OS_HOME: 'D:/data/life-os', LIFE_OS_CONFIG_DIR: 'D:/data/cfg' };
  assert.equal(resolveDataDir({ env, platform: 'win32' }), path.resolve('D:/data/life-os'));
  assert.equal(resolveConfigDir({ env, platform: 'win32' }), path.resolve('D:/data/cfg'));
  const win = resolveDataDir({ env: { APPDATA: 'C:/Users/me/AppData/Roaming', LOCALAPPDATA: 'C:/Users/me/AppData/Local' }, platform: 'win32' });
  assert.equal(win, path.resolve('C:/Users/me/AppData/Roaming', 'life-os'));
  const winCfg = resolveConfigDir({ env: { APPDATA: 'C:/Roam', LOCALAPPDATA: 'C:/Local' }, platform: 'win32' });
  assert.equal(winCfg, path.resolve('C:/Roam', 'life-os'));
  const winState = resolveStateDir({ env: { APPDATA: 'C:/Roam', LOCALAPPDATA: 'C:/Local' }, platform: 'win32' });
  assert.equal(winState, path.resolve('C:/Local', 'life-os'));
  const linEnv = { HOME: '/home/me', XDG_DATA_HOME: '/home/me/.data', XDG_CONFIG_HOME: '/home/me/.cfg', XDG_STATE_HOME: '/home/me/.state' };
  assert.equal(resolveDataDir({ env: linEnv, platform: 'linux' }), path.join('/home/me/.data', 'life-os'));
  assert.equal(resolveConfigDir({ env: linEnv, platform: 'linux' }), path.join('/home/me/.cfg', 'life-os'));
  assert.equal(resolveStateDir({ env: linEnv, platform: 'linux' }), path.join('/home/me/.state', 'life-os'));
  const linDefault = { HOME: '/home/me' };
  assert.equal(resolveDataDir({ env: linDefault, platform: 'linux' }), path.join('/home/me/.local/share/life-os'));
  const l = layout('D:/data/life-os');
  assert.equal(path.basename(l.snapshot), 'data.json');
  assert.equal(path.basename(l.journal), 'journal.ndjson');
  assert.equal(path.basename(l.backups), 'backups');
});

test('日期与时间工具：本地日期键、合法性校验、跨月加减与区间枚举；非法输入回退', () => {
  assert.equal(isValidDateKey('2026-12-17'), true);
  assert.equal(isValidDateKey('2026-02-29'), false);
  assert.equal(isValidDateKey('2024-02-29'), true);
  assert.equal(isValidDateKey('2026-13-01'), false);
  assert.equal(isValidDateKey('2026-1-1'), false);
  assert.equal(isValidDateKey(''), false);
  assert.equal(isValidTimeKey('09:05'), true);
  assert.equal(isValidTimeKey('23:59'), true);
  assert.equal(isValidTimeKey('24:00'), false);
  assert.equal(isValidTimeKey('9:05'), false);
  assert.equal(addDaysKey('2026-12-30', 3), '2027-01-02');
  assert.equal(addDaysKey('2026-03-01', -1), '2026-02-28');
  assert.deepEqual(dateRangeKeys('2026-12-29', '2027-01-02'), ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  assert.deepEqual(dateRangeKeys('2026-12-17', '2026-12-16'), []);
  assert.equal(localDateKey(new Date(2026, 11, 31, 23, 30)), '2026-12-31');
  // 2026-12-17 是周四；周一为一周开始。
  const week = startOfWeek(new Date(2026, 11, 17, 15, 0, 0));
  assert.equal(localDateKey(week), '2026-12-14');
  assert.equal(week.getDay(), 1);
  assert.match(humanDate('2026-12-17'), /^2026-12-17 周/);
});
