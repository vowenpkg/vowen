import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'
import type { ActionsLockDependency } from '../../../../../.vowen/scripts/workflow/actions-lock/types.mts'
import type {
  ActionsLockGitHubPinState,
  ActionsLockGitHubReader,
} from '../../../../../.vowen/scripts/workflow/actions-lock/verification.mts'

interface FetchCall {
  url: string
  options: Record<string, unknown> | undefined
}

interface VerificationMockState {
  failLogs: string[]
  fetchCalls: FetchCall[]
  fetchHandler: (
    url: string,
    options: Record<string, unknown> | undefined,
  ) => Promise<unknown>
  scriptArgs: string[]
  successLogs: string[]
}

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-actions-lock-verify-cmd-'),
)
const tempRepoRoot = path.join(tempRoot, 'repo')
mkdirSync(tempRepoRoot, { recursive: true })
spawnSync('git', ['init', '-q'], { cwd: tempRepoRoot })

const MOCK_KEY = Symbol.for('vowen.test.actionsLockVerificationMocks')
const mockState: VerificationMockState = {
  failLogs: [],
  fetchCalls: [],
  fetchHandler: async () => ({ data: {} }),
  scriptArgs: [],
  successLogs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:alv-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = ${JSON.stringify(tempRepoRoot)}`,
      }
    }
    if (url === 'mock:alv-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.actionsLockVerificationMocks')]
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
          export function getScriptLogger() {
            return {
              fail(message) {
                state.failLogs.push(message)
              },
              success(message) {
                state.successLogs.push(message)
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:alv-github-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.actionsLockVerificationMocks')]
          export async function fetchGitHub(url, options) {
            state.fetchCalls.push({ url, options })
            return state.fetchHandler(url, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/workflow/actions-lock/verification.mts',
      )
    ) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:alv-paths' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:alv-script-output' }
      }
      if (specifier === '../../github/request.mts') {
        return { shortCircuit: true, url: 'mock:alv-github-request' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  createActionsLockGitHubReader,
  verifyActionsLock,
  verifyActionsLockCommand,
  verifyActionsLockRemotePins,
} =
  await import('../../../../../.vowen/scripts/workflow/actions-lock/verification.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)

function resetMocks(): void {
  mockState.failLogs.length = 0
  mockState.fetchCalls.length = 0
  mockState.fetchHandler = async () => ({ data: {} })
  mockState.scriptArgs = []
  mockState.successLogs.length = 0
}

function makeDep(
  overrides: Partial<ActionsLockDependency> & {
    key: string
    owner: string
    repository: string
    ref: string
  },
): ActionsLockDependency {
  return {
    commit: `sha1-${SHA_A}`,
    hostname: 'github.com',
    ownerId: 100,
    repositoryId: 200,
    uses: [],
    ...overrides,
  }
}

function initTempGitRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-alv-repo-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  spawnSync('git', ['init', '-q'], { cwd: dir })
  return dir
}

function writeAndTrackFiles(
  repoRoot: string,
  files: Readonly<Record<string, string>>,
): void {
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = path.join(repoRoot, relativePath)
    mkdirSync(path.dirname(fullPath), { recursive: true })
    writeFileSync(fullPath, content)
  }
  const addResult = spawnSync('git', ['add', ...Object.keys(files)], {
    cwd: repoRoot,
  })
  assert.equal(addResult.status, 0, String(addResult.stderr))
}

function makePinState(
  overrides: Partial<ActionsLockGitHubPinState> = {},
): ActionsLockGitHubPinState {
  return {
    owner: { databaseId: 100 },
    databaseId: 200,
    commit: { oid: SHA_A },
    ...overrides,
  }
}

test('createActionsLockGitHubReader executes GraphQL pin queries and blob reads via fetchGitHub', async () => {
  resetMocks()
  mockState.fetchHandler = async url => {
    const parsed = new URL(url)
    const query = parsed.searchParams.get('query') ?? ''
    if (query.includes('Blob')) {
      return {
        data: {
          b0: {
            object: {
              __typename: 'Blob',
              oid: 'blob-oid',
              byteSize: 4,
              isBinary: false,
              isTruncated: false,
              text: 'name',
            },
          },
        },
      }
    }
    return {
      data: {
        p0: makePinState({ tag: { oid: SHA_A } }),
      },
    }
  }

  const reader = createActionsLockGitHubReader('token-123')
  const queryResult = await reader.query('query($a: String!) { p0 }', {
    a: 'val',
  })
  assert.equal(queryResult.data?.p0?.databaseId, 200)

  const blobs = await reader.readBlobs!([
    {
      owner: 'actions',
      repository: 'checkout',
      commit: SHA_A,
      path: 'action.yml',
    },
  ])
  assert.equal(blobs.length, 1)
  assert.equal(blobs[0]?.text, 'name')
  assert.equal(mockState.fetchCalls.length, 2)
  for (const call of mockState.fetchCalls) {
    assert.ok(call.url.startsWith('https://api.github.com/graphql?'))
    assert.deepEqual(call.options, { token: 'token-123' })
  }
})

test('verifyActionsLockRemotePins batches queries, propagates GraphQL errors, and checks all pin states', async () => {
  const deps: ActionsLockDependency[] = Array.from({ length: 41 }, (_, index) =>
    makeDep({
      key: `org/repo-${index}@v1.0.${index}`,
      owner: 'org',
      repository: `repo-${index}`,
      ref: `v1.0.${index}`,
      ownerId: 100,
      repositoryId: 200 + index,
    }),
  )

  const batchQueries: Array<{
    query: string
    variables: Record<string, string>
  }> = []
  const batchReader: ActionsLockGitHubReader = {
    async query(query, variables) {
      batchQueries.push({ query, variables })
      const data: Record<string, ActionsLockGitHubPinState | null> = {}
      const count = batchQueries.length === 1 ? 40 : 1
      const offset = batchQueries.length === 1 ? 0 : 40
      for (let i = 0; i < count; i += 1) {
        data[`p${i}`] = makePinState({
          repositoryId: undefined,
          databaseId: 200 + offset + i,
          tag: { oid: SHA_A },
        } as Partial<ActionsLockGitHubPinState> as ActionsLockGitHubPinState)
      }
      return { data }
    },
  }

  const batchErrors = await verifyActionsLockRemotePins({
    dependencies: deps,
    reader: batchReader,
  })
  assert.deepEqual(batchErrors, [])
  assert.equal(batchQueries.length, 2)
  assert.match(batchQueries[0]!.query, /p39: repository/)
  assert.match(batchQueries[1]!.query, /p0: repository/)

  await assert.rejects(
    verifyActionsLockRemotePins({
      dependencies: [deps[0]!],
      reader: {
        async query() {
          return {
            errors: [{ message: 'rate limited' }, { message: 'bad token' }],
          }
        },
      },
    }),
    /rate limited; bad token/,
  )

  const pinCaseDeps: ActionsLockDependency[] = [
    makeDep({
      key: 'a/missing@v1.0.0',
      owner: 'a',
      repository: 'missing',
      ref: 'v1.0.0',
    }),
    makeDep({
      key: 'a/owner-changed@v1.0.0',
      owner: 'a',
      repository: 'owner-changed',
      ref: 'v1.0.0',
    }),
    makeDep({
      key: 'a/repo-changed@v1.0.0',
      owner: 'a',
      repository: 'repo-changed',
      ref: 'v1.0.0',
    }),
    makeDep({
      key: 'a/commit-gone@v1.0.0',
      owner: 'a',
      repository: 'commit-gone',
      ref: 'v1.0.0',
      commit: SHA_A,
    }),
    makeDep({
      key: 'a/tag-moved@v1.0.0',
      owner: 'a',
      repository: 'tag-moved',
      ref: 'v1.0.0',
    }),
    makeDep({
      key: 'a/tag-ok@1.2.3',
      owner: 'a',
      repository: 'tag-ok',
      ref: '1.2.3',
    }),
    makeDep({
      key: `a/sha-ok@${SHA_A}`,
      owner: 'a',
      repository: 'sha-ok',
      ref: SHA_A,
    }),
    makeDep({
      key: 'a/mutable-missing@v4',
      owner: 'a',
      repository: 'mutable-missing',
      ref: 'v4',
    }),
    makeDep({
      key: 'a/mutable-behind@v4',
      owner: 'a',
      repository: 'mutable-behind',
      ref: 'v4',
    }),
    makeDep({
      key: 'a/mutable-identical@main',
      owner: 'a',
      repository: 'mutable-identical',
      ref: 'main',
    }),
    makeDep({
      key: 'a/mutable-diverged@main',
      owner: 'a',
      repository: 'mutable-diverged',
      ref: 'main',
    }),
  ]

  const pinStates: Record<string, ActionsLockGitHubPinState | null> = {
    p0: null,
    p1: makePinState({ owner: { databaseId: 999 } }),
    p2: makePinState({ databaseId: 999 }),
    p3: makePinState({ commit: { oid: SHA_B } }),
    p4: makePinState({ tag: { oid: SHA_B } }),
    p5: makePinState({ tag: { oid: SHA_A.toUpperCase() } }),
    p6: makePinState(),
    p7: makePinState({ head: null, tagRef: null, branchRef: null }),
    p8: makePinState({
      head: { oid: SHA_B },
      tagRef: { compare: { status: 'BEHIND' } },
    }),
    p9: makePinState({
      head: { oid: SHA_A },
      branchRef: { compare: { status: 'identical' } },
    }),
    p10: makePinState({
      head: { oid: SHA_B },
      branchRef: { compare: { status: 'DIVERGED' } },
    }),
  }

  const pinErrors = await verifyActionsLockRemotePins({
    dependencies: pinCaseDeps,
    reader: {
      async query() {
        return { data: pinStates }
      },
    },
  })

  assert.deepEqual(pinErrors, [
    'a/missing@v1.0.0: repository is missing or not visible',
    'a/owner-changed@v1.0.0: owner identity changed',
    'a/repo-changed@v1.0.0: repository identity changed',
    'a/commit-gone@v1.0.0: locked commit is no longer available',
    'a/tag-moved@v1.0.0: immutable tag no longer points to the locked commit',
    'a/mutable-missing@v4: mutable ref is missing or could not be checked',
    'a/mutable-diverged@main: locked commit is no longer in the mutable ref history',
  ])
})

test('verifyActionsLock validates preconditions and runs local and remote verification', async t => {
  const repoRoot = initTempGitRepo(t)

  await assert.rejects(
    verifyActionsLock({
      mode: 'ci:local',
      repositoryRoot: repoRoot,
    }),
    /\.github\/workflows\/actions\.lock is required for explicit lock verification/,
  )

  const lockYaml = [
    'version: v0.0.3',
    'workflows:',
    '  .github/workflows/ci.yml:',
    '    - actions/checkout@v4.2.2',
    '    - org/wrapper@v1.0.0',
    '  .github/workflows/release.yml:',
    '    - actions/checkout@v4.2.2',
    'dependencies:',
    '  actions/checkout@v4.2.2:',
    '    ref: v4.2.2',
    `    commit: sha1-${SHA_A}`,
    '    owner_id: 100',
    '    repo_id: 200',
    '  org/wrapper@v1.0.0:',
    '    ref: v1.0.0',
    `    commit: sha1-${SHA_B}`,
    '    owner_id: 101',
    '    repo_id: 201',
    '    uses:',
    '      - actions/checkout@v4.2.2',
    '',
  ].join('\n')

  const ciYaml = [
    'on: push',
    'jobs:',
    '  build:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v4.2.2',
    '      - uses: org/wrapper@v1.0.0',
    '',
  ].join('\n')

  const releaseYaml = [
    'on: push',
    'jobs:',
    '  release:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v4.2.2',
    '',
  ].join('\n')

  writeAndTrackFiles(repoRoot, {
    '.github/workflows/actions.lock': lockYaml,
    '.github/workflows/ci.yml': ciYaml,
    '.github/workflows/release.yml': releaseYaml,
  })

  await assert.rejects(
    verifyActionsLock({
      mode: 'ci:local',
      repositoryRoot: repoRoot,
      workflowPaths: ['README.md'],
    }),
    /Invalid workflow path/,
  )

  await assert.rejects(
    verifyActionsLock({
      mode: 'ci:local',
      repositoryRoot: repoRoot,
      workflowPaths: ['.github/workflows/untracked.yml'],
    }),
    /\.github\/workflows\/untracked\.yml is not a tracked workflow/,
  )

  writeAndTrackFiles(repoRoot, {
    '.github/workflows/untracked.yml': ciYaml,
  })
  await assert.rejects(
    verifyActionsLock({
      mode: 'ci:local',
      repositoryRoot: repoRoot,
      workflowPaths: ['.github/workflows/untracked.yml'],
    }),
    /\.github\/workflows\/untracked\.yml is not enrolled in actions\.lock/,
  )

  // Local failure when tracked workflow is missing from lock and has uncovered refs
  const localWithFindings = await verifyActionsLock({
    mode: 'ci:local',
    repositoryRoot: repoRoot,
    workflowPaths: ['.github/workflows/ci.yml'],
  })
  assert.equal(localWithFindings.mode, 'ci:local')
  assert.deepEqual(localWithFindings.verifiedWorkflows, [
    '.github/workflows/ci.yml',
  ])
  assert.ok(localWithFindings.errors.length > 0)

  // Enroll untracked.yml and verify ci:local succeeds with default workflowPaths
  writeAndTrackFiles(repoRoot, {
    '.github/workflows/actions.lock': [
      lockYaml.trimEnd(),
      '  .github/workflows/untracked.yml:',
      '    - actions/checkout@v4.2.2',
      '    - org/wrapper@v1.0.0',
      '',
    ]
      .join('\n')
      .replace(
        'dependencies:',
        '  .github/workflows/untracked.yml:\n    - actions/checkout@v4.2.2\n    - org/wrapper@v1.0.0\ndependencies:',
      ),
  })
  // Rewrite clean lock with all 3 tracked workflows
  writeAndTrackFiles(repoRoot, {
    '.github/workflows/actions.lock': [
      'version: v0.0.3',
      'workflows:',
      '  .github/workflows/ci.yml:',
      '    - actions/checkout@v4.2.2',
      '    - org/wrapper@v1.0.0',
      '  .github/workflows/release.yml:',
      '    - actions/checkout@v4.2.2',
      '  .github/workflows/untracked.yml:',
      '    - actions/checkout@v4.2.2',
      '    - org/wrapper@v1.0.0',
      'dependencies:',
      '  actions/checkout@v4.2.2:',
      '    ref: v4.2.2',
      `    commit: sha1-${SHA_A}`,
      '    owner_id: 100',
      '    repo_id: 200',
      '  org/wrapper@v1.0.0:',
      '    ref: v1.0.0',
      `    commit: sha1-${SHA_B}`,
      '    owner_id: 101',
      '    repo_id: 201',
      '    uses:',
      '      - actions/checkout@v4.2.2',
      '',
    ].join('\n'),
  })

  const localOk = await verifyActionsLock({
    mode: 'ci:local',
    repositoryRoot: repoRoot,
  })
  assert.deepEqual(localOk, {
    errors: [],
    mode: 'ci:local',
    verifiedWorkflows: [
      '.github/workflows/ci.yml',
      '.github/workflows/release.yml',
      '.github/workflows/untracked.yml',
    ],
  })

  // ci:remote requires reader and reader.readBlobs
  await assert.rejects(
    verifyActionsLock({
      mode: 'ci:remote',
      repositoryRoot: repoRoot,
    }),
    /Remote verification requires a GitHub reader/,
  )
  await assert.rejects(
    verifyActionsLock({
      mode: 'ci:remote',
      repositoryRoot: repoRoot,
      reader: {
        async query() {
          return { data: {} }
        },
      },
    }),
    /Remote verification requires a GitHub manifest reader/,
  )

  const remoteOk = await verifyActionsLock({
    mode: 'ci:remote',
    repositoryRoot: repoRoot,
    reader: {
      async query(_q, variables) {
        const data: Record<string, ActionsLockGitHubPinState> = {}
        for (let i = 0; `owner${i}` in variables; i += 1) {
          const owner = variables[`owner${i}`]
          data[`p${i}`] =
            owner === 'actions'
              ? makePinState({ tag: { oid: SHA_A } })
              : {
                  owner: { databaseId: 101 },
                  databaseId: 201,
                  commit: { oid: SHA_B },
                  tag: { oid: SHA_B },
                }
        }
        return { data }
      },
      async readBlobs(requests) {
        return requests.map(request => ({
          oid: SHA_C,
          byteSize: 64,
          isBinary: false,
          isTruncated: false,
          text:
            request.owner === 'org'
              ? [
                  'name: wrapper',
                  'runs:',
                  '  using: composite',
                  '  steps:',
                  '    - uses: actions/checkout@v4.2.2',
                ].join('\n')
              : [
                  'name: checkout',
                  'runs:',
                  '  using: node20',
                  '  main: dist/index.js',
                ].join('\n'),
        }))
      },
    },
  })
  assert.deepEqual(remoteOk, {
    errors: [],
    mode: 'ci:remote',
    verifiedWorkflows: [
      '.github/workflows/ci.yml',
      '.github/workflows/release.yml',
      '.github/workflows/untracked.yml',
    ],
  })

  // Subset workflow remote run with uncovered workflow error skips remote check
  writeAndTrackFiles(repoRoot, {
    '.github/workflows/ci.yml': [
      'on: push',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/setup-node@v4.1.0',
      '',
    ].join('\n'),
  })
  let remoteCalled = false
  const remoteSkippedOnLocalError = await verifyActionsLock({
    mode: 'ci:remote',
    repositoryRoot: repoRoot,
    workflowPaths: ['.github/workflows/ci.yml'],
    reader: {
      async query() {
        remoteCalled = true
        return { data: {} }
      },
      async readBlobs() {
        return []
      },
    },
  })
  assert.equal(remoteCalled, false)
  assert.ok(
    remoteSkippedOnLocalError.errors.some(err =>
      err.includes('actions/setup-node@v4.1.0'),
    ),
  )
})

test('verifyActionsLockCommand handles CLI arguments, env token, JSON output, and logger output', async t => {
  resetMocks()
  rmSync(tempRepoRoot, { force: true, recursive: true })
  mkdirSync(tempRepoRoot, { recursive: true })
  spawnSync('git', ['init', '-q'], { cwd: tempRepoRoot })

  writeAndTrackFiles(tempRepoRoot, {
    '.github/workflows/actions.lock': [
      'version: v0.0.3',
      'workflows:',
      '  .github/workflows/ci.yml:',
      '    - actions/checkout@v4.2.2',
      'dependencies:',
      '  actions/checkout@v4.2.2:',
      '    ref: v4.2.2',
      `    commit: sha1-${SHA_A}`,
      '    owner_id: 100',
      '    repo_id: 200',
      '',
    ].join('\n'),
    '.github/workflows/ci.yml': [
      'on: push',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4.2.2',
      '',
    ].join('\n'),
  })

  const stdoutChunks: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk))
    return true
  })

  await withEnv({ GH_TOKEN: undefined }, async () => {
    await assert.rejects(
      verifyActionsLockCommand('ci:remote'),
      /GH_TOKEN is required for remote actions\.lock verification/,
    )

    mockState.scriptArgs = ['--json', '.github/workflows/ci.yml']
    await verifyActionsLockCommand('ci:local')
    assert.deepEqual(JSON.parse(stdoutChunks.at(-1) ?? ''), {
      errors: [],
      mode: 'ci:local',
      verifiedWorkflows: ['.github/workflows/ci.yml'],
    })

    mockState.scriptArgs = []
    await verifyActionsLockCommand('ci:local')
    assert.equal(
      mockState.successLogs.at(-1),
      'Verified 1 workflow(s) locally.',
    )
  })

  const manifestText =
    'name: checkout\nruns:\n  using: node20\n  main: dist/index.js\n'
  mockState.fetchHandler = async url => {
    const parsed = new URL(url)
    const query = parsed.searchParams.get('query') ?? ''
    if (query.includes('Blob')) {
      return {
        data: {
          b0: {
            object: {
              __typename: 'Blob',
              oid: SHA_B,
              byteSize: Buffer.byteLength(manifestText, 'utf8'),
              isBinary: false,
              isTruncated: false,
              text: manifestText,
            },
          },
        },
      }
    }
    return {
      data: {
        p0: makePinState({ tag: { oid: SHA_A } }),
      },
    }
  }

  await withEnv({ GH_TOKEN: '  gh-token-value  ' }, async () => {
    mockState.scriptArgs = []
    await verifyActionsLockCommand('ci:remote')
    assert.equal(
      mockState.successLogs.at(-1),
      'Verified 1 workflow(s) against GitHub.',
    )
  })

  // Failing verification without --json logs failures and sets exitCode = 1
  writeAndTrackFiles(tempRepoRoot, {
    '.github/workflows/ci.yml': [
      'on: push',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/setup-node@v4.1.0',
      '',
    ].join('\n'),
  })
  const savedExitCode = process.exitCode
  try {
    process.exitCode = 0
    await withEnv({ GH_TOKEN: undefined }, async () => {
      mockState.scriptArgs = []
      await verifyActionsLockCommand('ci:local')
    })
    assert.equal(process.exitCode, 1)
    assert.ok(mockState.failLogs.length > 0)
  } finally {
    process.exitCode = savedExitCode
  }
})
