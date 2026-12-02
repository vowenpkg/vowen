/**
 * @file The npm-packlist-derived `defaultIgnore` list. Public starting point
 *   for caller-customized ignore arrays — also consumed internally by
 *   `shared` (matcher / stream callers fall back to this list when no
 *   `ignore` option is supplied).
 */

export const defaultIgnore = Object.freeze([
  // https://docs.npmjs.com/cli/v10/configuring-npm/package-json#files
  '**/.git',
  '**/.npmrc',
  '**/node_modules',
  // https://github.com/npm/npm-packlist/blob/v11.3.2/lib/index.js#L18-L46
  // https://github.com/pnpm/pnpm/blob/v12.28.0/pnpm/crates/fs-packlist/src/ignore_walk/default_rules.rs#L16-L30
  '**/.DS_Store',
  '**/.gitignore',
  '**/.hg',
  '**/.lock-wscript',
  '**/.npmignore',
  '**/.svn',
  '**/.wafpickle-*',
  '**/.*.swp',
  '**/._*/**',
  '**/archived-packages/**',
  '**/build/config.gypi',
  '**/CVS',
  '**/npm-debug.log',
  '**/*.orig',
  // Inline generic vowen-packages .gitignore entries.
  '**/.env',
  '**/.eslintcache',
  '**/.nvm',
  '**/.tap',
  '**/.vscode',
  '**/*.tsbuildinfo',
  '**/Thumbs.db',
  // Inline additional ignores.
  '**/bower_components',
])
