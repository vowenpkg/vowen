import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  ActionsLockBlob,
  ActionsLockBlobReader,
  ActionsLockBlobRequest,
} from '../../../../../.vowen/scripts/workflow/actions-lock/github.mts'
import { parseActionReference } from '../../../../../.vowen/scripts/workflow/actions-lock/refs.mts'
import { verifyActionsLockRemoteCompositeGraph } from '../../../../../.vowen/scripts/workflow/actions-lock/remote-graph.mts'
import type { RemoteActionsLockManifestSource } from '../../../../../.vowen/scripts/workflow/actions-lock/remote-graph.mts'
import type {
  ActionsLock,
  ActionsLockDependency,
} from '../../../../../.vowen/scripts/workflow/actions-lock/types.mts'

const sha1A = 'a'.repeat(40)
const sha1B = 'b'.repeat(40)
const sha256C = 'c'.repeat(64)

function makeDep(
  overrides: Partial<ActionsLockDependency> = {},
): ActionsLockDependency {
  const owner = overrides.owner ?? 'actions'
  const repository = overrides.repository ?? 'checkout'
  const ref = overrides.ref ?? 'v4'
  return {
    key:
      overrides.key ??
      `${owner.toLowerCase()}/${repository.toLowerCase()}@${ref}`,
    owner,
    repository,
    ref,
    commit: overrides.commit ?? `sha1-${sha1A}`,
    hostname: overrides.hostname ?? 'github.com',
    ownerId: overrides.ownerId ?? 1,
    repositoryId: overrides.repositoryId ?? 100,
    uses: overrides.uses ?? [],
  }
}

function makeLock(
  deps: readonly ActionsLockDependency[],
  keyOverride?: (dep: ActionsLockDependency) => string,
): ActionsLock {
  const map = new Map<string, ActionsLockDependency>()
  for (const dep of deps) {
    map.set(keyOverride ? keyOverride(dep) : dep.key, dep)
  }
  return {
    version: 'v0.0.3',
    workflows: new Map(),
    dependencies: map,
  }
}

function makeSource(
  raw: string,
  workflowPath = '.github/workflows/ci.yml',
): RemoteActionsLockManifestSource {
  return {
    workflowPath,
    source: {
      workflowPath,
      sourcePath: workflowPath,
      role: 'step',
      raw,
      reference: parseActionReference(raw),
    },
  }
}

function blob(text: string): ActionsLockBlob {
  return {
    oid: 'oid',
    byteSize: Buffer.byteLength(text, 'utf8'),
    isBinary: false,
    isTruncated: false,
    text,
  }
}

function makeReader(
  files: Record<string, string | undefined>,
): ActionsLockBlobReader {
  return {
    readBlobs: async (requests: readonly ActionsLockBlobRequest[]) =>
      requests.map(request => {
        const text =
          files[
            `${request.owner}/${request.repository}@${request.commit}:${request.path}`
          ]
        return text === undefined ? undefined : blob(text)
      }),
  }
}

test('verifyActionsLockRemoteCompositeGraph verifies composite actions, .yaml fallback, same-repo subpaths, and SHA pins', async () => {
  const depA = makeDep({
    owner: 'OrgA',
    repository: 'Composite',
    ref: 'v1',
    commit: `sha1-${sha1A}`,
    repositoryId: 101,
    uses: ['orgb/leaf@v2'],
  })
  const depB = makeDep({
    owner: 'OrgB',
    repository: 'Leaf',
    ref: 'v2',
    commit: `sha256-${sha256C}`,
    repositoryId: 102,
    uses: [],
  })

  const lock = makeLock([depA, depB])
  const reader = makeReader({
    [`OrgA/Composite@${sha1A}:action.yaml`]: [
      'name: Composite',
      'runs:',
      '  using: composite',
      '  steps:',
      '    - uses: $/sub',
      '    - uses: docker://alpine:3.20',
      '    - uses: OrgB/Leaf/nested@' + sha256C.toUpperCase(),
    ].join('\n'),
    [`OrgA/Composite@${sha1A}:sub/action.yml`]: [
      'name: Sub',
      'runs:',
      '  using: node20',
      '  main: index.js',
    ].join('\n'),
    [`OrgB/Leaf@${sha256C}:nested/action.yml`]: [
      'name: Leaf',
      'runs:',
      '  using: node20',
      '  main: index.js',
    ].join('\n'),
  })

  const errors = await verifyActionsLockRemoteCompositeGraph({
    lock,
    sources: [
      makeSource('./local-action'),
      makeSource('docker://alpine:3.20'),
      makeSource('OrgA/Composite@v1'),
      // Duplicate visit should be deduplicated via visitedManifests
      makeSource(`OrgA/Composite@${sha1A}`),
    ],
    reader,
    compareExtraEdges: true,
  })

  assert.deepEqual(errors, [])
})

test('verifyActionsLockRemoteCompositeGraph reports missing dependencies, ambiguous SHAs, missing/invalid manifests, and invalid nested uses', async () => {
  const depRoot = makeDep({
    owner: 'org',
    repository: 'root',
    ref: 'v1',
    commit: sha1A, // commit without algorithm prefix
    repositoryId: 201,
    uses: ['org/unused@v1'],
  })
  const depDup1 = makeDep({
    owner: 'dup',
    repository: 'repo',
    ref: 'v1',
    commit: `sha1-${sha1B}`,
    repositoryId: 202,
  })
  const depDup2 = makeDep({
    owner: 'dup',
    repository: 'repo',
    ref: 'v2',
    commit: `sha1-${sha1B}`,
    repositoryId: 202,
  })
  const depBadYaml = makeDep({
    owner: 'org',
    repository: 'badyaml',
    ref: 'v1',
    commit: `sha1-${sha1A}`,
    repositoryId: 203,
  })
  const depMissingFile = makeDep({
    owner: 'org',
    repository: 'missingfile',
    ref: 'v1',
    commit: `sha1-${sha1A}`,
    repositoryId: 204,
  })
  const depMissingSubdirFile = makeDep({
    owner: 'org',
    repository: 'missingsub',
    ref: 'v1',
    commit: `sha1-${sha1A}`,
    repositoryId: 205,
  })
  const depPresent = makeDep({
    owner: 'org',
    repository: 'present',
    ref: 'v1',
    commit: `sha1-${sha1A}`,
    repositoryId: 206,
  })

  const lock = makeLock([
    depRoot,
    depDup1,
    depDup2,
    depBadYaml,
    depMissingFile,
    depMissingSubdirFile,
    depPresent,
  ])

  const reader = makeReader({
    [`org/root@${sha1A}:action.yml`]: [
      'name: Root',
      'runs:',
      '  using: composite',
      '  steps:',
      '    - uses: "$/"',
      '    - uses: "${{ inputs.a }}"',
      '    - uses: "./local"',
      '    - uses: "other/repo/.github/workflows/ci.yml@v1"',
      '    - uses: "org/notlocked@v1"',
      '    - uses: "org/present@v1"',
      '    - uses: "org/present/custom.yaml@v1"',
    ].join('\n'),
    [`org/present@${sha1A}:action.yml`]:
      'runs:\n  using: node20\n  main: index.js\n',
    [`org/present@${sha1A}:custom.yaml`]:
      'runs:\n  using: node20\n  main: index.js\n',
    [`org/badyaml@${sha1A}:action.yml`]: 'runs: [unclosed',
  })

  const errors = await verifyActionsLockRemoteCompositeGraph({
    lock,
    sources: [
      makeSource('org/root@v1'),
      makeSource(`dup/repo@${sha1B}`),
      makeSource('org/not-in-lock@v1'),
      makeSource('org/badyaml@v1'),
      makeSource('org/missingfile@v1'),
      makeSource('org/missingsub/sub/dir@v1'),
    ],
    reader,
    compareExtraEdges: true,
  })

  assert.deepEqual(errors, [
    `.github/workflows/ci.yml: dup/repo@${sha1B}: no matching actions.lock dependency`,
    '.github/workflows/ci.yml: org/not-in-lock@v1: no matching actions.lock dependency',
    'org/badyaml@v1:action.yml: invalid workflow YAML action.yml: Flow sequence in block collection must be sufficiently indented and end with a ] at line 1, column 16:\n\nruns: [unclosed\n               ^\n',
    'org/missingfile@v1:.: action.yml or action.yaml is missing at the locked commit',
    'org/missingsub@v1:sub/dir: action.yml or action.yaml is missing at the locked commit',
    'org/root@v1: actions.lock is missing transitive edge org/present@v1',
    'org/root@v1: actions.lock lists unused transitive edge org/unused@v1',
    'org/root@v1:action.yml: invalid nested use "$/": same-repository reference must name a path and must not have a ref',
    'org/root@v1:action.yml: nested use "${{ inputs.a }}" cannot be resolved in a pinned action graph',
    'org/root@v1:action.yml: nested use "./local" cannot be resolved in a pinned action graph',
    'org/root@v1:action.yml: nested use "org/notlocked@v1" has no actions.lock dependency',
    'org/root@v1:action.yml: nested use "other/repo/.github/workflows/ci.yml@v1" is not an action reference',
  ])
})

test('verifyActionsLockRemoteCompositeGraph skips extra edge comparison when compareExtraEdges is false', async () => {
  const dep = makeDep({
    owner: 'org',
    repository: 'root',
    ref: 'v1',
    commit: `sha1-${sha1A}`,
    repositoryId: 301,
    uses: ['org/unused@v1'],
  })
  const lock = makeLock([dep])
  const reader = makeReader({
    [`org/root@${sha1A}:action.yml`]:
      'runs:\n  using: node20\n  main: index.js\n',
  })

  const errors = await verifyActionsLockRemoteCompositeGraph({
    lock,
    sources: [makeSource('org/root@v1')],
    reader,
    compareExtraEdges: false,
  })
  assert.deepEqual(errors, [])
})

test('verifyActionsLockRemoteCompositeGraph handles mismatched lock map key in compareObservedActionEdges', async () => {
  const dep = makeDep({
    owner: 'org',
    repository: 'root',
    ref: 'v1',
    commit: `sha1-${sha1A}`,
    repositoryId: 302,
    uses: ['org/unused@v1'],
  })
  const lock = makeLock([dep], () => 'different/key@v1')
  const reader = makeReader({
    [`org/root@${sha1A}:action.yml`]:
      'runs:\n  using: node20\n  main: index.js\n',
  })

  const errors = await verifyActionsLockRemoteCompositeGraph({
    lock,
    sources: [makeSource(`org/root@${sha1A}`)],
    reader,
    compareExtraEdges: true,
  })
  assert.deepEqual(errors, [])
})

test('verifyActionsLockRemoteCompositeGraph enforces depth limit and batch deduplication', async () => {
  const deps: ActionsLockDependency[] = []
  const files: Record<string, string> = {}
  for (let depth = 0; depth <= 11; depth += 1) {
    const dep = makeDep({
      owner: 'org',
      repository: `d${depth}`,
      ref: 'v1',
      commit: `sha1-${sha1A}`,
      repositoryId: 400 + depth,
      uses: depth < 11 ? [`org/d${depth + 1}@v1`] : [],
    })
    deps.push(dep)
    files[`org/d${depth}@${sha1A}:action.yml`] =
      depth < 11
        ? `runs:\n  using: composite\n  steps:\n    - uses: org/d${depth + 1}@v1\n`
        : 'runs:\n  using: node20\n  main: index.js\n'
  }

  const errors = await verifyActionsLockRemoteCompositeGraph({
    lock: makeLock(deps),
    sources: [makeSource('org/d0@v1')],
    reader: makeReader(files),
    compareExtraEdges: true,
  })

  assert.deepEqual(errors, [
    'org/d11@v1: transitive action graph exceeds the 10-level limit',
    // d10's verified edge to d11 is still recorded in actualEdges before d11 is rejected at depth 11
  ])
})

test('verifyActionsLockRemoteCompositeGraph rejects incomplete reader batches on primary and fallback reads', async () => {
  const dep = makeDep({
    owner: 'org',
    repository: 'root',
    ref: 'v1',
    commit: `sha1-${sha1A}`,
    repositoryId: 501,
  })
  const lock = makeLock([dep])

  await assert.rejects(
    verifyActionsLockRemoteCompositeGraph({
      lock,
      sources: [makeSource('org/root@v1')],
      reader: { readBlobs: async () => [] },
      compareExtraEdges: false,
    }),
    /GitHub manifest reader returned an incomplete batch/,
  )

  let callCount = 0
  await assert.rejects(
    verifyActionsLockRemoteCompositeGraph({
      lock,
      sources: [makeSource('org/root@v1')],
      reader: {
        readBlobs: async requests => {
          callCount += 1
          return callCount === 1 ? requests.map(() => undefined) : []
        },
      },
      compareExtraEdges: false,
    }),
    /GitHub manifest reader returned an incomplete batch/,
  )
})

test('verifyActionsLockRemoteCompositeGraph enforces the 10000-manifest graph limit', async () => {
  const dep = makeDep({
    owner: 'org',
    repository: 'many',
    ref: 'v1',
    commit: `sha1-${sha1A}`,
    repositoryId: 601,
  })
  const lock = makeLock([dep])
  const sources: RemoteActionsLockManifestSource[] = []
  for (let i = 0; i <= 10_000; i += 1) {
    sources.push(makeSource(`org/many/sub-${i}@v1`))
  }
  const nodeManifest = blob('runs:\n  using: node20\n  main: index.js\n')

  await assert.rejects(
    verifyActionsLockRemoteCompositeGraph({
      lock,
      sources,
      reader: {
        readBlobs: async requests => requests.map(() => nodeManifest),
      },
      compareExtraEdges: false,
    }),
    /remote actions\.lock graph exceeds the 10000-manifest limit/,
  )
})
