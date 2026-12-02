import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scriptAliasProblems } from '../../../../packages/check/repo/aliases.mts'
import { scriptAliasProblems as selfHostAliasProblems } from '../../../../.vowen/scripts/commands/aliases.mts'

test('adopted and self-hosted command checks agree on script aliases and built-ins', () => {
  const scripts = {
    alias: 'pnpm run install',
    npmAlias: 'npm run build',
    shorthand: 'pnpm test',
    npmShortcut: 'npm test',
    install: 'pnpm install',
    npmInstall: 'npm install',
    add: 'pnpm add',
    exec: 'pnpm exec',
    build: 'node build.mts',
    test: 'node test.mts',
  }
  const expected = [
    'alias only aliases install; remove alias and update its callers',
    'npmAlias only aliases build; remove npmAlias and update its callers',
    'shorthand only aliases test; remove shorthand and update its callers',
    'npmShortcut only aliases test; remove npmShortcut and update its callers',
  ]
  assert.deepEqual(scriptAliasProblems(scripts), expected)
  assert.deepEqual(selfHostAliasProblems(scripts), expected)
})
