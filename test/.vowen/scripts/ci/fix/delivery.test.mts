import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type {
  CiFixDeliveryConfig,
  CiFixDeliveryDeps,
} from '../../../../../.vowen/scripts/ci/fix/delivery.mts'
import type { CiFixReceipt } from '../../../../../.vowen/scripts/ci/fix/run.mts'
import type { CiRunProgress } from '../../../../../.vowen/scripts/ci/fix/wait.mts'

const SHA_PARENT = '1'.repeat(40)
const SHA_COMMIT = '2'.repeat(40)
const SHA_PENDING = '3'.repeat(40)

interface HookMockState {
  commitCalls: Array<Record<string, unknown>>
  commitResult: { changed: boolean; sha: string }
  createRefCalls: Array<Record<string, unknown>>
  listCiJobsResult: unknown[]
  listCiRunsQueue: Array<Array<Record<string, unknown>>>
  readCiRunResult: Record<string, unknown>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { code: number; stdout: string | undefined }
  updateRefCalls: Array<Record<string, unknown>>
}

const MOCK_KEY = Symbol.for('vowen.test.ciFixDeliveryMocks')
const hookState: HookMockState = {
  commitCalls: [],
  commitResult: { changed: true, sha: SHA_COMMIT },
  createRefCalls: [],
  listCiJobsResult: [],
  listCiRunsQueue: [],
  readCiRunResult: {},
  spawnHandler: () => ({ code: 0, stdout: '' }),
  updateRefCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = hookState

function resetHookState(): void {
  hookState.commitCalls = []
  hookState.commitResult = { changed: true, sha: SHA_COMMIT }
  hookState.createRefCalls = []
  hookState.listCiJobsResult = []
  hookState.listCiRunsQueue = []
  hookState.readCiRunResult = {}
  hookState.spawnHandler = () => ({ code: 0, stdout: '' })
  hookState.updateRefCalls = []
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ci-delivery-api') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixDeliveryMocks')]
          export async function listCiRunsViaApi() {
            return state.listCiRunsQueue.shift() ?? []
          }
          export async function readCiRunViaApi() {
            return state.readCiRunResult
          }
          export async function listCiJobsViaApi() {
            return state.listCiJobsResult
          }
        `,
      }
    }
    if (url === 'mock:ci-delivery-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixDeliveryMocks')]
          export async function spawn(command, args = [], options = {}) {
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:ci-delivery-commit') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixDeliveryMocks')]
          export async function commitStagedGithubChanges(input) {
            state.commitCalls.push(input)
            return state.commitResult
          }
        `,
      }
    }
    if (url === 'mock:ci-delivery-refs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixDeliveryMocks')]
          export async function createBranchRef(input) {
            state.createRefCalls.push(input)
          }
          export async function updateBranchRef(input) {
            state.updateRefCalls.push(input)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/ci/fix/delivery.mts')) {
      if (specifier === './api.mts') {
        return { shortCircuit: true, url: 'mock:ci-delivery-api' }
      }
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:ci-delivery-child-process' }
      }
      if (specifier === '../../github/commit.mts') {
        return { shortCircuit: true, url: 'mock:ci-delivery-commit' }
      }
      if (specifier === '../../lib/github-git-refs.mts') {
        return { shortCircuit: true, url: 'mock:ci-delivery-refs' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  ciFixDeliveryConfig,
  deliverCiFix,
  listCiRunsViaApi,
  readCiFixSnapshot,
  readPassingExactCiRun,
  readPendingCiFixDelivery,
  waitForExactCiRun,
} = await import('../../../../../.vowen/scripts/ci/fix/delivery.mts')

const { writeCiFixDeliveryReceipt } =
  await import('../../../../../.vowen/scripts/ci/fix/receipt.mts')

test.after(() => {
  hooks.deregister()
})

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-delivery-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function makeSnapshotId(
  entries: readonly unknown[],
  startingHead: string,
): string {
  return JSON.stringify({ entries, startingHead })
}

function makeConfig(
  overrides: Partial<CiFixDeliveryConfig> = {},
): CiFixDeliveryConfig {
  return {
    branch: 'feat/repair',
    defaultBranch: 'main',
    monitorToken: 'mon-tok',
    prToken: 'pr-tok',
    repo: 'vowen/vowen',
    runId: '42',
    writeRole: 'pr-branch',
    writeToken: 'write-tok',
    ...overrides,
  }
}

function makeReceipt(
  diagnosticsPath: string,
  overrides: Partial<CiFixReceipt> = {},
): CiFixReceipt {
  return {
    changedFiles: ['src/app.ts'],
    delivered: false,
    diagnosticsPath,
    exitCode: 0,
    phases: [{ exitCode: 0, id: 'test' }],
    remoteVerified: false,
    repair: { changedFiles: [], exitCode: 0, results: [] },
    ...overrides,
  }
}

function makeMockDeps(
  options: {
    changedFiles?: readonly string[]
    commitChanged?: boolean
    commitSha?: string
    generatedArtifacts?: readonly string[]
    ghPrCreateCode?: number
    ghPrListCode?: number
    ghPrListStdout?: string
    headSha?: string
    listCiJobs?: unknown[]
    listCiRuns?: Array<{
      conclusion?: string
      databaseId?: number
      event?: string
      headSha?: string
      status?: string
    }>
    remoteByRef?: Record<string, string>
    sleepCalls?: number[]
    stagedDrift?: boolean
  } = {},
): {
  readonly calls: Array<{
    args: readonly string[]
    command: string
    token?: string | undefined
  }>
  readonly commitCalls: Array<Record<string, unknown>>
  readonly createRefCalls: Array<Record<string, unknown>>
  readonly deps: CiFixDeliveryDeps
  readonly updateRefCalls: Array<Record<string, unknown>>
} {
  const headSha = options.headSha ?? SHA_PARENT
  const changedFiles = options.changedFiles ?? ['src/app.ts']
  const hashMap = new Map(
    changedFiles.map((file, idx) => [file, `${String(idx + 4)}`.repeat(40)]),
  )
  const calls: Array<{
    args: readonly string[]
    command: string
    token?: string | undefined
  }> = []
  const commitCalls: Array<Record<string, unknown>> = []
  const createRefCalls: Array<Record<string, unknown>> = []
  const updateRefCalls: Array<Record<string, unknown>> = []
  let stagedCalled = false

  function runMockGitDiff(args: readonly string[]): {
    code: number
    stdout: string
  } {
    if (!args.includes('--cached')) {
      return {
        code: 0,
        stdout: changedFiles.length > 0 ? `${changedFiles.join('\0')}\0` : '',
      }
    }
    if (stagedCalled && options.stagedDrift) {
      return { code: 0, stdout: 'other.ts\0' }
    }
    const showStaged =
      args.includes('--name-only') && stagedCalled && changedFiles.length > 0
    return {
      code: 0,
      stdout: showStaged ? `${changedFiles.join('\0')}\0` : '',
    }
  }

  const gitHandlers: Record<
    string,
    (args: readonly string[]) => { code: number; stdout: string }
  > = {
    add: () => {
      stagedCalled = true
      return { code: 0, stdout: '' }
    },
    diff: runMockGitDiff,
    'hash-object': args => {
      const target = args.at(-1) ?? ''
      return {
        code: 0,
        stdout: `${hashMap.get(target) ?? 'a'.repeat(40)}\n`,
      }
    },
    'ls-files': args => {
      if (!args.includes('--stage')) {
        return { code: 0, stdout: '' }
      }
      const lines = changedFiles.map(
        file => `100644 ${hashMap.get(file)} 0\t${file}`,
      )
      return {
        code: 0,
        stdout: lines.length > 0 ? `${lines.join('\0')}\0` : '',
      }
    },
    'ls-remote': args => {
      const ref = args.at(-1) ?? ''
      const sha = options.remoteByRef?.[ref] ?? headSha
      return { code: 0, stdout: `${sha}\t${ref}\n` }
    },
    'rev-parse': () => ({ code: 0, stdout: `${headSha}\n` }),
  }

  function runMockGit(args: readonly string[]): {
    code: number
    stdout: string
  } {
    const handler = gitHandlers[args[0] ?? '']
    return handler ? handler(args) : { code: 0, stdout: '' }
  }

  function runMockGh(args: readonly string[]): {
    code: number
    stdout: string
  } {
    if (args[0] === 'pr' && args[1] === 'list') {
      return {
        code: options.ghPrListCode ?? 0,
        stdout: options.ghPrListStdout ?? '[]',
      }
    }
    if (args[0] === 'pr' && args[1] === 'create') {
      return {
        code: options.ghPrCreateCode ?? 0,
        stdout: 'https://github.com/vowen/vowen/pull/1\n',
      }
    }
    return { code: 1, stdout: '' }
  }

  const deps: CiFixDeliveryDeps = {
    async commit(input) {
      commitCalls.push(input as unknown as Record<string, unknown>)
      return {
        changed: options.commitChanged ?? true,
        sha: options.commitSha ?? SHA_COMMIT,
      }
    },
    async createRef(input) {
      createRefCalls.push(input as unknown as Record<string, unknown>)
    },
    async listCiJobs() {
      return options.listCiJobs ?? [{ conclusion: 'success', name: 'ci-gate' }]
    },
    async listCiRuns() {
      return (
        options.listCiRuns ?? [
          {
            conclusion: 'success',
            databaseId: 9001,
            event: 'pull_request',
            headSha: options.commitSha ?? SHA_COMMIT,
            status: 'completed',
          },
        ]
      )
    },
    async readCiRun() {
      return {
        conclusion: 'success',
        databaseId: 9001,
        event: 'pull_request',
        headSha: options.commitSha ?? SHA_COMMIT,
        status: 'completed',
      }
    },
    async run(command, args, runOptions) {
      calls.push({ args, command, token: runOptions?.token })
      if (command === 'git') {
        return runMockGit(args)
      }
      if (command === 'gh') {
        return runMockGh(args)
      }
      return { code: 1, stdout: '' }
    },
    async sleep(ms) {
      options.sleepCalls?.push(ms)
    },
    async updateRef(input) {
      updateRefCalls.push(input as unknown as Record<string, unknown>)
    },
  }

  return { calls, commitCalls, createRefCalls, deps, updateRefCalls }
}

function withEnv(
  t: test.TestContext,
  vars: Record<string, string | undefined>,
): void {
  const keys = [
    'GITHUB_REPOSITORY',
    'DEFAULT_BRANCH',
    'CI_FIX_MONITOR_TOKEN',
    'CI_FIX_PR_TOKEN',
    'CI_FIX_PR_BRANCH_TOKEN',
    'CI_FIX_RELEASE_TOKEN',
    'GITHUB_API_URL',
    'GITHUB_RUN_ID',
    'GITHUB_SERVER_URL',
  ]
  const previous = new Map<string, string | undefined>()
  for (const key of keys) {
    previous.set(key, process.env[key])
    if (key in vars) {
      const value = vars[key]
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    } else {
      delete process.env[key]
    }
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

test('defaultDeps run, sleep, waitForExactCiRun, readPassingExactCiRun, and readCiFixSnapshot work via mocked module boundaries', async t => {
  resetHookState()
  t.mock.method(globalThis, 'setTimeout', (fn: () => void) => {
    fn()
    return 0 as unknown as NodeJS.Timeout
  })
  const spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }> = []
  hookState.spawnHandler = (command, args, options) => {
    spawnCalls.push({ args, command, options })
    if (command === 'git' && args[0] === 'rev-parse') {
      return { code: 0, stdout: `${SHA_PARENT}\n` }
    }
    if (command === 'git' && args[0] === 'diff') {
      return { code: 0, stdout: undefined }
    }
    if (command === 'git' && args[0] === 'ls-files') {
      return { code: 0, stdout: '' }
    }
    return { code: 0, stdout: '' }
  }

  const snapshot = await readCiFixSnapshot()
  assert.equal(snapshot.startingHead, SHA_PARENT)
  assert.deepEqual(snapshot.changedFiles, [])
  assert.equal(spawnCalls[0]?.options['env'], undefined)

  hookState.listCiRunsQueue = [
    [],
    [
      {
        conclusion: 'success',
        databaseId: 101,
        event: 'push',
        headSha: SHA_COMMIT,
        status: 'completed',
      },
    ],
  ]
  hookState.listCiJobsResult = [{ conclusion: 'success', name: 'lint' }]

  const runId = await waitForExactCiRun({
    attempts: 2,
    branch: 'main',
    expectedEvent: 'push',
    monitorToken: 'tok',
    repo: 'vowen/vowen',
    sha: SHA_COMMIT,
    timeoutMs: 1000,
  })
  assert.equal(runId, 101)

  hookState.listCiRunsQueue = [
    [
      {
        conclusion: 'success',
        databaseId: 202,
        event: 'push',
        headSha: SHA_COMMIT,
        status: 'completed',
      },
    ],
  ]
  const passingId = await readPassingExactCiRun({
    branch: 'main',
    expectedEvent: 'push',
    monitorToken: 'tok',
    repo: 'vowen/vowen',
    sha: SHA_COMMIT,
  })
  assert.equal(passingId, 202)
  assert.equal(typeof listCiRunsViaApi, 'function')
})

test('readPendingCiFixDelivery validates receipt matching', t => {
  const dir = makeTempDir(t)
  const snapshot = { id: 'snap-1' }
  const config = { branch: 'feat/a', repo: 'vowen/vowen' }

  assert.equal(readPendingCiFixDelivery(dir, config, snapshot), undefined)

  writeCiFixDeliveryReceipt(dir, {
    destination: 'ci-fix/feat/a-1',
    pushedSha: SHA_PENDING,
    repo: 'other/repo',
    snapshot: 'snap-1',
    sourceBranch: 'feat/a',
  })
  assert.equal(readPendingCiFixDelivery(dir, config, snapshot), undefined)

  writeCiFixDeliveryReceipt(dir, {
    destination: 'ci-fix/feat/a-1',
    pushedSha: SHA_PENDING,
    repo: 'vowen/vowen',
    snapshot: 'snap-1',
    sourceBranch: 'feat/other',
  })
  assert.equal(readPendingCiFixDelivery(dir, config, snapshot), undefined)

  writeCiFixDeliveryReceipt(dir, {
    destination: 'ci-fix/feat/a-1',
    pushedSha: SHA_PENDING,
    repo: 'vowen/vowen',
    snapshot: 'snap-other',
    sourceBranch: 'feat/a',
  })
  assert.equal(readPendingCiFixDelivery(dir, config, snapshot), undefined)

  writeCiFixDeliveryReceipt(dir, {
    destination: 'ci-fix/feat/a-1',
    pushedSha: 'not-a-sha',
    repo: 'vowen/vowen',
    snapshot: 'snap-1',
    sourceBranch: 'feat/a',
  })
  assert.equal(readPendingCiFixDelivery(dir, config, snapshot), undefined)

  writeCiFixDeliveryReceipt(dir, {
    destination: 'ci-fix/feat/a-1',
    pushedSha: SHA_PENDING,
    repo: 'vowen/vowen',
    runId: 77,
    snapshot: 'snap-1',
    sourceBranch: 'feat/a',
  })
  const found = readPendingCiFixDelivery(dir, config, snapshot)
  assert.equal(found?.pushedSha, SHA_PENDING)
  assert.equal(found?.runId, 77)
})

test('deliverCiFix blocks failed local receipts and snapshot mismatches', async t => {
  const dir = makeTempDir(t)
  const { deps } = makeMockDeps()

  await assert.rejects(
    () =>
      deliverCiFix(makeConfig(), makeReceipt(dir, { exitCode: 1 }), { deps }),
    /CI delivery blocked\. Where: local receipt/u,
  )

  await assert.rejects(
    () =>
      deliverCiFix(
        makeConfig(),
        makeReceipt(dir, { verifiedSnapshot: 'wrong-snapshot' }),
        { deps },
      ),
    /CI delivery blocked\. Where: verified repair bytes/u,
  )
})

test('deliverCiFix validates destination role rules and blocks workflow file changes', async t => {
  const dir = makeTempDir(t)
  const { deps } = makeMockDeps()
  const snapshot = await readCiFixSnapshot({ deps })

  await assert.rejects(
    () =>
      deliverCiFix(
        makeConfig({
          branch: 'main',
          defaultBranch: 'main',
          writeRole: 'pr-branch',
        }),
        makeReceipt(dir, { verifiedSnapshot: snapshot.id }),
        { deps },
      ),
    /Where: default-branch write/u,
  )

  await assert.rejects(
    () =>
      deliverCiFix(
        makeConfig({
          branch: 'feat/repair',
          defaultBranch: 'main',
          writeRole: 'release',
        }),
        makeReceipt(dir, { verifiedSnapshot: snapshot.id }),
        { deps },
      ),
    /Where: repair-branch write/u,
  )

  for (const workflowPath of [
    '.github/workflows',
    '.github/workflows/ci.yml',
  ]) {
    const wfDeps = makeMockDeps({ changedFiles: [workflowPath] }).deps
    const wfSnap = await readCiFixSnapshot({ deps: wfDeps })
    await assert.rejects(
      () =>
        deliverCiFix(
          makeConfig(),
          makeReceipt(dir, { verifiedSnapshot: wfSnap.id }),
          { deps: wfDeps },
        ),
      /workflow-file changes/u,
    )
  }
})

test('deliverCiFix monitors existing remote SHA when deliverableFiles is empty or commit is unchanged', async t => {
  const dir = makeTempDir(t)
  const artifact = 'coverage/summary.json'
  const emptyDeps = makeMockDeps({
    changedFiles: [],
    listCiRuns: [
      {
        conclusion: 'success',
        databaseId: 301,
        event: 'push',
        headSha: SHA_PARENT,
        status: 'completed',
      },
    ],
  }).deps
  const emptySnapshot = await readCiFixSnapshot({
    deps: emptyDeps,
    generatedArtifacts: [artifact],
  })

  const emptyResult = await deliverCiFix(
    makeConfig({
      branch: 'main',
      defaultBranch: 'main',
      requiredJobs: ['ci-gate'],
      writeRole: 'release',
    }),
    makeReceipt(dir, {
      repair: {
        changedFiles: [],
        exitCode: 0,
        generatedArtifacts: [artifact],
        results: [],
      } as unknown as CiFixReceipt['repair'],
      verifiedSnapshot: emptySnapshot.id,
    }),
    { deps: emptyDeps },
  )
  assert.equal(emptyResult.revision, SHA_PARENT)
  assert.equal(emptyResult.runId, 301)

  const emptyPrDeps = makeMockDeps({
    changedFiles: [],
    listCiRuns: [
      {
        conclusion: 'success',
        databaseId: 302,
        event: 'pull_request',
        headSha: SHA_PARENT,
        status: 'completed',
      },
    ],
  }).deps
  const emptyPrSnap = await readCiFixSnapshot({ deps: emptyPrDeps })
  const emptyPrResult = await deliverCiFix(
    makeConfig(),
    makeReceipt(dir, { verifiedSnapshot: emptyPrSnap.id }),
    { deps: emptyPrDeps },
  )
  assert.equal(emptyPrResult.runId, 302)

  const unchangedDefault = makeMockDeps({
    commitChanged: false,
    commitSha: SHA_PARENT,
    listCiRuns: [
      {
        conclusion: 'success',
        databaseId: 303,
        event: 'push',
        headSha: SHA_PARENT,
        status: 'completed',
      },
    ],
  })
  const unchangedSnap = await readCiFixSnapshot({ deps: unchangedDefault.deps })
  const unchangedResult = await deliverCiFix(
    makeConfig({
      branch: 'main',
      defaultBranch: 'main',
      requiredJobs: ['ci-gate'],
      writeRole: 'release',
    }),
    makeReceipt(dir, { verifiedSnapshot: unchangedSnap.id }),
    { deps: unchangedDefault.deps },
  )
  assert.equal(unchangedResult.revision, SHA_PARENT)
  assert.equal(unchangedResult.runId, 303)

  const unchangedPr = makeMockDeps({
    commitChanged: false,
    commitSha: SHA_PARENT,
    listCiRuns: [
      {
        conclusion: 'success',
        databaseId: 304,
        event: 'pull_request',
        headSha: SHA_PARENT,
        status: 'completed',
      },
    ],
  })
  const unchangedPrSnap = await readCiFixSnapshot({ deps: unchangedPr.deps })
  const unchangedPrResult = await deliverCiFix(
    makeConfig(),
    makeReceipt(dir, { verifiedSnapshot: unchangedPrSnap.id }),
    { deps: unchangedPr.deps },
  )
  assert.equal(unchangedPrResult.runId, 304)
})

test('deliverCiFix publishes on default branch and PR branch, updating receipt and creating PRs', async t => {
  const dirDefault = makeTempDir(t)
  const defaultMock = makeMockDeps({
    listCiRuns: [
      {
        conclusion: 'success',
        databaseId: 401,
        event: 'push',
        headSha: SHA_COMMIT,
        status: 'completed',
      },
    ],
  })
  const snapDefault = await readCiFixSnapshot({ deps: defaultMock.deps })
  const defaultResult = await deliverCiFix(
    makeConfig({
      branch: 'main',
      defaultBranch: 'main',
      requiredJobs: ['ci-gate'],
      writeRole: 'release',
    }),
    makeReceipt(dirDefault, { verifiedSnapshot: snapDefault.id }),
    {
      deps: defaultMock.deps,
    },
  )

  assert.equal(defaultResult.revision, SHA_COMMIT)
  assert.equal(defaultResult.runId, 401)
  assert.equal(defaultMock.updateRefCalls.length, 1)
  assert.equal(defaultMock.createRefCalls.length, 0)
  const writtenDefault = JSON.parse(
    readFileSync(path.join(dirDefault, 'delivery.json'), 'utf8'),
  ) as { runId?: number }
  assert.equal(writtenDefault.runId, 401)

  const dirPr = makeTempDir(t)
  const prMock = makeMockDeps({
    ghPrListStdout: '[{"number":12}]',
    listCiRuns: [
      {
        conclusion: 'success',
        databaseId: 402,
        event: 'pull_request',
        headSha: SHA_COMMIT,
        status: 'completed',
      },
    ],
  })
  const snapPr = await readCiFixSnapshot({ deps: prMock.deps })
  const prResult = await deliverCiFix(
    makeConfig(),
    makeReceipt(dirPr, { verifiedSnapshot: snapPr.id }),
    { deps: prMock.deps },
  )
  assert.equal(prResult.revision, SHA_COMMIT)
  assert.equal(prResult.runId, 402)
  assert.equal(prMock.createRefCalls.length, 1)
  assert.ok(
    prMock.calls.some(
      call => call.command === 'gh' && call.args[1] === 'create',
    ),
  )

  const dirMissingToken = makeTempDir(t)
  const noTokenMock = makeMockDeps()
  const snapNoToken = await readCiFixSnapshot({ deps: noTokenMock.deps })
  await assert.rejects(
    () =>
      deliverCiFix(
        makeConfig({ prToken: undefined }),
        makeReceipt(dirMissingToken, { verifiedSnapshot: snapNoToken.id }),
        { deps: noTokenMock.deps },
      ),
    /missing PR App token/u,
  )

  const dirCreateFail = makeTempDir(t)
  const createFailMock = makeMockDeps({ ghPrCreateCode: 2 })
  const snapCreateFail = await readCiFixSnapshot({ deps: createFailMock.deps })
  await assert.rejects(
    () =>
      deliverCiFix(
        makeConfig(),
        makeReceipt(dirCreateFail, { verifiedSnapshot: snapCreateFail.id }),
        { deps: createFailMock.deps },
      ),
    /Where: pull request creation\. Saw: gh exited 2/u,
  )
})

test('deliverCiFix resumes pending delivery and validates PR lookup/creation paths', async t => {
  const dir = makeTempDir(t)
  const baseMock = makeMockDeps({
    listCiRuns: [
      {
        conclusion: 'success',
        databaseId: 501,
        event: 'pull_request',
        headSha: SHA_PENDING,
        status: 'completed',
      },
    ],
    remoteByRef: { 'refs/heads/ci-fix/feat/repair-42': SHA_PENDING },
  })
  const snap = await readCiFixSnapshot({ deps: baseMock.deps })
  writeCiFixDeliveryReceipt(dir, {
    destination: 'ci-fix/feat/repair-42',
    pushedSha: SHA_PENDING,
    repo: 'vowen/vowen',
    runId: 501,
    snapshot: snap.id,
    sourceBranch: 'feat/repair',
  })

  const progressEvents: CiRunProgress[] = []
  const resumed = await deliverCiFix(
    makeConfig(),
    makeReceipt(dir, { verifiedSnapshot: snap.id }),
    {
      deps: baseMock.deps,
      onProgress: event => progressEvents.push(event),
    },
  )
  assert.equal(resumed.revision, SHA_PENDING)
  assert.equal(resumed.runId, 501)
  assert.ok(progressEvents.length >= 2)

  await assert.rejects(
    () =>
      deliverCiFix(
        makeConfig({ prToken: undefined }),
        makeReceipt(dir, { verifiedSnapshot: snap.id }),
        { deps: baseMock.deps },
      ),
    /Where: repair pull request\. Saw: missing PR App token/u,
  )

  const listFailMock = makeMockDeps({
    ghPrListCode: 3,
    remoteByRef: { 'refs/heads/ci-fix/feat/repair-42': SHA_PENDING },
  })
  await assert.rejects(
    () =>
      deliverCiFix(
        makeConfig(),
        makeReceipt(dir, { verifiedSnapshot: snap.id }),
        { deps: listFailMock.deps },
      ),
    /Where: repair pull request lookup\. Saw: gh exited 3/u,
  )

  const badJsonMock = makeMockDeps({
    ghPrListStdout: '{not-json',
    remoteByRef: { 'refs/heads/ci-fix/feat/repair-42': SHA_PENDING },
  })
  await assert.rejects(
    () =>
      deliverCiFix(
        makeConfig(),
        makeReceipt(dir, { verifiedSnapshot: snap.id }),
        { deps: badJsonMock.deps },
      ),
    /Saw: invalid JSON/u,
  )

  const nonArrayMock = makeMockDeps({
    ghPrListStdout: '{"number":1}',
    remoteByRef: { 'refs/heads/ci-fix/feat/repair-42': SHA_PENDING },
  })
  await assert.rejects(
    () =>
      deliverCiFix(
        makeConfig(),
        makeReceipt(dir, { verifiedSnapshot: snap.id }),
        { deps: nonArrayMock.deps },
      ),
    /Saw: a non-list response/u,
  )

  const createFailMock = makeMockDeps({
    ghPrCreateCode: 4,
    ghPrListStdout: '[]',
    remoteByRef: { 'refs/heads/ci-fix/feat/repair-42': SHA_PENDING },
  })
  await assert.rejects(
    () =>
      deliverCiFix(
        makeConfig(),
        makeReceipt(dir, { verifiedSnapshot: snap.id }),
        { deps: createFailMock.deps },
      ),
    /Where: pull request creation\. Saw: gh exited 4/u,
  )
})

test('deliverCiFix works with defaultDeps when options.deps is omitted', async t => {
  resetHookState()
  const dir = makeTempDir(t)
  const fileHash = '4'.repeat(40)
  const snapshotId = makeSnapshotId(
    [{ hash: fileHash, mode: '100644', path: 'src/app.ts' }],
    SHA_PARENT,
  )

  hookState.spawnHandler = (command, args, options) => {
    if (command === 'git') {
      const sub = args[0]
      if (sub === 'rev-parse') {
        return { code: 0, stdout: `${SHA_PARENT}\n` }
      }
      if (sub === 'diff' && args.includes('--cached')) {
        return {
          code: 0,
          stdout: args.includes('--name-only') ? '' : '',
        }
      }
      if (sub === 'diff') {
        return { code: 0, stdout: 'src/app.ts\0' }
      }
      if (sub === 'ls-files' && args.includes('--others')) {
        return { code: 0, stdout: '' }
      }
      if (sub === 'hash-object') {
        return { code: 0, stdout: `${fileHash}\n` }
      }
      if (sub === 'ls-remote') {
        return {
          code: 0,
          stdout: `${SHA_PENDING}\trefs/heads/ci-fix/feat/repair-42\n`,
        }
      }
    }
    if (command === 'gh') {
      assert.equal(
        (options['env'] as Record<string, string>)['GH_TOKEN'],
        'pr-tok',
      )
      return { code: 0, stdout: '[{"number":5}]' }
    }
    return { code: 0, stdout: '' }
  }

  hookState.listCiRunsQueue = [
    [
      {
        conclusion: 'success',
        databaseId: 601,
        event: 'pull_request',
        headSha: SHA_PENDING,
        status: 'completed',
      },
    ],
  ]
  hookState.listCiJobsResult = [{ conclusion: 'success', name: 'ci-gate' }]

  writeCiFixDeliveryReceipt(dir, {
    destination: 'ci-fix/feat/repair-42',
    pushedSha: SHA_PENDING,
    repo: 'vowen/vowen',
    runId: 601,
    snapshot: snapshotId,
    sourceBranch: 'feat/repair',
  })

  const result = await deliverCiFix(
    makeConfig(),
    makeReceipt(dir, { verifiedSnapshot: snapshotId }),
  )
  assert.equal(result.revision, SHA_PENDING)
  assert.equal(result.runId, 601)
})

test('ciFixDeliveryConfig reads environment variables and enforces App token rules', t => {
  withEnv(t, {})
  assert.throws(() => ciFixDeliveryConfig('main'), /Where: workflow identity/u)

  withEnv(t, {
    CI_FIX_MONITOR_TOKEN: 'mon',
    DEFAULT_BRANCH: 'main',
    GITHUB_REPOSITORY: 'vowen/vowen',
  })
  assert.throws(() => ciFixDeliveryConfig('main'), /Where: workflow identity/u)
  assert.throws(
    () => ciFixDeliveryConfig('feat/a'),
    /Where: workflow identity/u,
  )

  withEnv(t, {
    CI_FIX_MONITOR_TOKEN: 'mon',
    CI_FIX_RELEASE_TOKEN: 'rel',
    DEFAULT_BRANCH: 'main',
    GITHUB_API_URL: 'https://api.github.example',
    GITHUB_REPOSITORY: 'vowen/vowen',
    GITHUB_RUN_ID: '99',
    GITHUB_SERVER_URL: 'https://github.example',
  })
  const releaseCfg = ciFixDeliveryConfig('main')
  assert.equal(releaseCfg.writeRole, 'release')
  assert.equal(releaseCfg.writeToken, 'rel')
  assert.equal(releaseCfg.prToken, undefined)
  assert.equal(releaseCfg.runId, '99')
  assert.equal(releaseCfg.apiUrl, 'https://api.github.example')
  assert.equal(releaseCfg.serverUrl, 'https://github.example')

  withEnv(t, {
    CI_FIX_MONITOR_TOKEN: 'mon',
    CI_FIX_PR_BRANCH_TOKEN: 'pr-branch',
    CI_FIX_PR_TOKEN: 'pr',
    DEFAULT_BRANCH: 'main',
    GITHUB_REPOSITORY: 'vowen/vowen',
  })
  const prCfg = ciFixDeliveryConfig('feat/a')
  assert.equal(prCfg.writeRole, 'pr-branch')
  assert.equal(prCfg.writeToken, 'pr-branch')
  assert.equal(prCfg.prToken, 'pr')
  assert.match(prCfg.runId, /^\d+$/u)
})
