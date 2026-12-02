import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as ObserveModule from '../../../../../.vowen/scripts/ci/fix/observe.mts'
import type {
  CiFixObservationDependencies,
  CiFixObservationRepository,
  CiFixObservationRun,
  CiFixObservationStore,
} from '../../../../../.vowen/scripts/ci/fix/observe.mts'
import type { CiFixAggregateSnapshot } from '../../../../../.vowen/scripts/ci/fix/task/snapshot.mts'
import type { CiFixGithubRuntime } from '../../../../../.vowen/scripts/ci/fix/task/store/transport.mts'
import type { ScriptMeta } from '../../../../../.vowen/scripts/process/main/run.mts'

interface MockObserveState {
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const STATE_KEY = Symbol.for('vowen.test.ciFixObserve.state')
const state: MockObserveState = {
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../../.vowen/scripts/ci/fix/observe.mts',
  ),
).href

import path from 'node:path'

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:ci-fix-observe-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:ci-fix-observe-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:ci-fix-observe-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:ci-fix-observe-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.ciFixObserve.state')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  createCiFixObservationDependencies,
  main,
  observeCiFixRun,
  SCRIPT_META,
} = (await import(TARGET_URL)) as typeof ObserveModule

const SHA_1 = 'a'.repeat(40)
const SHA_256 = 'b'.repeat(64)
const BLOB_SHA = 'c'.repeat(40)
const REPO_NAME = 'acme/vowen'
const REPO_ID = 101
const RUN_ID = 777

function makeSnapshot(
  overrides: Partial<CiFixAggregateSnapshot> = {},
): CiFixAggregateSnapshot {
  return {
    schemaVersion: 1,
    revision: 1,
    control: {
      mode: 'stopped',
      epoch: 1,
      policyRevision: 'ci-fix-observation-v1',
      actor: 'ci-bot',
      updatedAtMs: 1000,
    },
    tasks: [],
    reservations: [],
    outbox: [],
    operations: [],
    ...overrides,
  }
}

function expectedDigest(
  headSha = SHA_1,
  repositoryId = REPO_ID,
  runId = RUN_ID,
  runAttempt = 1,
): string {
  const encoded = JSON.stringify([
    repositoryId,
    runId,
    runAttempt,
    headSha,
    'ci: gates',
    '.github/workflows/ci-gates.yml',
    'push',
    'failure',
  ])
  return `sha256:${createHash('sha256').update(encoded).digest('hex')}`
}

function makeRepository(
  overrides: Record<string, unknown> = {},
): CiFixObservationRepository {
  return {
    default_branch: 'main',
    full_name: REPO_NAME,
    id: REPO_ID,
    ...overrides,
  }
}

function makeRun(overrides: Record<string, unknown> = {}): CiFixObservationRun {
  return {
    conclusion: 'failure',
    event: 'push',
    head_branch: 'main',
    head_repository: { full_name: REPO_NAME, id: REPO_ID },
    head_sha: SHA_1,
    id: RUN_ID,
    name: 'ci: gates',
    path: '.github/workflows/ci-gates.yml',
    repository: { full_name: REPO_NAME, id: REPO_ID },
    run_attempt: 1,
    status: 'completed',
    ...overrides,
  }
}

function makeDeps(options: {
  refSha?: unknown
  refObject?: unknown
  repository?: CiFixObservationRepository
  run?: CiFixObservationRun
  store?: CiFixObservationStore
}): CiFixObservationDependencies {
  const repository = options.repository ?? makeRepository()
  const run = options.run ?? makeRun()
  const store: CiFixObservationStore = options.store ?? {
    async read() {
      return { blobSha: BLOB_SHA, snapshot: makeSnapshot() }
    },
    async compareAndSwap(_previous, nextSnapshot) {
      return {
        reconciled: false,
        status: 'committed',
        value: { blobSha: 'd'.repeat(40), snapshot: nextSnapshot },
      }
    },
  }
  return {
    createStore: () => store,
    async read<T>(endpoint: string): Promise<T> {
      if (endpoint === `/repos/${REPO_NAME}/actions/runs/${RUN_ID}`) {
        return run as T
      }
      if (endpoint === `/repos/${REPO_NAME}`) {
        return repository as T
      }
      return {
        object:
          'refObject' in options
            ? options.refObject
            : { sha: 'refSha' in options ? options.refSha : SHA_1 },
      } as T
    },
    repository: REPO_NAME,
    storeConfig: repositoryId => ({
      branch: 'vowen-ci-fix-state',
      controllerAppId: 1,
      controllerInstallationId: 2,
      path: 'ci-fix/snapshot.json',
      repository: REPO_NAME,
      repositoryId,
    }),
  }
}

function makeFakeRuntime(options: {
  initialSnapshot?: CiFixAggregateSnapshot
  putStatus?: number
  putBody?: unknown
  readRefSha?: string
  refSha?: string
}): CiFixGithubRuntime {
  const commitSha = 'e'.repeat(40)
  const snapshot = options.initialSnapshot ?? makeSnapshot()
  const encoded = Buffer.from(JSON.stringify(snapshot), 'utf8').toString(
    'base64',
  )
  return {
    appId: 1,
    installationId: 2,
    repository: REPO_NAME,
    async read<T>(endpoint: string): Promise<T> {
      if (endpoint === `/repos/${REPO_NAME}/actions/runs/${RUN_ID}`) {
        return makeRun() as T
      }
      if (endpoint === `/repos/${REPO_NAME}`) {
        return makeRepository() as T
      }
      return { object: { sha: options.readRefSha ?? SHA_1 } } as T
    },
    storeConfig: repositoryId => ({
      branch: 'vowen-ci-fix-state',
      controllerAppId: 1,
      controllerInstallationId: 2,
      path: 'ci-fix/snapshot.json',
      repository: REPO_NAME,
      repositoryId,
    }),
    transport: {
      async identity() {
        return {
          appId: 1,
          installationId: 2,
          repository: REPO_NAME,
          repositoryId: REPO_ID,
        }
      },
      async initializeBranch() {
        return { status: 201, data: {} }
      },
      async request(req) {
        if (
          req.method === 'GET' &&
          req.endpoint ===
            `/repos/${REPO_NAME}/git/ref/heads/vowen-ci-fix-state`
        ) {
          return {
            status: 200,
            data: { object: { sha: options.refSha ?? commitSha } },
          }
        }
        if (
          req.method === 'GET' &&
          req.endpoint.startsWith(
            `/repos/${REPO_NAME}/contents/ci-fix/snapshot.json`,
          )
        ) {
          return {
            status: 200,
            data: {
              content: encoded,
              encoding: 'base64',
              path: 'ci-fix/snapshot.json',
              sha: BLOB_SHA,
              type: 'file',
            },
          }
        }
        return {
          status: options.putStatus ?? 200,
          data: options.putBody ?? {
            commit: { sha: 'f'.repeat(40) },
            content: { sha: '0'.repeat(40) },
          },
        }
      },
    },
  }
}

describe('ci/fix/observe', () => {
  after(() => {
    hook.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[STATE_KEY]
  })

  it('registers entrypoint with runMain and handles main without options', async t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta, SCRIPT_META)

    const originalArgv = process.argv
    t.after(() => {
      process.argv = originalArgv
    })
    process.argv = ['node', 'observe.mts', '--run-id', '0']

    await assert.rejects(
      () => Promise.resolve(state.runMainCalls[0]?.fn()),
      /missing or invalid run ID/,
    )
  })

  it('builds observation dependencies backed by runtime transport', () => {
    const runtime = makeFakeRuntime({})
    const deps = createCiFixObservationDependencies(runtime)
    assert.equal(deps.repository, REPO_NAME)
    assert.equal(deps.read, runtime.read)
    assert.equal(deps.storeConfig, runtime.storeConfig)
    const store = deps.createStore(deps.storeConfig(REPO_ID))
    assert.equal(typeof store.read, 'function')
    assert.equal(typeof store.compareAndSwap, 'function')
  })

  it('rejects non-positive run IDs', async () => {
    const deps = makeDeps({})
    for (const badId of [0, -1, 1.5, Number.NaN]) {
      await assert.rejects(() => observeCiFixRun(badId, deps), TypeError)
    }
  })

  it('classifies ineligible runs across all repository, workflow, push, sha, and ref checks', async () => {
    const repoChecks: Array<Record<string, unknown>> = [
      { id: 0 },
      { full_name: 'other/repo' },
      { default_branch: '' },
      { default_branch: 42 },
    ]
    for (const override of repoChecks) {
      const outcome = await observeCiFixRun(
        RUN_ID,
        makeDeps({ repository: makeRepository(override) }),
      )
      assert.deepEqual(outcome, {
        status: 'ineligible',
        reason: 'repository identity is incomplete or mismatched',
      })
    }

    const identityChecks: Array<Record<string, unknown>> = [
      { id: RUN_ID + 1 },
      { repository: null },
      { repository: [] },
      { repository: { full_name: REPO_NAME, id: REPO_ID + 1 } },
      { repository: { full_name: 'other/repo', id: REPO_ID } },
      { head_repository: { full_name: REPO_NAME, id: REPO_ID + 1 } },
      { head_repository: { full_name: 'other/repo', id: REPO_ID } },
    ]
    for (const override of identityChecks) {
      const outcome = await observeCiFixRun(
        RUN_ID,
        makeDeps({ run: makeRun(override) }),
      )
      assert.deepEqual(outcome, {
        status: 'ineligible',
        reason: 'run repository identity is not this repository',
      })
    }

    const workflowChecks: Array<Record<string, unknown>> = [
      { name: 'other workflow' },
      { path: 123 },
      { path: '.github/workflows/other.yml' },
    ]
    for (const override of workflowChecks) {
      const outcome = await observeCiFixRun(
        RUN_ID,
        makeDeps({ run: makeRun(override) }),
      )
      assert.deepEqual(outcome, {
        status: 'ineligible',
        reason: 'run is not the required ci: gates workflow',
      })
    }

    const pushChecks: Array<Record<string, unknown>> = [
      { event: 'pull_request' },
      { head_branch: 'feature' },
      { status: 'in_progress' },
      { conclusion: 'success' },
    ]
    for (const override of pushChecks) {
      const outcome = await observeCiFixRun(
        RUN_ID,
        makeDeps({ run: makeRun(override) }),
      )
      assert.deepEqual(outcome, {
        status: 'ineligible',
        reason: 'run is not a failed default-branch push',
      })
    }

    for (const override of [{ head_sha: 'not-a-sha' }, { run_attempt: 0 }]) {
      const outcome = await observeCiFixRun(
        RUN_ID,
        makeDeps({ run: makeRun(override) }),
      )
      assert.deepEqual(outcome, {
        status: 'ineligible',
        reason: 'run SHA or attempt is invalid',
      })
    }

    for (const refOverride of [
      { refSha: 'f'.repeat(40) },
      { refObject: null },
    ]) {
      const outcome = await observeCiFixRun(RUN_ID, makeDeps(refOverride))
      assert.deepEqual(outcome, {
        status: 'ineligible',
        reason: 'run SHA is stale for the current default branch',
      })
    }
  })

  it('observes eligible runs and handles case-insensitive repo, workflow ref suffix, and 64-char SHA', async () => {
    const outcome = await observeCiFixRun(
      RUN_ID,
      makeDeps({
        refSha: SHA_256,
        repository: makeRepository({ full_name: 'ACME/VOWEN' }),
        run: makeRun({
          head_repository: { full_name: 'Acme/Vowen', id: REPO_ID },
          head_sha: SHA_256,
          path: '.github/workflows/ci-gates.yml@refs/heads/main',
          repository: { full_name: 'acme/VOWEN', id: REPO_ID },
        }),
      }),
    )
    assert.deepEqual(outcome, {
      operationId: `observe:${REPO_ID}:${RUN_ID}:1`,
      revision: 2,
      status: 'observed',
    })
  })

  it('handles stopped, duplicate, mismatched receipt, capacity, conflict, unknown reconciliation, and rejected outcomes', async () => {
    const operationId = `observe:${REPO_ID}:${RUN_ID}:1`
    const digest = expectedDigest()

    const runningOutcome = await observeCiFixRun(
      RUN_ID,
      makeDeps({
        store: {
          async read() {
            return {
              blobSha: BLOB_SHA,
              snapshot: makeSnapshot({
                control: {
                  mode: 'running',
                  epoch: 1,
                  policyRevision: 'ci-fix-observation-v1',
                  actor: 'ci-bot',
                  updatedAtMs: 1000,
                },
              }),
            }
          },
          compareAndSwap: async () => ({ status: 'conflict' }),
        },
      }),
    )
    assert.deepEqual(runningOutcome, {
      status: 'stopped',
      reason: 'control is running; observation mode requires stopped control',
    })

    const duplicateOutcome = await observeCiFixRun(
      RUN_ID,
      makeDeps({
        store: {
          async read() {
            return {
              blobSha: BLOB_SHA,
              snapshot: makeSnapshot({
                revision: 5,
                operations: [
                  { appliedRevision: 5, operationId, requestDigest: digest },
                ],
              }),
            }
          },
          compareAndSwap: async () => ({ status: 'conflict' }),
        },
      }),
    )
    assert.deepEqual(duplicateOutcome, {
      status: 'duplicate',
      operationId,
      revision: 5,
    })

    const digestMismatchOutcome = await observeCiFixRun(
      RUN_ID,
      makeDeps({
        store: {
          async read() {
            return {
              blobSha: BLOB_SHA,
              snapshot: makeSnapshot({
                revision: 5,
                operations: [
                  {
                    appliedRevision: 5,
                    operationId,
                    requestDigest: `sha256:${'0'.repeat(64)}`,
                  },
                ],
              }),
            }
          },
          compareAndSwap: async () => ({ status: 'conflict' }),
        },
      }),
    )
    assert.deepEqual(digestMismatchOutcome, {
      status: 'unknown',
      reason: 'observation identity already has a different receipt digest',
    })

    const fullOps = Array.from({ length: 256 }, (_, index) => ({
      appliedRevision: index + 1,
      operationId: `other:${index}`,
      requestDigest: `sha256:${'1'.repeat(64)}`,
    }))
    const capacityOutcome = await observeCiFixRun(
      RUN_ID,
      makeDeps({
        store: {
          async read() {
            return {
              blobSha: BLOB_SHA,
              snapshot: makeSnapshot({ revision: 256, operations: fullOps }),
            }
          },
          compareAndSwap: async () => ({ status: 'conflict' }),
        },
      }),
    )
    assert.deepEqual(capacityOutcome, {
      status: 'stopped',
      reason: 'observation receipt store is at its fixed capacity',
    })

    let casAttempts = 0
    const retryThenCommitOutcome = await observeCiFixRun(
      RUN_ID,
      makeDeps({
        store: {
          async read() {
            return { blobSha: BLOB_SHA, snapshot: makeSnapshot() }
          },
          async compareAndSwap(_prev, next) {
            casAttempts += 1
            if (casAttempts === 1) {
              return { status: 'conflict' }
            }
            return {
              reconciled: false,
              status: 'committed',
              value: { blobSha: 'd'.repeat(40), snapshot: next },
            }
          },
        },
      }),
    )
    assert.equal(casAttempts, 2)
    assert.deepEqual(retryThenCommitOutcome, {
      status: 'observed',
      operationId,
      revision: 2,
    })

    const exhaustedConflictOutcome = await observeCiFixRun(
      RUN_ID,
      makeDeps({
        store: {
          async read() {
            return { blobSha: BLOB_SHA, snapshot: makeSnapshot() }
          },
          compareAndSwap: async () => ({ status: 'conflict' }),
        },
      }),
    )
    assert.deepEqual(exhaustedConflictOutcome, {
      status: 'conflict',
      reason: 'store changed during every bounded compare-and-swap attempt',
    })

    let readCount = 0
    const unknownReconciled = await observeCiFixRun(
      RUN_ID,
      makeDeps({
        store: {
          async read() {
            readCount += 1
            if (readCount === 1) {
              return { blobSha: BLOB_SHA, snapshot: makeSnapshot() }
            }
            return {
              blobSha: 'd'.repeat(40),
              snapshot: makeSnapshot({
                revision: 2,
                operations: [
                  { appliedRevision: 2, operationId, requestDigest: digest },
                ],
              }),
            }
          },
          compareAndSwap: async () => ({ status: 'unknown' }),
        },
      }),
    )
    assert.deepEqual(unknownReconciled, {
      status: 'observed',
      operationId,
      revision: 2,
    })

    for (const reconcileMode of [
      'missing',
      'wrong-digest',
      'throws',
    ] as const) {
      let calls = 0
      const unknownUnreconciled = await observeCiFixRun(
        RUN_ID,
        makeDeps({
          store: {
            async read() {
              calls += 1
              if (calls === 1) {
                return { blobSha: BLOB_SHA, snapshot: makeSnapshot() }
              }
              if (reconcileMode === 'throws') {
                throw new Error('transient read error')
              }
              return {
                blobSha: BLOB_SHA,
                snapshot: makeSnapshot({
                  operations:
                    reconcileMode === 'wrong-digest'
                      ? [
                          {
                            appliedRevision: 2,
                            operationId,
                            requestDigest: `sha256:${'9'.repeat(64)}`,
                          },
                        ]
                      : [],
                }),
              }
            },
            compareAndSwap: async () => ({ status: 'unknown' }),
          },
        }),
      )
      assert.deepEqual(unknownUnreconciled, {
        status: 'unknown',
        reason: 'store write outcome is unknown; reconcile before retrying',
      })
    }

    const rejectedOutcome = await observeCiFixRun(
      RUN_ID,
      makeDeps({
        store: {
          async read() {
            return { blobSha: BLOB_SHA, snapshot: makeSnapshot() }
          },
          compareAndSwap: async () => ({
            status: 'rejected',
            reason: 'policy rejected',
          }),
        },
      }),
    )
    assert.deepEqual(rejectedOutcome, {
      status: 'stopped',
      reason: 'policy rejected',
    })
  })

  it('executes main with runtime and maps outcomes to exitCode and durable flags', async t => {
    const prevRepo = process.env['GITHUB_REPOSITORY']
    t.after(() => {
      if (prevRepo === undefined) {
        delete process.env['GITHUB_REPOSITORY']
      } else {
        process.env['GITHUB_REPOSITORY'] = prevRepo
      }
    })
    delete process.env['GITHUB_REPOSITORY']
    await assert.rejects(
      () => main({ argv: ['--run-id', String(RUN_ID)] }),
      /CI fix observer requires GITHUB_REPOSITORY/,
    )

    const observedResult = await main({
      argv: ['--run-id', String(RUN_ID), '--json'],
      runtime: makeFakeRuntime({}),
    })
    assert.equal(observedResult.exitCode, 0)
    assert.equal(observedResult.data?.['durable'], true)
    assert.equal(observedResult.data?.['dispatchEnabled'], false)
    assert.equal(observedResult.data?.['observationMode'], true)

    const duplicateResult = await main({
      argv: ['--run-id', String(RUN_ID)],
      runtime: makeFakeRuntime({
        initialSnapshot: makeSnapshot({
          revision: 3,
          operations: [
            {
              appliedRevision: 3,
              operationId: `observe:${REPO_ID}:${RUN_ID}:1`,
              requestDigest: expectedDigest(),
            },
          ],
        }),
      }),
    })
    assert.equal(duplicateResult.exitCode, 0)
    assert.equal(duplicateResult.data?.['durable'], true)

    const ineligibleResult = await main({
      argv: ['--run-id', String(RUN_ID)],
      runtime: makeFakeRuntime({ readRefSha: 'f'.repeat(40) }),
    })
    assert.equal(ineligibleResult.exitCode, 0)
    assert.equal(ineligibleResult.data?.['durable'], false)

    const conflictResult = await main({
      argv: ['--run-id', String(RUN_ID)],
      runtime: makeFakeRuntime({ putStatus: 409, putBody: {} }),
    })
    assert.equal(conflictResult.exitCode, 1)
    assert.equal(conflictResult.data?.['durable'], false)

    const unknownResult = await main({
      argv: ['--run-id', String(RUN_ID)],
      runtime: makeFakeRuntime({ putStatus: 500, putBody: {} }),
    })
    assert.equal(unknownResult.exitCode, 1)
    assert.equal(unknownResult.data?.['durable'], false)
  })
})
