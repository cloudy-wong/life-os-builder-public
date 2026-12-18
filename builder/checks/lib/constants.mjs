export const PACKAGE_NAME = 'life-os-builder';
export const STATE_SCHEMA_VERSION = 1;
export const CONFIG_SCHEMA_VERSION = 1;

export const SUPPORTED_COMMANDS = [
  'help',
  'doctor',
  'init',
  'status',
  'next',
  'gate',
  'verifier-packet',
  'verify',
  'stop',
  'unblock',
  'unlock',
  'metrics',
  'upgrade',
  'replan',
];

export const REQUIRED_STAGE_IDS = [
  'architecture',
  'core',
  'features-a',
  'features-b',
  'features-c',
  'platforms',
  'quality',
  'verify',
  'package',
];

export const REQUIRED_PACKAGE_IDS = [
  'core-data-storage',
  'core-tui-shell',
  'feature-tasks',
  'feature-habits',
  'feature-planning-daily',
  'feature-journal-notes',
  'feature-projects',
  'feature-files-folders',
  'feature-markdown-render',
  'feature-code-reading',
  'feature-project-code-reading',
  'feature-alarms',
  'platform-windows',
  'platform-arch',
  'quality-test-docs',
  'release-package',
];

export const PLATFORM_IDS = ['windows', 'arch-linux'];

export const REQUIRED_VERIFIER_CHECKS = [
  'contract-coverage',
  'feature-acceptance',
  'platform-evidence',
  'test-evidence',
  'security-privacy',
  'accessibility',
  'performance',
  'docs',
  'release-readiness',
];

export const PACKAGE_EXCLUDED_NAMES = new Set([
  'runs',
  'dist',
  'node_modules',
  '.git',
  '.cache',
  '.dsh',
  'life-os-run',
]);

// 仓库/编辑器元数据文件：随源码仓库走，但不进入交付包（不参与 manifest 哈希）。
export const PACKAGE_EXCLUDED_FILES = new Set([
  '.DS_Store',
  'Thumbs.db',
  '.gitignore',
  '.gitattributes',
  '.editorconfig',
]);

export const TOP_LEVEL_ALLOWED = new Set([
  'AGENTS.md',
  'SKILL.md',
  'INDEX.md',
  'README.md',
  'START-HERE.md',
  'package.json',
  'LICENSE',
  'VERSION',
  'manifest.json',
  'modules',
  'config',
  'checks',
  'scripts',
  'seed',
  'templates',
  'docs',
  'tests',
]);

export const ROLE_BY_TOP = {
  'modules': 'module',
  'config': 'config',
  'checks': 'check',
  'scripts': 'script',
  'seed': 'target-contract',
  'templates': 'template',
  'docs': 'doc',
  'tests': 'test',
};
