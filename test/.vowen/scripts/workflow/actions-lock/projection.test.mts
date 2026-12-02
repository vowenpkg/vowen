import assert from 'node:assert/strict'
import test from 'node:test'

import { projectWorkflowSources } from '../../../../../.vowen/scripts/workflow/actions-lock/projection.mts'
import { parseActionReference } from '../../../../../.vowen/scripts/workflow/actions-lock/refs.mts'
import type { WorkflowSource } from '../../../../../.vowen/scripts/workflow/actions-lock/sources.mts'
import type {
  ActionsLock,
  ActionsLockDependency,
  ActionsReference,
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

function makeSource(
  raw: string,
  overrides: Partial<WorkflowSource> = {},
): WorkflowSource {
  return {
    workflowPath: '.github/workflows/ci.yml',
    sourcePath: '.github/workflows/ci.yml',
    role: 'step',
    raw,
    reference: parseActionReference(raw),
    ...overrides,
  }
}

test('projectWorkflowSources throws when target workflow is not onboarded', () => {
  const lock = makeLock([], [])
  assert.throws(
    () => projectWorkflowSources(lock, '.github/workflows/ci.yml', []),
    /workflow is not onboarded in actions\.lock: \.github\/workflows\/ci\.yml/,
  )
})

test('projectWorkflowSources passes through local-reusable-workflow and same-repository sources', () => {
  const lock = makeLock([['.github/workflows/ci.yml', []]], [])
  const projected = projectWorkflowSources(lock, '.github/workflows/ci.yml', [
    makeSource('./.github/workflows/reusable.yml', {
      role: 'reusable-workflow',
    }),
    makeSource('$/actions/build', { role: 'local-action' }),
  ])

  assert.equal(projected.length, 2)
  assert.equal(projected[0]?.commit, undefined)
  assert.equal(projected[0]?.error, undefined)
  assert.equal(projected[1]?.commit, undefined)
  assert.equal(projected[1]?.error, undefined)
})

test('projectWorkflowSources reports errors for unprojectable and invalid references', () => {
  const lock = makeLock([['.github/workflows/ci.yml', []]], [])
  const noReasonInvalid: ActionsReference = {
    raw: 'broken',
    kind: 'invalid',
  }
  const projected = projectWorkflowSources(lock, '.github/workflows/ci.yml', [
    makeSource('docker://alpine:3.18'),
    makeSource('${{ inputs.action }}'),
    makeSource('./local-action'),
    makeSource('invalid-ref'),
    makeSource('broken', { reference: noReasonInvalid }),
  ])

  assert.equal(
    projected[0]?.error,
    'reference cannot be projected: docker://alpine:3.18',
  )
  assert.equal(
    projected[1]?.error,
    'reference cannot be projected: ${{ inputs.action }}',
  )
  assert.equal(
    projected[2]?.error,
    'reference cannot be projected: ./local-action',
  )
  assert.match(projected[3]?.error ?? '', /external reference must include/)
  assert.equal(projected[4]?.error, 'invalid action reference')
})

test('projectWorkflowSources handles unonboarded source workflowPath with SHA1, SHA256, and non-commit refs', () => {
  const lock = makeLock([['.github/workflows/ci.yml', []]], [])
  const projected = projectWorkflowSources(lock, '.github/workflows/ci.yml', [
    makeSource(`actions/checkout@${SHA1_A.toUpperCase()}`, {
      workflowPath: '.github/workflows/other.yml',
      sourcePath: '.github/workflows/other.yml',
    }),
    makeSource(`owner/tool@${SHA256_A.toUpperCase()}`, {
      workflowPath: '.github/workflows/other.yml',
      sourcePath: '.github/workflows/other.yml',
    }),
    makeSource('actions/checkout@v4', {
      workflowPath: '.github/workflows/other.yml',
      sourcePath: '.github/workflows/other.yml',
    }),
  ])

  assert.equal(projected[0]?.commit, `sha1-${SHA1_A}`)
  assert.equal(projected[0]?.error, undefined)
  assert.equal(projected[1]?.commit, `sha256-${SHA256_A}`)
  assert.equal(projected[1]?.error, undefined)
  assert.equal(projected[2]?.commit, undefined)
  assert.equal(
    projected[2]?.error,
    'unonboarded workflow reference must use a full commit digest: .github/workflows/other.yml: actions/checkout@v4',
  )
})

test('projectWorkflowSources resolves exact roots, digest matches, and reports coverage errors', () => {
  const checkoutV4 = makeDep({
    key: 'actions/checkout@v4',
    owner: 'Actions',
    repository: 'Checkout',
    ref: 'v4',
    commit: `sha1-${SHA1_A}`,
  })
  const checkoutShaMismatch = makeDep({
    key: `actions/checkout@${SHA1_B}`,
    owner: 'actions',
    repository: 'checkout',
    ref: SHA1_B,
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
  })
  const brokenTransitive = makeDep({
    key: 'broken/root@v1',
    owner: 'broken',
    repository: 'root',
    ref: 'v1',
    commit: `sha1-${SHA1_A}`,
    uses: ['broken/missing@v1'],
  })

  const lock = makeLock(
    [
      [
        '.github/workflows/ci.yml',
        [
          'actions/checkout@v4',
          `actions/checkout@${SHA1_B}`,
          'owner/tool@v1',
          'org/shared@main',
        ],
      ],
      ['.github/workflows/broken.yml', ['broken/root@v1']],
    ],
    [checkoutV4, checkoutShaMismatch, sha256Dep, reusableDep, brokenTransitive],
  )

  const projected = projectWorkflowSources(lock, '.github/workflows/ci.yml', [
    // Exact root match by tag
    makeSource('actions/checkout@v4'),
    // Exact root with SHA key whose commit mismatches (falls back to findDigestMatch)
    makeSource(`actions/checkout@${SHA1_A}`),
    // Exact root with SHA256 commit matched via findDigestMatch
    makeSource(`owner/tool@${SHA256_A}`),
    // Reusable workflow matched via findDigestMatch
    makeSource(`org/shared/.github/workflows/deploy.yml@${SHA1_B}`, {
      role: 'reusable-workflow',
    }),
  ])
  const [brokenProjected] = projectWorkflowSources(
    lock,
    '.github/workflows/broken.yml',
    [
      // Coverage missing transitive dependency error (coverage.error undefined, coverage.missing non-empty)
      makeSource('broken/root@v1', {
        workflowPath: '.github/workflows/broken.yml',
        sourcePath: '.github/workflows/broken.yml',
      }),
    ],
  )

  assert.equal(projected[0]?.key, 'actions/checkout@v4')
  assert.equal(projected[0]?.commit, `sha1-${SHA1_A}`)
  assert.equal(projected[0]?.error, undefined)

  assert.equal(projected[1]?.commit, `sha1-${SHA1_A}`)
  assert.equal(projected[1]?.error, undefined)

  assert.equal(projected[2]?.key, 'owner/tool@v1')
  assert.equal(projected[2]?.commit, `sha256-${SHA256_A}`)

  assert.equal(projected[3]?.key, 'org/shared@main')
  assert.equal(projected[3]?.commit, `sha1-${SHA1_B}`)

  assert.equal(brokenProjected?.commit, undefined)
  assert.equal(
    brokenProjected?.error,
    'workflow lock does not cover broken/root@v1',
  )
})

test('projectWorkflowSources reports ambiguous coverage errors', () => {
  const lock = makeLock(
    [
      [
        '.github/workflows/ci.yml',
        ['actions/checkout@v4', 'actions/checkout@v4-dup'],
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
        key: 'actions/checkout@v4-dup',
        owner: 'actions',
        repository: 'checkout',
        ref: 'v4-dup',
        commit: `sha1-${SHA1_A}`,
        ownerId: 2,
        repositoryId: 20,
      }),
    ],
  )

  const [res] = projectWorkflowSources(lock, '.github/workflows/ci.yml', [
    makeSource(`actions/checkout@${SHA1_A}`),
  ])
  assert.equal(res?.commit, undefined)
  assert.equal(
    res?.error,
    `ambiguous lock entries match actions/checkout@${SHA1_A}`,
  )
})

test('projectWorkflowSources covers fallback resolution branches in resolveWorkflowKey', () => {
  const rootA = makeDep({
    key: 'org/root@v1',
    owner: 'org',
    repository: 'root',
    ref: 'v1',
    commit: `sha1-${SHA1_A}`,
    uses: ['org/mid@v1', 'org/missing-dep@v1'],
  })
  const mid = makeDep({
    key: 'org/mid@v1',
    owner: 'org',
    repository: 'mid',
    ref: 'v1',
    commit: `sha1-${SHA1_A}`,
    uses: ['org/leaf@v1'],
  })
  const leaf = makeDep({
    key: 'org/leaf@v1',
    owner: 'org',
    repository: 'leaf',
    ref: 'v1',
    commit: `sha1-${SHA1_B}`,
    uses: ['org/mid@v1'],
  })
  const rootDup1 = makeDep({
    key: 'dup/one@v1',
    owner: 'dup',
    repository: 'action',
    ref: 'v1',
    commit: `sha1-${SHA1_A}`,
  })
  const rootDup2 = makeDep({
    key: 'dup/two@v1',
    owner: 'dup',
    repository: 'action',
    ref: 'v1',
    commit: `sha1-${SHA1_A}`,
  })
  const shaMismatchKey = makeDep({
    key: `org/mismatch@${SHA1_B}`,
    owner: 'org',
    repository: 'mismatch',
    ref: SHA1_B,
    commit: `sha1-${SHA1_A}`,
  })
  const shaMismatchOwnerRepo = makeDep({
    key: `org/other@${SHA1_A}`,
    owner: 'org',
    repository: 'other',
    ref: SHA1_A,
    commit: `sha1-${SHA1_A}`,
  })

  // Construct lock where org/root@v1 does NOT list missing-dep during coverage? Wait:
  // coverage walks roots in lock.workflows! So for coverage to pass on org/root@v1,
  // we use separate workflows or keep missing-dep out of the tested workflow's roots.
  const lock = makeLock(
    [
      [
        '.github/workflows/ci.yml',
        [
          'org/root@v1',
          'dup/one@v1',
          'dup/two@v1',
          `org/mismatch@${SHA1_B}`,
          `org/other@${SHA1_A}`,
        ],
      ],
    ],
    [
      rootA,
      mid,
      leaf,
      makeDep({
        key: 'org/missing-dep@v1',
        owner: 'org',
        repository: 'missing-dep',
        ref: 'v1',
      }),
      rootDup1,
      rootDup2,
      shaMismatchKey,
      shaMismatchOwnerRepo,
    ],
  )

  // Now simulate a lock where org/missing-dep@v1 is deleted AFTER coverage? No, just omit org/missing-dep@v1?
  // Wait: if org/missing-dep@v1 is absent from lock.dependencies, coverage fails for ci.yml.
  // So test missing-dep inside a separate call where coverage passes? Coverage walks all roots for that workflow!
  // We can test findReachableKey directly through projectWorkflowSources with a clean workflow first:
  const projected = projectWorkflowSources(lock, '.github/workflows/ci.yml', [
    // 1. Direct match via matchingDirectKeys (candidateKeys.length === 1) when key differs
    makeSource('org/root@v1', {
      reference: {
        raw: 'org/root@v1',
        kind: 'external-action',
        key: 'nonexistent/key@v1',
        owner: 'org',
        repository: 'root',
        ref: 'v1',
      },
    }),
    // 2. Ambiguous direct match (candidateKeys.length > 1)
    makeSource('dup/one@v1', {
      reference: {
        raw: 'dup/one@v1',
        kind: 'external-action',
        key: 'dup/action@v1',
        owner: 'dup',
        repository: 'action',
        ref: 'v1',
      },
    }),
    // 3. Reachable key via findReachableKey (with cycle between mid and leaf)
    makeSource('org/root@v1', {
      reference: {
        raw: 'org/leaf@v1',
        kind: 'external-action',
        key: 'org/leaf/sub@v1',
        owner: 'org',
        repository: 'leaf',
        ref: 'v1',
      },
    }),
    // 4. Reachable key not found (exercises visited deduplication in findReachableKey)
    makeSource('org/root@v1', {
      reference: {
        raw: 'org/absent@v1',
        kind: 'external-action',
        key: 'org/absent/sub@v1',
        owner: 'org',
        repository: 'absent',
        ref: 'v1',
      },
    }),
    // 5. Missing owner/repository/ref in reference
    makeSource('org/root@v1', {
      reference: {
        raw: 'org/root@v1',
        kind: 'external-action',
        ref: 'v1',
      },
    }),
    // 6. Full commit ref without owner/repository (hits findDigestMatch early return)
    makeSource(`org/other@${SHA1_A}`, {
      reference: {
        raw: `org/other@${SHA1_A}`,
        kind: 'external-action',
        ref: SHA1_A,
      },
    }),
    // 7. Exact root found with non-matching SHA and no matching digest in roots
    makeSource(`org/other@${SHA1_A}`, {
      reference: {
        raw: `org/mismatch@${SHA1_B}`,
        kind: 'external-action',
        key: `org/mismatch@${SHA1_B}`,
        owner: 'org',
        repository: 'mismatch',
        ref: SHA1_B,
      },
    }),
  ])

  assert.equal(projected[0]?.key, 'org/root@v1')
  assert.equal(projected[0]?.error, undefined)

  assert.equal(projected[1]?.error, 'workflow lock does not cover dup/one@v1')

  assert.equal(projected[2]?.key, 'org/leaf@v1')
  assert.equal(projected[2]?.commit, `sha1-${SHA1_B}`)

  assert.equal(projected[3]?.error, 'workflow lock does not cover org/root@v1')
  assert.equal(projected[4]?.error, 'workflow lock does not cover org/root@v1')
  assert.equal(
    projected[5]?.error,
    `workflow lock does not cover org/other@${SHA1_A}`,
  )
  assert.equal(
    projected[6]?.error,
    `workflow lock does not cover org/other@${SHA1_A}`,
  )
})

test('projectWorkflowSources skips missing dependency entries in findReachableKey', () => {
  const lock = makeLock(
    [['.github/workflows/reusable.yml', ['org/reusable@v1']]],
    [
      makeDep({
        key: 'org/reusable@v1',
        owner: 'org',
        repository: 'reusable',
        ref: 'v1',
        commit: `sha1-${SHA1_A}`,
        uses: ['org/missing-child@v1'],
      }),
    ],
  )

  const [reusableResult] = projectWorkflowSources(
    lock,
    '.github/workflows/reusable.yml',
    [
      makeSource('org/reusable/.github/workflows/call.yml@v1', {
        workflowPath: '.github/workflows/reusable.yml',
        sourcePath: '.github/workflows/reusable.yml',
        role: 'reusable-workflow',
        reference: {
          raw: 'org/reusable/.github/workflows/call.yml@v1',
          kind: 'reusable-workflow',
          key: 'org/nonexistent@v1',
          owner: 'org',
          repository: 'absent',
          ref: 'v1',
        },
      }),
    ],
  )
  assert.equal(
    reusableResult?.error,
    'workflow lock does not cover org/reusable/.github/workflows/call.yml@v1',
  )
})
