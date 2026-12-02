import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scriptAliasProblems } from '../../../../.vowen/scripts/commands/aliases.mts'

test('rejects redundant aliases, self aliases, and alias cycles', () => {
  assert.deepEqual(
    scriptAliasProblems({ test: 'node test.mts', 'test:all': 'pnpm test' }),
    ['test:all only aliases test; remove test:all and update its callers'],
  )
  assert.equal(
    scriptAliasProblems({ a: 'npm run b', b: 'pnpm run a', c: 'pnpm run c' })
      .length,
    3,
  )
})

test('preserves lane aggregation, distinct options, and automatic lifecycle hooks', () => {
  assert.deepEqual(
    scriptAliasProblems({
      test: 'pnpm run test:fast && pnpm run test:mid && pnpm run test:slow',
      'test:fast': 'node test.mts fast',
      'test:mid': 'node test.mts mid',
      'test:slow': 'node test.mts slow',
      debug: 'pnpm run test:fast --inspect',
      pretest: 'pnpm run build',
      prepack: 'pnpm run build',
      build: 'node build.mts',
      external: 'pnpm missing',
      invalid: null,
    }),
    [],
  )
})

test('distinguishes script forwarding from package manager built-ins', () => {
  assert.deepEqual(
    scriptAliasProblems({
      alias: 'pnpm run install',
      npmAlias: 'npm run build',
      shorthand: 'pnpm test',
      npmShortcut: 'npm test',
      install: 'pnpm install',
      build: 'node build.mts',
      test: 'node test.mts',
      add: 'node add.mts',
      exec: 'node exec.mts',
      npmInstall: 'npm install',
      pnpmAdd: 'pnpm add',
      pnpmExec: 'pnpm exec',
    }),
    [
      'alias only aliases install; remove alias and update its callers',
      'npmAlias only aliases build; remove npmAlias and update its callers',
      'shorthand only aliases test; remove shorthand and update its callers',
      'npmShortcut only aliases test; remove npmShortcut and update its callers',
    ],
  )
})
