import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ABSENT,
  collectDeps,
  collectDepsFromJson,
  collectOverrides,
  collectPins,
  diffDeps,
  renderDepChanges,
  summarizeDepChanges,
} from '../../../../.vowen/scripts/weekly-update/dep-changes.mts'

test('collectDeps extracts string specs across dependency fields with first-seen precedence', () => {
  assert.deepEqual(collectDeps(null), new Map())
  assert.deepEqual(collectDeps(undefined), new Map())
  assert.deepEqual(collectDeps('not-an-object'), new Map())

  const deps = collectDeps({
    dependencies: {
      alpha: '1.0.0',
      ignored: 123,
    },
    devDependencies: {
      alpha: '2.0.0',
      beta: '3.0.0',
    },
    optionalDependencies: null,
    peerDependencies: {
      gamma: '>=1.0.0',
    },
  })

  assert.deepEqual(
    deps,
    new Map([
      ['alpha', '1.0.0'],
      ['beta', '3.0.0'],
      ['gamma', '>=1.0.0'],
    ]),
  )
})

test('collectDepsFromJson parses valid manifests and fails open on invalid JSON', () => {
  assert.deepEqual(
    collectDepsFromJson(JSON.stringify({ dependencies: { pkg: '1.2.3' } })),
    new Map([['pkg', '1.2.3']]),
  )
  assert.deepEqual(collectDepsFromJson('{invalid json'), new Map())
})

test('collectOverrides reads string pnpm.overrides entries and ignores non-objects', () => {
  assert.deepEqual(collectOverrides(null), new Map())
  assert.deepEqual(collectOverrides('string'), new Map())
  assert.deepEqual(collectOverrides({ pnpm: null }), new Map())
  assert.deepEqual(collectOverrides({ pnpm: { overrides: null } }), new Map())

  const overrides = collectOverrides({
    pnpm: {
      overrides: {
        foo: '^2.0.0',
        nested: { bar: '1.0.0' },
      },
    },
  })
  assert.deepEqual(overrides, new Map([['foo (override)', '^2.0.0']]))
})

test('collectPins merges catalog pins, literal manifest pins, and overrides while dropping non-version refs', () => {
  const workspaceText = `
packages:
  - 'packages/*'
catalog:
  chalk: 5.4.1
  local-cat: file:../local-cat
  git-cat: git+https://github.com/org/repo.git
  link-cat: link:../linked
  ws-cat: workspace:1.0.0
  npm-ws-cat: npm:alias@workspace:1.0.0
  http-cat: http://example.com/a.tgz
  https-cat: https://example.com/a.tgz
`
  const manifestText = JSON.stringify({
    dependencies: {
      chalk: 'catalog:',
      namedCat: 'catalog:tools',
      direct: '4.5.0',
      localDep: 'file:../pkg',
      wsDep: 'workspace:2.0.0',
    },
    pnpm: {
      overrides: {
        chalk: '5.5.0',
      },
    },
  })

  assert.deepEqual(
    collectPins({ manifestText, workspaceText }),
    new Map([
      ['chalk', '5.4.1'],
      ['direct', '4.5.0'],
      ['chalk (override)', '5.5.0'],
    ]),
  )

  // Catalog entry beats literal manifest pin on conflict, and invalid inputs fail open.
  const conflictPins = collectPins({
    manifestText: JSON.stringify({ dependencies: { chalk: '4.0.0' } }),
    workspaceText,
  })
  assert.equal(conflictPins.get('chalk'), '5.4.1')

  assert.deepEqual(
    collectPins({
      manifestText: '{bad json',
      workspaceText: undefined as unknown as string,
    }),
    new Map(),
  )
})

test('diffDeps, renderDepChanges, and summarizeDepChanges handle empty and populated deltas', () => {
  assert.equal(ABSENT, undefined)

  const before = new Map([
    ['keep', '1.0.0'],
    ['remove-me', '2.0.0'],
    ['zeta', '1.0.0'],
  ])
  const after = new Map([
    ['add-me', '0.1.0'],
    ['keep', '1.0.0'],
    ['zeta', '1.1.0'],
  ])

  const changes = diffDeps(before, after)
  assert.deepEqual(changes, [
    { from: undefined, name: 'add-me', to: '0.1.0' },
    { from: '2.0.0', name: 'remove-me', to: undefined },
    { from: '1.0.0', name: 'zeta', to: '1.1.0' },
  ])

  assert.equal(renderDepChanges([]), '')
  assert.equal(
    renderDepChanges(changes),
    [
      '| package | from | to |',
      '| --- | --- | --- |',
      '| `add-me` | — | 0.1.0 |',
      '| `remove-me` | 2.0.0 | — |',
      '| `zeta` | 1.0.0 | 1.1.0 |',
    ].join('\n'),
  )

  assert.equal(summarizeDepChanges([]), 'no dependency changes')
  assert.equal(summarizeDepChanges(changes), '1 updated, 1 added, 1 removed')
  assert.equal(
    summarizeDepChanges([{ from: '1.0.0', name: 'a', to: '2.0.0' }]),
    '1 updated',
  )
  assert.equal(
    summarizeDepChanges([{ from: undefined, name: 'a', to: '1.0.0' }]),
    '1 added',
  )
  assert.equal(
    summarizeDepChanges([{ from: '1.0.0', name: 'a', to: undefined }]),
    '1 removed',
  )
})
