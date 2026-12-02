import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  ActionsLock,
  ActionsLockDependency,
  ActionsLockVersion,
  ActionsReference,
  ActionsReferenceKind,
  CoverageResult,
} from '../../../../../.vowen/scripts/workflow/actions-lock/types.mts'

test('actions-lock types module loads as a type-only module and models lock shapes', async () => {
  const mod =
    await import('../../../../../.vowen/scripts/workflow/actions-lock/types.mts')
  assert.equal(typeof mod, 'object')
  assert.deepEqual(Object.keys(mod), [])

  const versions: readonly ActionsLockVersion[] = ['v0.0.2', 'v0.0.3']
  const dep: ActionsLockDependency = {
    key: 'actions/checkout@v4.2.2',
    owner: 'actions',
    repository: 'checkout',
    ref: 'v4.2.2',
    commit: `sha1-${'a'.repeat(40)}`,
    hostname: 'github.com',
    ownerId: 1,
    repositoryId: 2,
    uses: ['actions/setup-node@v4.1.0'],
  }
  const lock: ActionsLock = {
    version: versions[1]!,
    workflows: new Map([['.github/workflows/ci.yml', [dep.key]]]),
    dependencies: new Map([[dep.key, dep]]),
  }

  const kinds: readonly ActionsReferenceKind[] = [
    'external-action',
    'reusable-workflow',
    'same-repository',
    'local-reusable-workflow',
    'local',
    'docker',
    'expression',
    'invalid',
  ]
  const refs: readonly ActionsReference[] = [
    {
      raw: 'actions/checkout@v4.2.2',
      kind: kinds[0]!,
      key: dep.key,
      owner: 'actions',
      repository: 'checkout',
      ref: 'v4.2.2',
    },
    {
      raw: 'bad-ref',
      kind: kinds[7]!,
      reason: 'invalid reference',
    },
  ]

  const covered: CoverageResult = {
    covered: true,
    workflow: '.github/workflows/ci.yml',
    missing: [],
  }
  const uncovered: CoverageResult = {
    covered: false,
    workflow: '.github/workflows/ci.yml',
    missing: ['actions/setup-node@v4.1.0'],
    error: 'missing dependency',
  }

  assert.equal(lock.version, 'v0.0.3')
  assert.equal(
    lock.dependencies.get(dep.key)?.uses[0],
    'actions/setup-node@v4.1.0',
  )
  assert.equal(refs.length, 2)
  assert.equal(covered.covered, true)
  assert.equal(uncovered.missing.length, 1)
})
