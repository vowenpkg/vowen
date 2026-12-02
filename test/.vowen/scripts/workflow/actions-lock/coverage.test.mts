import assert from 'node:assert/strict'
import test from 'node:test'

import { checkActionsLockCoverage } from '../../../../../.vowen/scripts/workflow/actions-lock/coverage.mts'
import type {
  ActionsLock,
  ActionsLockDependency,
} from '../../../../../.vowen/scripts/workflow/actions-lock/types.mts'

const SHA1_A = 'a'.repeat(40)
const SHA1_B = 'b'.repeat(40)
const SHA256_A = 'c'.repeat(64)

function makeDep(
  overrides: Partial<ActionsLockDependency> & {
    key: string
    owner: string
    repository: string
    ref: string
  },
): ActionsLockDependency {
  return {
    commit: `sha1-${SHA1_A}`,
    hostname: 'github.com',
    ownerId: 1,
    repositoryId: 10,
    uses: [],
    ...overrides,
  }
}

function makeLock(
  workflows: ReadonlyArray<[string, readonly string[]]>,
  dependencies: readonly ActionsLockDependency[],
): ActionsLock {
  return {
    version: 'v0.0.3',
    workflows: new Map(workflows),
    dependencies: new Map(dependencies.map(dep => [dep.key, dep])),
  }
}

test('checkActionsLockCoverage reports error when workflow is not onboarded', () => {
  const lock = makeLock([], [])
  assert.deepEqual(
    checkActionsLockCoverage(lock, '.github/workflows/missing.yml', []),
    {
      covered: false,
      workflow: '.github/workflows/missing.yml',
      missing: [],
      error: 'workflow is not onboarded in actions.lock',
    },
  )
})

test('checkActionsLockCoverage rejects invalid, expression, and local references', () => {
  const lock = makeLock([['.github/workflows/ci.yml', []]], [])

  const invalid = checkActionsLockCoverage(lock, '.github/workflows/ci.yml', [
    'invalid-ref',
  ])
  assert.equal(invalid.covered, false)
  assert.match(invalid.error ?? '', /^invalid-ref:/)

  const expr = checkActionsLockCoverage(lock, '.github/workflows/ci.yml', [
    '${{ inputs.action }}',
  ])
  assert.deepEqual(expr, {
    covered: false,
    workflow: '.github/workflows/ci.yml',
    missing: [],
    error: 'dynamic references cannot be covered by actions.lock',
  })

  const local = checkActionsLockCoverage(lock, '.github/workflows/ci.yml', [
    './local-action',
  ])
  assert.deepEqual(local, {
    covered: false,
    workflow: '.github/workflows/ci.yml',
    missing: [],
    error:
      'local action references must use $/ paths for actions.lock coverage',
  })
})

test('checkActionsLockCoverage allows same-repo, local reusable workflow, and docker references', () => {
  const lock = makeLock([['.github/workflows/ci.yml', []]], [])
  assert.deepEqual(
    checkActionsLockCoverage(lock, '.github/workflows/ci.yml', [
      '$/actions/build',
      './.github/workflows/reusable.yml',
      'docker://alpine:3.18',
    ]),
    {
      covered: true,
      workflow: '.github/workflows/ci.yml',
      missing: [],
    },
  )
})

test('checkActionsLockCoverage matches SHA1 and SHA256 roots and detects ambiguous or missing SHA roots', () => {
  const checkoutDep = makeDep({
    key: 'actions/checkout@v4',
    owner: 'Actions',
    repository: 'Checkout',
    ref: 'v4',
    commit: `sha1-${SHA1_A}`,
  })
  const sha256Dep = makeDep({
    key: 'owner/tool@v1',
    owner: 'owner',
    repository: 'tool',
    ref: 'v1',
    commit: `sha256-${SHA256_A}`,
    ownerId: 2,
    repositoryId: 20,
  })
  const reusableDep = makeDep({
    key: 'org/shared@main',
    owner: 'org',
    repository: 'shared',
    ref: 'main',
    commit: `sha1-${SHA1_B}`,
    ownerId: 3,
    repositoryId: 30,
    uses: ['missing/transitive@v1'],
  })

  const lock = makeLock(
    [
      [
        '.github/workflows/ci.yml',
        ['actions/checkout@v4', 'owner/tool@v1', 'org/shared@main'],
      ],
    ],
    [checkoutDep, sha256Dep, reusableDep],
  )

  // Reusable workflow root is excluded from transitive action walk, and SHA1/SHA256 match case-insensitively.
  assert.deepEqual(
    checkActionsLockCoverage(lock, '.github/workflows/ci.yml', [
      `actions/checkout@${SHA1_A.toUpperCase()}`,
      `owner/tool@${SHA256_A.toUpperCase()}`,
      `org/shared/.github/workflows/deploy.yml@${SHA1_B}`,
    ]),
    {
      covered: true,
      workflow: '.github/workflows/ci.yml',
      missing: [],
    },
  )

  // Missing SHA root (and unused reusable root's transitive dependency is walked)
  assert.deepEqual(
    checkActionsLockCoverage(lock, '.github/workflows/ci.yml', [
      `actions/missing@${SHA1_A}`,
    ]),
    {
      covered: false,
      workflow: '.github/workflows/ci.yml',
      missing: [`actions/missing@${SHA1_A}`, 'missing/transitive@v1'],
    },
  )

  // Ambiguous SHA roots (same owner/repo/commit with distinct ownerId/repositoryId)
  const ambiguousLock = makeLock(
    [
      [
        '.github/workflows/ci.yml',
        ['actions/checkout@v4', 'actions/checkout@v4.1'],
      ],
    ],
    [
      makeDep({
        key: 'actions/checkout@v4',
        owner: 'actions',
        repository: 'checkout',
        ref: 'v4',
        commit: `sha1-${SHA1_A}`,
        ownerId: 1,
        repositoryId: 10,
      }),
      makeDep({
        key: 'actions/checkout@v4.1',
        owner: 'actions',
        repository: 'checkout',
        ref: 'v4.1',
        commit: `sha1-${SHA1_A}`,
        ownerId: 2,
        repositoryId: 10,
      }),
    ],
  )
  assert.deepEqual(
    checkActionsLockCoverage(ambiguousLock, '.github/workflows/ci.yml', [
      `actions/checkout@${SHA1_A}`,
    ]),
    {
      covered: false,
      workflow: '.github/workflows/ci.yml',
      missing: [],
      error: `ambiguous lock entries match actions/checkout@${SHA1_A}`,
    },
  )
})

test('checkActionsLockCoverage verifies tag roots, reusable tag roots, diamond graphs, and missing transitive deps', () => {
  const sharedChild = makeDep({
    key: 'org/shared@v1',
    owner: 'org',
    repository: 'shared',
    ref: 'v1',
  })
  const rootA = makeDep({
    key: 'org/a@v1',
    owner: 'org',
    repository: 'a',
    ref: 'v1',
    uses: ['org/shared@v1'],
  })
  const rootB = makeDep({
    key: 'org/b@v1',
    owner: 'org',
    repository: 'b',
    ref: 'v1',
    uses: ['org/shared@v1', 'org/missing-child@v2'],
  })
  const reusableTag = makeDep({
    key: 'org/reusable@v1',
    owner: 'org',
    repository: 'reusable',
    ref: 'v1',
    uses: ['org/ignored-transitive@v1'],
  })

  const lock = makeLock(
    [
      [
        '.github/workflows/ci.yml',
        ['org/a@v1', 'org/b@v1', 'org/reusable@v1', 'org/missing-root@v1'],
      ],
    ],
    [sharedChild, rootA, rootB, reusableTag],
  )

  const result = checkActionsLockCoverage(lock, '.github/workflows/ci.yml', [
    'org/a@v1',
    'org/b@v1',
    'org/reusable/.github/workflows/call.yml@v1',
    'org/not-in-roots@v3',
  ])
  assert.deepEqual(result, {
    covered: false,
    workflow: '.github/workflows/ci.yml',
    missing: [
      'org/missing-child@v2',
      'org/missing-root@v1',
      'org/not-in-roots@v3',
    ],
  })
})
