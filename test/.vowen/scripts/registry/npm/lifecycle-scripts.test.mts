import assert from 'node:assert/strict'
import test from 'node:test'

import {
  extractLocalScriptTargets,
  findDanglingLifecycleScripts,
  LIFECYCLE_SCRIPT_NAMES,
} from '../../../../../.vowen/scripts/registry/npm/lifecycle-scripts.mts'

test('LIFECYCLE_SCRIPT_NAMES covers consumer-executed lifecycle hooks only', () => {
  assert.deepEqual(LIFECYCLE_SCRIPT_NAMES, [
    'install',
    'postinstall',
    'prepack',
    'preinstall',
    'prepare',
  ])
})

test('extractLocalScriptTargets collects node script targets across chained commands', () => {
  assert.deepEqual(
    extractLocalScriptTargets(
      'oxfmt --check && node scripts/setup.mts || node -e "1"; NODE_ENV=production node ./bin/post.mjs',
    ),
    ['scripts/setup.mts', './bin/post.mjs'],
  )
  assert.deepEqual(
    extractLocalScriptTargets('pnpm run build && node -e "ok"'),
    [],
  )
})

test('findDanglingLifecycleScripts returns empty when scripts are absent or clean', () => {
  assert.deepEqual(
    findDanglingLifecycleScripts(undefined, () => false),
    [],
  )
  assert.deepEqual(
    findDanglingLifecycleScripts(
      {
        install: 123,
        postinstall: 'node -e "console.log(1)"',
        preinstall: 'node dist/setup.mjs',
        prepublishOnly: 'node scripts/repo-only.mts',
      },
      relPath => relPath === 'dist/setup.mjs',
    ),
    [],
  )
})

test('findDanglingLifecycleScripts reports lifecycle hooks referencing missing packed files', () => {
  const result = findDanglingLifecycleScripts(
    {
      install: 'node dist/ok.mjs && node scripts/repo-only.mts',
      prepack: 'node tools/prepare.cjs; node dist/ok.mjs',
      prepare: 'node dist/ok.mjs',
      test: 'node test/missing.mts',
    },
    relPath => relPath === 'dist/ok.mjs',
  )
  assert.deepEqual(result, [
    {
      command: 'node dist/ok.mjs && node scripts/repo-only.mts',
      missing: ['scripts/repo-only.mts'],
      name: 'install',
    },
    {
      command: 'node tools/prepare.cjs; node dist/ok.mjs',
      missing: ['tools/prepare.cjs'],
      name: 'prepack',
    },
  ])
})
