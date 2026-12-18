#!/usr/bin/env node
// 准备 GitHub Packages（npm）发布副本。只读取仓库已跟踪文件，绝不修改工作区。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OWNER = 'cloudy-wong';
const REPO = 'life-os-builder-public';
const output = path.resolve(process.argv[2] || path.join(ROOT, '.publish-staging'));

if (output === ROOT || ROOT.startsWith(`${output}${path.sep}`) || !output) {
  throw new Error(`拒绝使用不安全的目标目录：${output}`);
}

const packages = [
  {
    folder: 'life-os',
    kind: 'application',
    files: ['bin', 'core', 'services', 'features', 'extensions', 'platforms', 'docs', 'scripts', 'test', 'README.md', 'LICENSE', 'CHANGELOG.md'],
    required: ['bin/life-os.mjs', 'services/context.mjs', 'extensions/example-hello/extension.json', 'test/core/store.test.mjs'],
  },
  {
    folder: 'builder',
    kind: 'builder-wrapper',
    required: ['bin/life-os-builder.mjs', 'builder/checks/lifeos.mjs', 'builder/manifest.json', 'builder/VERSION'],
  },
];

const repoUrl = `https://github.com/${OWNER}/${REPO}`;
const registry = 'https://npm.pkg.github.com';
const builderLauncher = [
  '#!/usr/bin/env node',
  "import { spawnSync } from 'node:child_process';",
  "import path from 'node:path';",
  "import { fileURLToPath } from 'node:url';",
  '',
  '// light launcher: runs the unmodified, manifest-verified builder bundled in builder/.',
  "const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'builder', 'checks', 'lifeos.mjs');",
  'const result = spawnSync(process.execPath, [entry, ...process.argv.slice(2)], { stdio: \'inherit\', env: process.env });',
  'if (result.error) {',
  '  process.stderr.write(`无法启动 life-os-builder：${result.error.message}\\n`);',
  '  process.exitCode = 1;',
  '} else {',
  '  process.exitCode = result.status ?? 1;',
  '}',
  '',
].join('\n');

const builderReadme = [
  '# @cloudy-wong/life-os-builder',
  '',
  `[life-os-builder](${repoUrl}) 的 GitHub Packages 分发入口，适用于 Windows 与 Arch Linux，要求 Node.js 20 及以上。`,
  '',
  '这个 npm 包是轻量启动器：完整、已通过交付清单校验的编排器原样放在包内的 `builder/` 目录。根目录只增加 `life-os-builder` 命令入口和本说明；内置的交付清单、原始 `package.json` 与校验值均保持不变。',
  '',
  '## 安装',
  '',
  'GitHub Packages 即使对公开包也要求 GitHub 身份认证。请先准备带 `read:packages` 权限的 GitHub classic PAT，然后运行：',
  '',
  '```bash',
  'npm login --registry=https://npm.pkg.github.com',
  'npm install -g @cloudy-wong/life-os-builder --registry=https://npm.pkg.github.com',
  'life-os-builder --help',
  '```',
  '',
  '在 Windows PowerShell 中也可直接使用 `life-os-builder.cmd` 命令。内置于 `builder/` 的离线发布包仍可在 [GitHub Releases](' + repoUrl + '/releases/tag/v1.0.0) 下载；使用方式、阶段流程和校验说明见该目录内的 [builder/README.md](builder/README.md)。',
  '',
  '## 内置编排器',
  '',
  '- 版本：`1.0.0`',
  '- 运行环境：Node.js >= 20，无第三方 npm 依赖',
  '- 支持平台：Windows、Arch Linux',
  '- 来源与问题反馈：[life-os-builder-public](' + repoUrl + ')',
  '',
].join('\n');

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

const versions = new Set();
for (const spec of packages) {
  const source = path.join(ROOT, spec.folder);
  const tracked = execFileSync('git', ['-C', ROOT, 'ls-files', '-z', '--', spec.folder], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  if (tracked.length === 0) throw new Error(`git 未跟踪任何文件：${spec.folder}`);

  const destination = path.join(output, spec.folder);
  const original = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
  versions.add(original.version);
  const scopedName = `@${OWNER}/${original.name}`;

  if (spec.kind === 'builder-wrapper') {
    // 完整内置原始交付包，不改写其 package.json / manifest.json / 校验值。
    if (original.name !== 'life-os-builder') throw new Error(`意外的 builder 包名：${original.name}`);
    const bundled = path.join(destination, 'builder');
    for (const relative of tracked) {
      const from = path.join(ROOT, relative);
      const to = path.join(bundled, path.relative(source, from));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }

    const launcherPath = path.join(destination, 'bin', 'life-os-builder.mjs');
    fs.mkdirSync(path.dirname(launcherPath), { recursive: true });
    fs.writeFileSync(launcherPath, builderLauncher, { encoding: 'utf8', mode: 0o755 });
    fs.copyFileSync(path.join(source, 'LICENSE'), path.join(destination, 'LICENSE'));
    fs.writeFileSync(path.join(destination, 'README.md'), builderReadme, 'utf8');

    const wrapper = {
      name: scopedName,
      version: original.version,
      description: `${original.description}（GitHub Packages 启动器，内置完整 builder/）`,
      type: 'module',
      bin: { 'life-os-builder': 'bin/life-os-builder.mjs' },
      files: ['bin', 'builder'],
      engines: original.engines,
      scripts: {
        check: 'node builder/checks/verify_delivery.mjs',
        test: 'node builder/checks/selftest.mjs',
        accept: 'node builder/checks/acceptance.mjs',
      },
      keywords: original.keywords,
      license: original.license,
      repository: { type: 'git', url: `git+https://github.com/${OWNER}/${REPO}.git`, directory: spec.folder },
      homepage: `${repoUrl}#readme`,
      bugs: { url: `${repoUrl}/issues` },
      publishConfig: { registry, access: 'public' },
    };
    fs.writeFileSync(path.join(destination, 'package.json'), `${JSON.stringify(wrapper, null, 2)}\n`, 'utf8');
  } else {
    fs.mkdirSync(destination, { recursive: true });
    for (const relative of tracked) {
      const from = path.join(ROOT, relative);
      const to = path.join(destination, path.relative(source, from));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }

    const manifest = {
      ...original,
      name: scopedName,
      files: spec.files,
      publishConfig: {
        ...(original.publishConfig || {}),
        registry,
        access: 'public',
      },
      repository: {
        type: 'git',
        url: `git+https://github.com/${OWNER}/${REPO}.git`,
        directory: spec.folder,
      },
      homepage: `${repoUrl}#readme`,
    };
    fs.writeFileSync(path.join(destination, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }

  for (const required of spec.required) {
    if (!fs.existsSync(path.join(destination, required))) {
      throw new Error(`${scopedName} 缺少运行时必需文件：${required}`);
    }
  }
  console.log(`${scopedName}@${original.version} → ${destination}（${scopedName === '@cloudy-wong/life-os-builder' ? `${tracked.length} 个内置 builder 文件 + 启动器` : `${tracked.length} 个已跟踪文件`}）`);
}

if (versions.size !== 1) throw new Error(`两个包的版本不一致：${[...versions].join(', ')}`);
