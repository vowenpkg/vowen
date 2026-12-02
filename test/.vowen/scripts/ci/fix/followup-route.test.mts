import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'

import {
  createCiFixFollowupRoute,
  decideCiFixFollowupPrReuse,
} from '../../../../../.vowen/scripts/ci/fix/followup-route.mts'
import type {
  CiFixFollowupPrObservation,
  CiFixFollowupRouteConfig,
} from '../../../../../.vowen/scripts/ci/fix/followup-route.mts'

const VALID_SHA_A = 'a'.repeat(40)
const VALID_SHA_B = 'b'.repeat(40)

function makeRouteConfig(
  overrides: Partial<CiFixFollowupRouteConfig> = {},
): CiFixFollowupRouteConfig {
  return {
    batchId: 'batch-1',
    defaultBranch: 'main',
    generation: 1,
    repository: 'vowen/vowen',
    sourceBranch: 'feat/ci-fix',
    writeRole: 'pr-branch',
    ...overrides,
  }
}

function makeObservation(
  overrides: Partial<CiFixFollowupPrObservation> = {},
): CiFixFollowupPrObservation {
  return {
    actualBase: 'feat/ci-fix',
    actualBranchSha: VALID_SHA_A,
    actualHead: 'ci-fix/followup-0123456789abcdef-1',
    actualRepository: 'vowen/vowen',
    expectedBase: 'feat/ci-fix',
    expectedBranchSha: VALID_SHA_A,
    expectedHead: 'ci-fix/followup-0123456789abcdef-1',
    humanChanged: false,
    owned: true,
    repository: 'vowen/vowen',
    status: 'open',
    ...overrides,
  }
}

test('createCiFixFollowupRoute builds a deterministic PR route for valid inputs', () => {
  const first = createCiFixFollowupRoute(makeRouteConfig())
  const second = createCiFixFollowupRoute(makeRouteConfig())
  const nextGeneration = createCiFixFollowupRoute(
    makeRouteConfig({ generation: 2 }),
  )

  assert.deepEqual(first, second)
  assert.equal(first.route, 'pr')
  assert.equal(first.base, 'feat/ci-fix')
  assert.match(first.head, /^ci-fix\/followup-[0-9a-f]{16}-1$/u)
  assert.notEqual(first.head, nextGeneration.head)
  assert.match(nextGeneration.head, /^ci-fix\/followup-[0-9a-f]{16}-2$/u)
})

test('createCiFixFollowupRoute rejects empty or control-character identities', () => {
  for (const field of [
    'repository',
    'sourceBranch',
    'defaultBranch',
    'batchId',
  ] as const) {
    assert.throws(
      () => createCiFixFollowupRoute(makeRouteConfig({ [field]: '   ' })),
      /CI follow-up route requires a nonempty/u,
    )
    assert.throws(
      () =>
        createCiFixFollowupRoute(makeRouteConfig({ [field]: 'bad\nvalue' })),
      /CI follow-up route requires a nonempty/u,
    )
    assert.throws(
      () =>
        createCiFixFollowupRoute(makeRouteConfig({ [field]: 'bad\x7fvalue' })),
      /CI follow-up route requires a nonempty/u,
    )
  }
})

test('createCiFixFollowupRoute rejects invalid generation and writeRole', () => {
  for (const generation of [0, -1, 1.5, Number.NaN]) {
    assert.throws(
      () => createCiFixFollowupRoute(makeRouteConfig({ generation })),
      /positive integer generation/u,
    )
  }

  assert.throws(
    () => createCiFixFollowupRoute(makeRouteConfig({ writeRole: 'release' })),
    /pr-branch write role/u,
  )
})

test('createCiFixFollowupRoute rejects invalid git branch names', () => {
  const invalidBranches = [
    '-leading-dash',
    'HEAD',
    '/leading-slash',
    'trailing-slash/',
    'double//slash',
    'dot..dot',
    'ref@{0}',
    'back\\slash',
    'open[bracket',
    'close]bracket',
    'has space',
    'has~tilde',
    'has^caret',
    'has:colon',
    'has?question',
    'has*star',
    '.hidden-component',
    'dir/.hidden',
    'branch.lock',
    'dir/sub.lock',
    'trailing-dot.',
  ]

  for (const bad of invalidBranches) {
    assert.throws(
      () => createCiFixFollowupRoute(makeRouteConfig({ sourceBranch: bad })),
      /valid source and default branch names/u,
    )
    assert.throws(
      () => createCiFixFollowupRoute(makeRouteConfig({ defaultBranch: bad })),
      /valid source and default branch names/u,
    )
  }
})

test('createCiFixFollowupRoute rejects invalid or self-targeting generated head branches', t => {
  t.mock.method(crypto, 'createHash', () => ({
    digest: () => '0'.repeat(64),
    update() {
      return this
    },
  }))

  assert.throws(
    () =>
      createCiFixFollowupRoute(
        makeRouteConfig({ sourceBranch: 'ci-fix/followup-0000000000000000-1' }),
      ),
    /invalid or self-targeting branch/u,
  )

  t.mock.restoreAll()
  t.mock.method(crypto, 'createHash', () => ({
    digest: () => 'bad..digest00000',
    update() {
      return this
    },
  }))

  assert.throws(
    () => createCiFixFollowupRoute(makeRouteConfig()),
    /invalid or self-targeting branch/u,
  )
})

test('decideCiFixFollowupPrReuse classifies reuse, retire, and conflict cases', () => {
  assert.equal(decideCiFixFollowupPrReuse(makeObservation()), 'reuse')

  assert.equal(
    decideCiFixFollowupPrReuse(makeObservation({ status: 'closed' })),
    'retire',
  )
  assert.equal(
    decideCiFixFollowupPrReuse(makeObservation({ status: 'merged' })),
    'retire',
  )

  const conflictCases: Array<Partial<CiFixFollowupPrObservation>> = [
    { owned: false },
    { repository: '  ' },
    { expectedBase: 'bad..base' },
    { expectedHead: 'bad head' },
    { actualBase: 'other' },
    { actualHead: 'other' },
    { actualRepository: 'other/repo' },
    { status: 'draft' as CiFixFollowupPrObservation['status'] },
    { humanChanged: true },
    { expectedBranchSha: 'not-a-sha' },
    { actualBranchSha: 'not-a-sha' },
    { actualBranchSha: VALID_SHA_B },
  ]

  for (const overrides of conflictCases) {
    assert.equal(
      decideCiFixFollowupPrReuse(makeObservation(overrides)),
      'conflict',
    )
  }
})
