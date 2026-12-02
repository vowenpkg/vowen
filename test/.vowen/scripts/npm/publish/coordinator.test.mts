import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { StageListEntry } from '../../../../../.vowen/scripts/registry/npm/shared.mts'
import type { NpmPublishJournal } from '../../../../../.vowen/scripts/npm/publish/journal.mts'
import type { cachePublishSourceRunAttempt } from '../../../../../.vowen/scripts/npm/publish/stage-evidence-cache.mts'
import type {
  PendingNpmReleasePullRequest,
  PublishStagesEvidence,
} from '../../../../../.vowen/scripts/npm/publish/workflow-evidence.mts'
import type { WorkflowDispatchSpec } from '../../../../../.vowen/scripts/registry/remote-dispatch.mts'

const MOCK_KEY = Symbol.for('vowen.test.npmPublishCoordinatorMocks')

interface CoordinatorMockState {
  cachePublishSourceRunAttemptOverride:
    | typeof cachePublishSourceRunAttempt
    | undefined
  downloadStagedTarball: (stageId: string) => Promise<string | undefined>
  listStagedPackages: () => Promise<StageListEntry[]>
  readPublishStagesEvidenceOverride:
    | (() => Promise<PublishStagesEvidence | PendingNpmReleasePullRequest>)
    | undefined
}

const mockState: CoordinatorMockState = {
  cachePublishSourceRunAttemptOverride: undefined,
  downloadStagedTarball: async () => undefined,
  listStagedPackages: async () => [],
  readPublishStagesEvidenceOverride: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (relativePath: string) =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const COORDINATOR_URL = resolveUrl(
  '../../../../../.vowen/scripts/npm/publish/coordinator.mts',
)
const NPM_SHARED_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/shared.mts',
)
const NPM_STAGED_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/npm/staged.mts',
)
const STAGE_CACHE_URL = resolveUrl(
  '../../../../../.vowen/scripts/npm/publish/stage-evidence-cache.mts',
)
const WORKFLOW_EVIDENCE_URL = resolveUrl(
  '../../../../../.vowen/scripts/npm/publish/workflow-evidence.mts',
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:coordinator-npm-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPublishCoordinatorMocks')]
          export async function listStagedPackages() {
            return await state.listStagedPackages()
          }
        `,
      }
    }
    if (url === 'mock:coordinator-npm-staged') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmPublishCoordinatorMocks')]
          export async function defaultDownloadStagedTarball(stageId) {
            return await state.downloadStagedTarball(stageId)
          }
        `,
      }
    }
    if (url === 'mock:coordinator-stage-cache') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(STAGE_CACHE_URL)}
          const state = globalThis[Symbol.for('vowen.test.npmPublishCoordinatorMocks')]
          export function cachePublishSourceRunAttempt(journal, runAttempt, evidence) {
            if (state.cachePublishSourceRunAttemptOverride) {
              return state.cachePublishSourceRunAttemptOverride(journal, runAttempt, evidence)
            }
            return real.cachePublishSourceRunAttempt(journal, runAttempt, evidence)
          }
        `,
      }
    }
    if (url === 'mock:coordinator-workflow-evidence') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(WORKFLOW_EVIDENCE_URL)}
          const state = globalThis[Symbol.for('vowen.test.npmPublishCoordinatorMocks')]
          export const readPublishStageEvidence = real.readPublishStageEvidence
          export async function readPublishStagesEvidence(config, journal, capture) {
            if (state.readPublishStagesEvidenceOverride) {
              return await state.readPublishStagesEvidenceOverride(config, journal, capture)
            }
            return await real.readPublishStagesEvidence(config, journal, capture)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === COORDINATOR_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === NPM_SHARED_URL) {
        return { shortCircuit: true, url: 'mock:coordinator-npm-shared' }
      }
      if (resolved.url === NPM_STAGED_URL) {
        return { shortCircuit: true, url: 'mock:coordinator-npm-staged' }
      }
      if (resolved.url === STAGE_CACHE_URL) {
        return { shortCircuit: true, url: 'mock:coordinator-stage-cache' }
      }
      if (resolved.url === WORKFLOW_EVIDENCE_URL) {
        return { shortCircuit: true, url: 'mock:coordinator-workflow-evidence' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const coordinator =
  await import('../../../../../.vowen/scripts/npm/publish/coordinator.mts')
const journalModule =
  await import('../../../../../.vowen/scripts/npm/publish/journal.mts')
const retryModule =
  await import('../../../../../.vowen/scripts/npm/publish/retry.mts')
const hashModule =
  await import('../../../../../.vowen/scripts/lib/verify-release-hashes.mts')

const {
  assertPublishContinuation,
  buildNpmPublishDispatchContext,
  buildNpmPublishIntent,
  dispatchAndWaitForNpmPublish,
  finalizeNpmPublish,
  hasReusableApprovalEvidence,
  publishVerifiedNpmRelease,
  readPublishStageEvidence,
} = coordinator
const { npmPublishJournalPath, readNpmPublishJournal, writeNpmPublishJournal } =
  journalModule
const { NpmPublishRetryError } = retryModule
const { hashTarball } = hashModule

const REPO = 'owner/repo'
const PACKAGE_NAME = 'test-pkg'
const TASK_NAME = 'Test-pkg publish'
const STAGE_ID_1 = '11111111-1111-4111-8111-111111111111'
const STAGE_ID_2 = '22222222-2222-4222-8222-222222222222'
const COORD_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SOURCE_SHA = '1234567890abcdef1234567890abcdef12345678'
const HEAD_SHA = 'abcdef1234567890abcdef1234567890abcdef12'
const TOOLING_REF = `vowen-pack-${SOURCE_SHA}`

function makeTempRepo(
  t: test.TestContext,
  options?: {
    multi?: Array<{ name: string; version: string; dir: string }>
    version?: string
  },
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-coordinator-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  if (options?.multi) {
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'workspace-root',
        private: true,
        repository: REPO,
      }),
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\n',
      'utf8',
    )
    mkdirSync(path.join(dir, '.vowen'), { recursive: true })
    writeFileSync(
      path.join(dir, '.vowen', 'npm-workspace.json'),
      JSON.stringify({
        mainPackage: options.multi[0]!.name,
        schemaVersion: 1,
      }),
      'utf8',
    )
    for (const pkg of options.multi) {
      const pkgDir = path.join(dir, pkg.dir)
      mkdirSync(pkgDir, { recursive: true })
      writeFileSync(
        path.join(pkgDir, 'package.json'),
        JSON.stringify({
          name: pkg.name,
          repository: REPO,
          version: pkg.version,
        }),
        'utf8',
      )
    }
  } else {
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: PACKAGE_NAME,
        repository: REPO,
        version: options?.version ?? '1.2.3',
      }),
      'utf8',
    )
  }
  return dir
}

function makeTarballFixture(
  rootDir: string,
  name: string,
  content: string,
): { dir: string; file: string; sha1: string; sha512: string } {
  const dir = mkdtempSync(path.join(rootDir, 'dl-'))
  const file = path.join(dir, `${name}.tgz`)
  writeFileSync(file, content, 'utf8')
  const digest = hashTarball(file)
  return {
    dir,
    file,
    sha1: digest.shasum,
    sha512: digest.integrity.slice('sha512-'.length),
  }
}

function makeSpec(
  overrides?: Partial<WorkflowDispatchSpec>,
): WorkflowDispatchSpec {
  return {
    inputs: {
      'dist-tag': 'latest',
      ...overrides?.inputs,
    },
    ref: 'main',
    workflow: 'publish-npm.yml',
    ...overrides,
    ...(overrides?.inputs
      ? {
          inputs: {
            'dist-tag': 'latest',
            ...overrides.inputs,
          },
        }
      : {}),
  }
}

function makeStageLogs(
  stages: Array<{ name: string; version: string; stageId: string }>,
  sourceSha: string = SOURCE_SHA,
): string {
  const lines = stages.map(
    s =>
      `2026-01-01T00:00:00Z + ${s.name}@${s.version} (staged with id ${s.stageId})`,
  )
  lines.push(
    `2026-01-01T00:00:01Z [bump] chore: committed ${sourceSha} (1.2.3) via the release App.`,
  )
  return lines.join('\n')
}

function makeEvidenceCapture(options: {
  logs: string
  runAttempt?: number
  runId?: number
}) {
  const runId = options.runId ?? 501
  const runAttempt = options.runAttempt ?? 1
  return async (_cmd: string, args: readonly string[]) => {
    if (
      args[0] === 'api' &&
      args[1] === `repos/${REPO}/actions/runs/${runId}`
    ) {
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({
          conclusion: 'success',
          event: 'workflow_dispatch',
          head_sha: HEAD_SHA,
          id: runId,
          run_attempt: runAttempt,
          status: 'completed',
        }),
      }
    }
    if (args[0] === 'run' && args[1] === 'view' && args.includes('--log')) {
      return {
        code: 0,
        stderr: '',
        stdout: options.logs,
      }
    }
    throw new Error(`Unexpected gh capture: ${args.join(' ')}`)
  }
}

function makeFinalizeDeps(overrides?: {
  approve?: (req: {
    expectedStage: {
      stageId: string
      name: string
      shasum?: string | undefined
      version: string
    }
  }) => Promise<unknown>
  ensureIdentity?: () => Promise<boolean>
  isPublished?: () => Promise<boolean>
  release?: () => Promise<{ detail: string; status: 'passed' | 'failed' }>
  verifyPublishedArtifact?: () => Promise<
    | { kind: 'verified' }
    | { kind: 'pending' }
    | { kind: 'mismatch'; detail: string }
  >
}) {
  const calls = {
    approve: 0,
    authorizeRelease: 0,
    ensureIdentity: 0,
    recordPublished: 0,
    release: 0,
  }
  const deps = {
    approve: (async (req: {
      expectedStage: {
        stageId: string
        name: string
        shasum?: string | undefined
        version: string
      }
    }) => {
      calls.approve += 1
      if (overrides?.approve) {
        return await overrides.approve(req)
      }
      throw new Error('approve mock not configured')
    }) as NonNullable<
      Parameters<typeof finalizeNpmPublish>[0]['deps']
    >['approve'],
    authorizeRelease: (async () => {
      calls.authorizeRelease += 1
    }) as NonNullable<
      Parameters<typeof finalizeNpmPublish>[0]['deps']
    >['authorizeRelease'],
    ensureIdentity: async () => {
      calls.ensureIdentity += 1
      return overrides?.ensureIdentity ? await overrides.ensureIdentity() : true
    },
    fetchVersionTrust: async () => ({}),
    isPublished: async () =>
      overrides?.isPublished ? await overrides.isPublished() : true,
    recordPublished: async () => {
      calls.recordPublished += 1
    },
    release: (async () => {
      calls.release += 1
      return overrides?.release
        ? await overrides.release()
        : { detail: 'ok', status: 'passed' as const }
    }) as NonNullable<
      Parameters<typeof finalizeNpmPublish>[0]['deps']
    >['release'],
    verifyPublishedArtifact: (async () =>
      overrides?.verifyPublishedArtifact
        ? await overrides.verifyPublishedArtifact()
        : { kind: 'verified' as const }) as NonNullable<
      Parameters<typeof finalizeNpmPublish>[0]['deps']
    >['verifyPublishedArtifact'],
  }
  return { calls, deps }
}

test.beforeEach(() => {
  mockState.cachePublishSourceRunAttemptOverride = undefined
  mockState.downloadStagedTarball = async () => undefined
  mockState.listStagedPackages = async () => []
  mockState.readPublishStagesEvidenceOverride = undefined
})

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('re-exports readPublishStageEvidence', () => {
  assert.equal(typeof readPublishStageEvidence, 'function')
})

test('buildNpmPublishDispatchContext and buildNpmPublishIntent handle new and existing journals', () => {
  const specWithoutRef: WorkflowDispatchSpec = {
    inputs: {},
    workflow: 'publish-npm.yml',
  }
  const freshCtx = buildNpmPublishDispatchContext(
    {
      packageName: PACKAGE_NAME,
      repository: REPO,
      spec: specWithoutRef,
      taskName: TASK_NAME,
    },
    undefined,
  )
  assert.match(
    freshCtx.coordinatorId,
    /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/u,
  )
  assert.equal(freshCtx.ref, 'default')
  assert.equal(freshCtx.title, `publish: npm (${freshCtx.coordinatorId})`)
  assert.equal(freshCtx.spec.inputs['coordinator-id'], freshCtx.coordinatorId)

  const freshIntent = buildNpmPublishIntent({
    baselineRunIds: [10, 20],
    context: freshCtx,
    packageName: PACKAGE_NAME,
    repository: REPO,
    taskName: TASK_NAME,
  })
  assert.equal(freshIntent.distTag, 'latest')
  assert.equal(freshIntent.schemaVersion, 1)

  const existingJournal: NpmPublishJournal = {
    ...freshIntent,
    coordinatorId: COORD_ID,
  }
  const reusedCtx = buildNpmPublishDispatchContext(
    {
      packageName: PACKAGE_NAME,
      repository: REPO,
      spec: makeSpec({ inputs: { 'dist-tag': 'next' }, ref: 'release' }),
      taskName: TASK_NAME,
    },
    existingJournal,
  )
  assert.equal(reusedCtx.coordinatorId, COORD_ID)
  assert.equal(reusedCtx.ref, 'release')

  const nextIntent = buildNpmPublishIntent({
    baselineRunIds: [],
    context: reusedCtx,
    packageName: PACKAGE_NAME,
    repository: REPO,
    taskName: TASK_NAME,
  })
  assert.equal(nextIntent.distTag, 'next')
})

test('dispatchAndWaitForNpmPublish dispatches a new run, polls until observed, and watches it', async t => {
  const cwd = makeTempRepo(t)
  const spec = makeSpec()
  let listCalls = 0
  let dispatchCalls = 0
  let viewCalls = 0
  let waitCalls = 0
  let dispatchedTitle = ''

  const result = await dispatchAndWaitForNpmPublish({
    cwd,
    deps: {
      capture: async (_cmd, args) => {
        if (args[0] === 'run' && args[1] === 'list') {
          listCalls += 1
          if (listCalls === 1) {
            return {
              code: 0,
              stderr: '',
              stdout: JSON.stringify([
                { databaseId: 100, event: 'workflow_dispatch', name: 'other' },
                { event: 'workflow_dispatch', name: 'missing-id' },
                'not-an-object',
              ]),
            }
          }
          if (listCalls === 2) {
            return {
              code: 0,
              stderr: '',
              stdout: JSON.stringify([
                { databaseId: 100, event: 'workflow_dispatch', name: 'other' },
              ]),
            }
          }
          return {
            code: 0,
            stderr: '',
            stdout: JSON.stringify([
              { databaseId: 100, event: 'workflow_dispatch', name: 'other' },
              {
                databaseId: 202,
                event: 'workflow_dispatch',
                name: dispatchedTitle,
              },
            ]),
          }
        }
        if (args[0] === 'run' && args[1] === 'view') {
          viewCalls += 1
          return {
            code: 0,
            stderr: '',
            stdout: JSON.stringify({
              conclusion: 'success',
              databaseId: 202,
              event: 'workflow_dispatch',
              headSha: HEAD_SHA,
              name: dispatchedTitle,
              status: 'completed',
            }),
          }
        }
        throw new Error(`Unexpected capture: ${args.join(' ')}`)
      },
      dispatch: async dispatchedSpec => {
        dispatchCalls += 1
        dispatchedTitle = `publish: npm (${dispatchedSpec.inputs['coordinator-id']})`
        return 0
      },
      wait: async () => {
        waitCalls += 1
      },
    },
    packageName: PACKAGE_NAME,
    repository: REPO,
    spec,
    taskName: TASK_NAME,
  })

  assert.deepEqual(result, { headSha: HEAD_SHA, runId: 202 })
  assert.equal(dispatchCalls, 1)
  assert.equal(listCalls, 3)
  assert.equal(viewCalls, 1)
  assert.equal(waitCalls, 1)

  const persisted = readNpmPublishJournal(cwd)
  assert.equal(persisted?.dispatchRunId, 202)
  assert.deepEqual(persisted?.baselineRunIds, [100])
})

test('dispatchAndWaitForNpmPublish archives a completed journal before dispatching a new publish', async t => {
  const cwd = makeTempRepo(t)
  const spec = makeSpec()
  const oldCtx = buildNpmPublishDispatchContext(
    {
      packageName: PACKAGE_NAME,
      repository: REPO,
      spec,
      taskName: TASK_NAME,
    },
    undefined,
  )
  const oldJournal: NpmPublishJournal = {
    ...buildNpmPublishIntent({
      baselineRunIds: [50],
      context: oldCtx,
      packageName: PACKAGE_NAME,
      repository: REPO,
      taskName: TASK_NAME,
    }),
    approved: true,
    dispatchRunId: 51,
    published: true,
    sourceSha: SOURCE_SHA,
    stageId: STAGE_ID_1,
    stageSha1: 'a'.repeat(40),
    stageSha512: `${'A'.repeat(86)}==`,
    targetVersion: '1.2.3',
  }
  writeNpmPublishJournal(cwd, oldJournal)

  let dispatchedTitle = ''
  const result = await dispatchAndWaitForNpmPublish({
    cwd,
    deps: {
      capture: async (_cmd, args) => {
        if (args[0] === 'run' && args[1] === 'list') {
          if (!dispatchedTitle) {
            return { code: 0, stderr: '', stdout: '[]' }
          }
          return {
            code: 0,
            stderr: '',
            stdout: JSON.stringify([
              {
                databaseId: 303,
                event: 'workflow_dispatch',
                name: dispatchedTitle,
              },
            ]),
          }
        }
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            conclusion: 'success',
            databaseId: 303,
            event: 'workflow_dispatch',
            headSha: HEAD_SHA,
            name: dispatchedTitle,
            status: 'completed',
          }),
        }
      },
      dispatch: async s => {
        dispatchedTitle = `publish: npm (${s.inputs['coordinator-id']})`
        return 0
      },
      wait: async () => {},
    },
    packageName: PACKAGE_NAME,
    repository: REPO,
    spec,
    taskName: TASK_NAME,
  })

  assert.equal(result.runId, 303)
  assert.equal(
    existsSync(
      path.join(
        path.dirname(npmPublishJournalPath(cwd)),
        'completed',
        `${oldCtx.coordinatorId}.json`,
      ),
    ),
    true,
  )
})

test('dispatchAndWaitForNpmPublish covers default wait fallback and error paths during dispatch', async t => {
  const cwd = makeTempRepo(t)
  const spec = makeSpec()

  await assert.rejects(
    dispatchAndWaitForNpmPublish({
      cwd,
      deps: {
        capture: async () => ({ code: 1, stderr: 'boom', stdout: '' }),
        dispatch: async () => 0,
        wait: async () => {},
      },
      packageName: PACKAGE_NAME,
      repository: REPO,
      spec,
      taskName: TASK_NAME,
    }),
    /Could not inspect publish workflow runs\./,
  )

  await assert.rejects(
    dispatchAndWaitForNpmPublish({
      cwd,
      deps: {
        capture: async () => ({ code: 0, stderr: '', stdout: '{"bad":true}' }),
        dispatch: async () => 0,
        wait: async () => {},
      },
      packageName: PACKAGE_NAME,
      repository: REPO,
      spec,
      taskName: TASK_NAME,
    }),
    /GitHub returned an invalid publish workflow run list\./,
  )

  // Immediate success omitting deps.wait so the default wait initializer is covered.
  let title = ''
  const quick = await dispatchAndWaitForNpmPublish({
    cwd,
    deps: {
      capture: async (_cmd, args) => {
        if (args[0] === 'run' && args[1] === 'list') {
          return {
            code: 0,
            stderr: '',
            stdout: title
              ? JSON.stringify([
                  { databaseId: 404, event: 'workflow_dispatch', name: title },
                ])
              : '[]',
          }
        }
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            conclusion: 'success',
            databaseId: 404,
            event: 'workflow_dispatch',
            headSha: HEAD_SHA,
            name: title,
            status: 'completed',
          }),
        }
      },
      dispatch: async s => {
        title = `publish: npm (${s.inputs['coordinator-id']})`
        return 0
      },
    },
    packageName: PACKAGE_NAME,
    repository: REPO,
    spec,
    taskName: TASK_NAME,
  })
  assert.equal(quick.runId, 404)
})

test('dispatchAndWaitForNpmPublish handles mismatched journals, dispatch failures, ambiguous runs, and unobservable runs', async t => {
  const cwd = makeTempRepo(t)
  const spec = makeSpec()
  const ctx = buildNpmPublishDispatchContext(
    {
      packageName: PACKAGE_NAME,
      repository: REPO,
      spec,
      taskName: TASK_NAME,
    },
    undefined,
  )
  const journal = buildNpmPublishIntent({
    baselineRunIds: [],
    context: ctx,
    packageName: PACKAGE_NAME,
    repository: REPO,
    taskName: TASK_NAME,
  })
  writeNpmPublishJournal(cwd, journal)

  // Different packageName fails publishJournalMatches
  await assert.rejects(
    dispatchAndWaitForNpmPublish({
      cwd,
      deps: {
        capture: async () => ({ code: 0, stderr: '', stdout: '[]' }),
        dispatch: async () => 0,
        wait: async () => {},
      },
      packageName: 'other-pkg',
      repository: REPO,
      spec,
      taskName: TASK_NAME,
    }),
    /A different npm publish is journaled in this checkout\./,
  )

  // Resuming an un-dispatched journal when the run appears on the first poll skips dispatch
  let dispatchCalls = 0
  const resumed = await dispatchAndWaitForNpmPublish({
    cwd,
    deps: {
      capture: async (_cmd, args) => {
        if (args[0] === 'run' && args[1] === 'list') {
          return {
            code: 0,
            stderr: '',
            stdout: JSON.stringify([
              { databaseId: 505, event: 'workflow_dispatch', name: ctx.title },
            ]),
          }
        }
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            conclusion: 'success',
            databaseId: 505,
            event: 'workflow_dispatch',
            headSha: HEAD_SHA,
            name: ctx.title,
            status: 'completed',
          }),
        }
      },
      dispatch: async () => {
        dispatchCalls += 1
        return 0
      },
      wait: async () => {},
    },
    packageName: PACKAGE_NAME,
    repository: REPO,
    spec,
    taskName: TASK_NAME,
  })
  assert.equal(resumed.runId, 505)
  assert.equal(dispatchCalls, 0)

  // Reset journal without dispatchRunId for ambiguous / dispatch error / unobservable tests
  writeNpmPublishJournal(cwd, journal)

  // Ambiguous existing runs throw multipleMessage
  await assert.rejects(
    dispatchAndWaitForNpmPublish({
      cwd,
      deps: {
        capture: async () => ({
          code: 0,
          stderr: '',
          stdout: JSON.stringify([
            { databaseId: 1, event: 'workflow_dispatch', name: ctx.title },
            { databaseId: 2, event: 'workflow_dispatch', name: ctx.title },
          ]),
        }),
        dispatch: async () => 0,
        wait: async () => {},
      },
      packageName: PACKAGE_NAME,
      repository: REPO,
      spec,
      taskName: TASK_NAME,
    }),
    /Multiple new publish runs match this task; refusing ambiguous continuation\./,
  )

  // Dispatch failure throws when run not yet observed
  await assert.rejects(
    dispatchAndWaitForNpmPublish({
      cwd,
      deps: {
        capture: async () => ({ code: 0, stderr: '', stdout: '[]' }),
        dispatch: async () => 1,
        wait: async () => {},
      },
      packageName: PACKAGE_NAME,
      repository: REPO,
      spec,
      taskName: TASK_NAME,
    }),
    /Could not dispatch publish-npm\.yml\./,
  )

  // Never observed after dispatch (24 attempts each) throws unobservable error
  let dispatches = 0
  await assert.rejects(
    dispatchAndWaitForNpmPublish({
      cwd,
      deps: {
        capture: async () => ({ code: 0, stderr: '', stdout: '[]' }),
        dispatch: async () => {
          dispatches += 1
          return 0
        },
        wait: async () => {},
      },
      packageName: PACKAGE_NAME,
      repository: REPO,
      spec,
      taskName: TASK_NAME,
    }),
    /Dispatched publish workflow run was not observable; rerun to resume by task name\./,
  )
  assert.equal(dispatches, 1)
})

test('dispatchAndWaitForNpmPublish handles pendingPullRequest resume with and without dispatchRunId', async t => {
  const cwd = makeTempRepo(t)
  const initialSpec = makeSpec()
  const ctx = buildNpmPublishDispatchContext(
    {
      packageName: PACKAGE_NAME,
      repository: REPO,
      spec: initialSpec,
      taskName: TASK_NAME,
    },
    undefined,
  )
  const baseJournal = buildNpmPublishIntent({
    baselineRunIds: [11],
    context: ctx,
    packageName: PACKAGE_NAME,
    repository: REPO,
    taskName: TASK_NAME,
  })
  writeNpmPublishJournal(cwd, {
    ...baseJournal,
    dispatchRunId: 22,
    pendingPullRequest: 'https://github.com/owner/repo/pull/7',
  })

  // Invalid resume spec (missing coverage-tooling-ref) does not match
  await assert.rejects(
    dispatchAndWaitForNpmPublish({
      cwd,
      deps: {
        capture: async () => ({ code: 0, stderr: '', stdout: '[]' }),
        dispatch: async () => 0,
        wait: async () => {},
      },
      packageName: PACKAGE_NAME,
      repository: REPO,
      spec: makeSpec({ inputs: { 'resume-publish': 'true' } }),
      taskName: TASK_NAME,
    }),
    /A different npm publish is journaled in this checkout\./,
  )

  // Valid resume spec promotes dispatchRunId into baselineRunIds and dispatches
  const resumeSpec = makeSpec({
    inputs: {
      'coverage-tooling-ref': TOOLING_REF,
      'resume-publish': 'true',
    },
    ref: 'main',
  })
  const resumed1 = await dispatchAndWaitForNpmPublish({
    cwd,
    deps: {
      capture: async (_cmd, args) => {
        if (args[0] === 'run' && args[1] === 'list') {
          return {
            code: 0,
            stderr: '',
            stdout: JSON.stringify([
              { databaseId: 22, event: 'workflow_dispatch', name: ctx.title },
              { databaseId: 33, event: 'workflow_dispatch', name: ctx.title },
            ]),
          }
        }
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            conclusion: 'success',
            databaseId: 33,
            event: 'workflow_dispatch',
            headSha: HEAD_SHA,
            name: ctx.title,
            status: 'completed',
          }),
        }
      },
      dispatch: async () => 0,
      wait: async () => {},
    },
    packageName: PACKAGE_NAME,
    repository: REPO,
    spec: resumeSpec,
    taskName: TASK_NAME,
  })
  assert.equal(resumed1.runId, 33)
  const journalAfter1 = readNpmPublishJournal(cwd)
  assert.deepEqual(journalAfter1?.baselineRunIds, [11, 22])
  assert.equal(journalAfter1?.resumePublish, true)
  assert.equal(journalAfter1?.coverageToolingRef, TOOLING_REF)
  assert.equal(journalAfter1?.pendingPullRequest, undefined)

  // Also test pendingPullRequest resume when dispatchRunId was undefined
  writeNpmPublishJournal(cwd, {
    ...baseJournal,
    dispatchRunId: undefined,
    pendingPullRequest: 'https://github.com/owner/repo/pull/8',
  })
  const resumed2 = await dispatchAndWaitForNpmPublish({
    cwd,
    deps: {
      capture: async (_cmd, args) => {
        if (args[0] === 'run' && args[1] === 'list') {
          return {
            code: 0,
            stderr: '',
            stdout: JSON.stringify([
              { databaseId: 44, event: 'workflow_dispatch', name: ctx.title },
            ]),
          }
        }
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            conclusion: 'success',
            databaseId: 44,
            event: 'workflow_dispatch',
            headSha: HEAD_SHA,
            name: ctx.title,
            status: 'completed',
          }),
        }
      },
      dispatch: async () => 0,
      wait: async () => {},
    },
    packageName: PACKAGE_NAME,
    repository: REPO,
    spec: resumeSpec,
    taskName: TASK_NAME,
  })
  assert.equal(resumed2.runId, 44)
  assert.deepEqual(readNpmPublishJournal(cwd)?.baselineRunIds, [11])
})

test('assertPublishContinuation and hasReusableApprovalEvidence validate identity and digests', () => {
  const validJournal: NpmPublishJournal = {
    baselineRunIds: [],
    coordinatorId: COORD_ID,
    dispatchRunId: 77,
    distTag: 'latest',
    ref: 'main',
    repository: 'Owner/Repo',
    schemaVersion: 1,
    sourceSha: SOURCE_SHA,
    specHash: 'b'.repeat(64),
    stageId: STAGE_ID_1,
    stageSha1: 'c'.repeat(40),
    stageSha512: `${'A'.repeat(86)}==`,
    targetVersion: '1.2.3',
    taskName: TASK_NAME,
  }

  assertPublishContinuation(validJournal, 'owner/repo', 77)
  assert.throws(
    () => assertPublishContinuation(undefined, REPO, 77),
    /Publish continuation does not match the persisted dispatch identity\./,
  )
  assert.throws(
    () => assertPublishContinuation(validJournal, REPO, 78),
    /Publish continuation does not match the persisted dispatch identity\./,
  )
  assert.throws(
    () => assertPublishContinuation(validJournal, 'other/repo', 77),
    /Publish continuation does not match the persisted dispatch identity\./,
  )

  assert.equal(hasReusableApprovalEvidence(validJournal, 77, SOURCE_SHA), true)
  assert.equal(hasReusableApprovalEvidence(validJournal, 78, SOURCE_SHA), false)
  assert.equal(
    hasReusableApprovalEvidence(validJournal, 77, 'd'.repeat(40)),
    false,
  )
  assert.equal(
    hasReusableApprovalEvidence(
      { ...validJournal, stageSha512: undefined },
      77,
      SOURCE_SHA,
    ),
    false,
  )
  assert.equal(
    hasReusableApprovalEvidence(
      { ...validJournal, stageSha512: 'not-sha512' },
      77,
      SOURCE_SHA,
    ),
    false,
  )
})

test('finalizeNpmPublish handles already-published journals and pending pull requests', async t => {
  const cwd = makeTempRepo(t)
  const baseJournal: NpmPublishJournal = {
    approved: true,
    baselineRunIds: [],
    coordinatorId: COORD_ID,
    dispatchRunId: 501,
    distTag: 'latest',
    packageName: PACKAGE_NAME,
    published: true,
    ref: 'main',
    repository: REPO,
    schemaVersion: 1,
    sourceSha: SOURCE_SHA,
    specHash: 'b'.repeat(64),
    stageId: STAGE_ID_1,
    stageSha1: 'c'.repeat(40),
    stageSha512: `${'A'.repeat(86)}==`,
    targetVersion: '1.2.3',
    taskName: TASK_NAME,
  }
  writeNpmPublishJournal(cwd, baseJournal)

  const already = await finalizeNpmPublish({
    cwd,
    packageName: PACKAGE_NAME,
    repository: REPO,
    runId: 501,
  })
  assert.deepEqual(already, { kind: 'published' })

  writeNpmPublishJournal(cwd, {
    ...baseJournal,
    approved: false,
    published: false,
    sourceSha: undefined,
    stageId: undefined,
    stageSha1: undefined,
    stageSha512: undefined,
    targetVersion: undefined,
  })
  const prUrl = `https://github.com/${REPO}/pull/42`
  const prResult = await finalizeNpmPublish({
    cwd,
    deps: {
      capture: makeEvidenceCapture({
        logs: `[publish:npm] merge the release reservation PR, then dispatch publish-npm.yml from the default branch with resume-publish=true: ${prUrl}`,
      }),
    },
    packageName: PACKAGE_NAME,
    repository: REPO,
    runId: 501,
  })
  assert.deepEqual(prResult, { kind: 'pending-pull-request', url: prUrl })
  assert.equal(readNpmPublishJournal(cwd)?.pendingPullRequest, prUrl)
})

test('finalizeNpmPublish completes full single-package stage, capture, approve, and publish', async t => {
  const cwd = makeTempRepo(t)
  const fixture = makeTarballFixture(cwd, PACKAGE_NAME, 'tarball-bytes-v1')
  writeNpmPublishJournal(cwd, {
    baselineRunIds: [],
    coordinatorId: COORD_ID,
    dispatchRunId: 501,
    distTag: 'latest',
    ref: 'main',
    repository: REPO,
    schemaVersion: 1,
    specHash: 'b'.repeat(64),
    taskName: TASK_NAME,
  })

  mockState.listStagedPackages = async () => [
    {
      name: PACKAGE_NAME,
      shasum: fixture.sha1,
      stageId: STAGE_ID_1,
      version: '1.2.3',
    },
  ]
  mockState.downloadStagedTarball = async () => fixture.file

  const { calls, deps } = makeFinalizeDeps({
    approve: async req => ({
      registry: {
        integrity: `sha512-${fixture.sha512}`,
        published: true,
      },
      stage: req.expectedStage,
      status: 'approved',
    }),
  })
  const capture = makeEvidenceCapture({
    logs: makeStageLogs([
      { name: PACKAGE_NAME, stageId: STAGE_ID_1, version: '1.2.3' },
    ]),
  })

  const result = await finalizeNpmPublish({
    cwd,
    deps: { ...deps, capture },
    packageName: PACKAGE_NAME,
    repository: REPO,
    runId: 501,
  })
  assert.deepEqual(result, { kind: 'published' })
  assert.equal(calls.ensureIdentity, 1)
  assert.equal(calls.approve, 1)
  assert.equal(calls.authorizeRelease, 1)
  assert.equal(calls.release, 1)
  assert.equal(calls.recordPublished, 1)
  assert.equal(existsSync(fixture.dir), false)

  const saved = readNpmPublishJournal(cwd)
  assert.equal(saved?.published, true)
  assert.equal(saved?.approved, true)
  assert.equal(saved?.stageId, STAGE_ID_1)
  assert.equal(saved?.stageSha1, fixture.sha1)
  assert.equal(saved?.stageSha512, fixture.sha512)
  assert.equal(saved?.completedStages?.length, 1)
})

test('finalizeNpmPublish handles stage capture, identity, and approval failure branches', async t => {
  const cwd = makeTempRepo(t)
  const capture = makeEvidenceCapture({
    logs: makeStageLogs([
      { name: PACKAGE_NAME, stageId: STAGE_ID_1, version: '1.2.3' },
    ]),
  })
  const baseJournal: NpmPublishJournal = {
    baselineRunIds: [],
    coordinatorId: COORD_ID,
    dispatchRunId: 501,
    distTag: 'latest',
    packageName: PACKAGE_NAME,
    ref: 'main',
    repository: REPO,
    schemaVersion: 1,
    specHash: 'b'.repeat(64),
    stageId: STAGE_ID_1,
    targetVersion: '1.2.3',
    taskName: TASK_NAME,
  }

  // 1. cachePublishSourceRunAttempt returning undefined
  writeNpmPublishJournal(cwd, baseJournal)
  mockState.cachePublishSourceRunAttemptOverride = ():
    | NpmPublishJournal
    | undefined => undefined
  await assert.rejects(
    finalizeNpmPublish({
      cwd,
      deps: { ...makeFinalizeDeps().deps, capture },
      packageName: PACKAGE_NAME,
      repository: REPO,
      runId: 501,
    }),
    /Could not bind test-pkg stage evidence to its run attempt\./,
  )
  mockState.cachePublishSourceRunAttemptOverride = undefined

  // 2. ensureIdentity returns false -> NPM_AUTH_REQUIRED
  writeNpmPublishJournal(cwd, baseJournal)
  await assert.rejects(
    finalizeNpmPublish({
      cwd,
      deps: {
        ...makeFinalizeDeps({ ensureIdentity: async () => false }).deps,
        capture,
      },
      packageName: PACKAGE_NAME,
      repository: REPO,
      runId: 501,
    }),
    error =>
      error instanceof NpmPublishRetryError &&
      error.code === 'NPM_AUTH_REQUIRED' &&
      error.retryable === false,
  )

  // 3. listStagedPackages returns no matching entry -> NPM_STAGE_UNAVAILABLE
  mockState.listStagedPackages = async () => []
  await assert.rejects(
    finalizeNpmPublish({
      cwd,
      deps: { ...makeFinalizeDeps().deps, capture },
      packageName: PACKAGE_NAME,
      repository: REPO,
      runId: 501,
    }),
    error =>
      error instanceof NpmPublishRetryError &&
      error.code === 'NPM_STAGE_UNAVAILABLE' &&
      error.retryable === true,
  )

  // 4. sameActiveStage with mismatched persisted stageSha1
  writeNpmPublishJournal(cwd, { ...baseJournal, stageSha1: '0'.repeat(40) })
  mockState.listStagedPackages = async () => [
    {
      name: PACKAGE_NAME,
      shasum: 'f'.repeat(40),
      stageId: STAGE_ID_1,
      version: '1.2.3',
    },
  ]
  await assert.rejects(
    finalizeNpmPublish({
      cwd,
      deps: { ...makeFinalizeDeps().deps, capture },
      packageName: PACKAGE_NAME,
      repository: REPO,
      runId: 501,
    }),
    /Current staged SHA-1 differs from the persisted stage identity\./,
  )

  // 5. sameActiveStage with matching persisted stageSha1, download returns undefined -> NPM_STAGE_DOWNLOAD_UNAVAILABLE
  writeNpmPublishJournal(cwd, { ...baseJournal, stageSha1: 'f'.repeat(40) })
  mockState.downloadStagedTarball = async () => undefined
  await assert.rejects(
    finalizeNpmPublish({
      cwd,
      deps: { ...makeFinalizeDeps().deps, capture },
      packageName: PACKAGE_NAME,
      repository: REPO,
      runId: 501,
    }),
    error =>
      error instanceof NpmPublishRetryError &&
      error.code === 'NPM_STAGE_DOWNLOAD_UNAVAILABLE' &&
      error.retryable === true,
  )

  // 6. downloaded tarball sha1 mismatch -> error & cleanup
  const wrongTarball = makeTarballFixture(cwd, 'wrong', 'actual-bytes')
  mockState.downloadStagedTarball = async () => wrongTarball.file
  await assert.rejects(
    finalizeNpmPublish({
      cwd,
      deps: { ...makeFinalizeDeps().deps, capture },
      packageName: PACKAGE_NAME,
      repository: REPO,
      runId: 501,
    }),
    /Downloaded staged bytes do not match npm stage SHA-1\./,
  )
  assert.equal(existsSync(wrongTarball.dir), false)

  // 7. approval proof mismatch during approveNpmStage
  const goodTarball = makeTarballFixture(cwd, 'good', 'good-bytes')
  writeNpmPublishJournal(cwd, baseJournal)
  mockState.listStagedPackages = async () => [
    {
      name: PACKAGE_NAME,
      shasum: goodTarball.sha1,
      stageId: STAGE_ID_1,
      version: '1.2.3',
    },
  ]
  mockState.downloadStagedTarball = async () => goodTarball.file
  await assert.rejects(
    finalizeNpmPublish({
      cwd,
      deps: {
        ...makeFinalizeDeps({
          approve: async req => ({
            stage: req.expectedStage,
            status: 'refused',
          }),
        }).deps,
        capture,
      },
      packageName: PACKAGE_NAME,
      repository: REPO,
      runId: 501,
    }),
    /Approval did not complete for test-pkg@1\.2\.3\./,
  )
})

test('finalizeNpmPublish resumes approval with reusable evidence (unapproved, failed, and already approved)', async t => {
  const cwd = makeTempRepo(t)
  const capture = makeEvidenceCapture({
    logs: makeStageLogs([
      { name: PACKAGE_NAME, stageId: STAGE_ID_1, version: '1.2.3' },
    ]),
  })
  const sha1 = crypto.createHash('sha1').update('x').digest('hex')
  const sha512 = crypto.createHash('sha512').update('x').digest('base64')
  const reusableJournal: NpmPublishJournal = {
    approved: false,
    baselineRunIds: [],
    coordinatorId: COORD_ID,
    dispatchRunId: 501,
    distTag: 'latest',
    packageName: PACKAGE_NAME,
    ref: 'main',
    repository: REPO,
    schemaVersion: 1,
    sourceSha: SOURCE_SHA,
    specHash: 'b'.repeat(64),
    stageId: STAGE_ID_1,
    stageSha1: sha1,
    stageSha512: sha512,
    targetVersion: '1.2.3',
    taskName: TASK_NAME,
  }

  // Fails when approval continuation does not verify
  writeNpmPublishJournal(cwd, reusableJournal)
  await assert.rejects(
    finalizeNpmPublish({
      cwd,
      deps: {
        ...makeFinalizeDeps({
          approve: async req => ({
            registry: { integrity: 'sha512-wrong', published: true },
            stage: req.expectedStage,
            status: 'approved',
          }),
        }).deps,
        capture,
      },
      packageName: PACKAGE_NAME,
      repository: REPO,
      runId: 501,
    }),
    /Approval continuation did not verify test-pkg@1\.2\.3\./,
  )

  // Succeeds with status: already-published
  const { calls: calls1, deps: deps1 } = makeFinalizeDeps({
    approve: async req => ({
      registry: { integrity: `sha512-${sha512}`, published: true },
      stage: req.expectedStage,
      status: 'already-published',
    }),
  })
  const res1 = await finalizeNpmPublish({
    cwd,
    deps: { ...deps1, capture },
    packageName: PACKAGE_NAME,
    repository: REPO,
    runId: 501,
  })
  assert.deepEqual(res1, { kind: 'published' })
  assert.equal(calls1.approve, 1)

  // Already approved skips both ensureIdentity and approve
  writeNpmPublishJournal(cwd, { ...reusableJournal, approved: true })
  const { calls: calls2, deps: deps2 } = makeFinalizeDeps()
  const res2 = await finalizeNpmPublish({
    cwd,
    deps: { ...deps2, capture },
    packageName: PACKAGE_NAME,
    repository: REPO,
    runId: 501,
  })
  assert.deepEqual(res2, { kind: 'published' })
  assert.equal(calls2.ensureIdentity, 0)
  assert.equal(calls2.approve, 0)
})

test('finalizeNpmPublish handles multi-package completedStages resume, all-completed, mismatch, and empty stages', async t => {
  const cwd = makeTempRepo(t, {
    multi: [
      { dir: 'packages/pkg-a', name: '@scope/pkg-a', version: '1.2.3' },
      { dir: 'packages/pkg-b', name: '@scope/pkg-b', version: '1.2.3' },
    ],
  })
  const capture = makeEvidenceCapture({
    logs: makeStageLogs([
      { name: '@scope/pkg-a', stageId: STAGE_ID_1, version: '1.2.3' },
      { name: '@scope/pkg-b', stageId: STAGE_ID_2, version: '1.2.3' },
    ]),
  })
  const fixtureA = makeTarballFixture(cwd, 'pkg-a', 'bytes-a')
  const fixtureB = makeTarballFixture(cwd, 'pkg-b', 'bytes-b')
  const completedA = {
    name: '@scope/pkg-a',
    sourceSha: SOURCE_SHA,
    stageId: STAGE_ID_1,
    stageSha1: fixtureA.sha1,
    stageSha512: fixtureA.sha512,
    version: '1.2.3',
  }
  const completedB = {
    name: '@scope/pkg-b',
    sourceSha: SOURCE_SHA,
    stageId: STAGE_ID_2,
    stageSha1: fixtureB.sha1,
    stageSha512: fixtureB.sha512,
    version: '1.2.3',
  }

  // 1. First stage already completed, second stage runs
  writeNpmPublishJournal(cwd, {
    baselineRunIds: [],
    completedStages: [completedA],
    coordinatorId: COORD_ID,
    dispatchRunId: 501,
    distTag: 'latest',
    ref: 'main',
    repository: REPO,
    schemaVersion: 1,
    specHash: 'b'.repeat(64),
    taskName: TASK_NAME,
  })
  mockState.listStagedPackages = async () => [
    {
      name: '@scope/pkg-b',
      shasum: fixtureB.sha1,
      stageId: STAGE_ID_2,
      version: '1.2.3',
    },
  ]
  mockState.downloadStagedTarball = async () => fixtureB.file
  const { calls: c1, deps: d1 } = makeFinalizeDeps({
    approve: async req => ({
      registry: { integrity: `sha512-${fixtureB.sha512}`, published: true },
      stage: req.expectedStage,
      status: 'approved',
    }),
  })
  const partialResume = await finalizeNpmPublish({
    cwd,
    deps: { ...d1, capture },
    packageName: '@scope/pkg-a',
    repository: REPO,
    runId: 501,
  })
  assert.deepEqual(partialResume, { kind: 'published' })
  assert.equal(c1.approve, 1)
  assert.equal(readNpmPublishJournal(cwd)?.completedStages?.length, 2)

  // 2. All stages already in completedStages (lastProof is undefined, falls back to completed.at(-1))
  writeNpmPublishJournal(cwd, {
    baselineRunIds: [],
    completedStages: [completedA, completedB],
    coordinatorId: COORD_ID,
    dispatchRunId: 501,
    distTag: 'latest',
    published: false,
    ref: 'main',
    repository: REPO,
    schemaVersion: 1,
    specHash: 'b'.repeat(64),
    taskName: TASK_NAME,
  })
  const { calls: c2, deps: d2 } = makeFinalizeDeps()
  const allCompleted = await finalizeNpmPublish({
    cwd,
    deps: { ...d2, capture },
    packageName: '@scope/pkg-a',
    repository: REPO,
    runId: 501,
  })
  assert.deepEqual(allCompleted, { kind: 'published' })
  assert.equal(c2.approve, 0)
  assert.equal(readNpmPublishJournal(cwd)?.packageName, '@scope/pkg-b')

  // 3. Extra unknown stage in completedStages triggers completed.size !== publishStages.stages.length
  writeNpmPublishJournal(cwd, {
    baselineRunIds: [],
    completedStages: [
      completedA,
      completedB,
      { ...completedB, name: '@scope/extra' },
    ],
    coordinatorId: COORD_ID,
    dispatchRunId: 501,
    distTag: 'latest',
    published: false,
    ref: 'main',
    repository: REPO,
    schemaVersion: 1,
    specHash: 'b'.repeat(64),
    taskName: TASK_NAME,
  })
  await assert.rejects(
    finalizeNpmPublish({
      cwd,
      deps: { ...makeFinalizeDeps().deps, capture },
      packageName: '@scope/pkg-a',
      repository: REPO,
      runId: 501,
    }),
    /Not every announced workspace package was finalized\./,
  )

  // 4. Empty stages list triggers "No workspace package stage was finalized."
  writeNpmPublishJournal(cwd, {
    baselineRunIds: [],
    coordinatorId: COORD_ID,
    dispatchRunId: 501,
    distTag: 'latest',
    published: false,
    ref: 'main',
    repository: REPO,
    schemaVersion: 1,
    specHash: 'b'.repeat(64),
    taskName: TASK_NAME,
  })
  mockState.readPublishStagesEvidenceOverride = async () => ({
    kind: 'stages',
    runAttempt: 1,
    stages: [],
  })
  await assert.rejects(
    finalizeNpmPublish({
      cwd,
      deps: { ...makeFinalizeDeps().deps, capture },
      packageName: '@scope/pkg-a',
      repository: REPO,
      runId: 501,
    }),
    /No workspace package stage was finalized\./,
  )
})

test('publishVerifiedNpmRelease handles pending, mismatch, release failure, and default markPublished', async t => {
  const cwd = makeTempRepo(t)
  const sha1 = 'a'.repeat(40)
  const sha512 = `${'B'.repeat(86)}==`
  const journal: NpmPublishJournal = {
    approved: true,
    baselineRunIds: [],
    coordinatorId: COORD_ID,
    dispatchRunId: 501,
    distTag: 'latest',
    packageName: `@scope/${PACKAGE_NAME}`,
    ref: 'main',
    repository: REPO,
    schemaVersion: 1,
    sourceSha: SOURCE_SHA,
    specHash: 'b'.repeat(64),
    stageId: STAGE_ID_1,
    stageSha1: sha1,
    stageSha512: sha512,
    targetVersion: '1.2.3',
    taskName: TASK_NAME,
  }
  const proof = {
    journal,
    sourceSha: SOURCE_SHA,
    stageId: STAGE_ID_1,
    stageName: `@scope/${PACKAGE_NAME}`,
    stageSha1: sha1,
    stageSha512: sha512,
    stageVersion: '1.2.3',
  }

  await assert.rejects(
    publishVerifiedNpmRelease(
      { cwd, packageName: proof.stageName, repository: REPO },
      proof,
      makeFinalizeDeps({ isPublished: async () => false }).deps,
    ),
    error =>
      error instanceof NpmPublishRetryError &&
      error.code === 'NPM_REGISTRY_PENDING' &&
      error.retryable === true,
  )

  await assert.rejects(
    publishVerifiedNpmRelease(
      { cwd, packageName: proof.stageName, repository: REPO },
      proof,
      makeFinalizeDeps({
        verifyPublishedArtifact: async () => ({ kind: 'pending' }),
      }).deps,
    ),
    error =>
      error instanceof NpmPublishRetryError &&
      error.code === 'NPM_REGISTRY_PENDING' &&
      error.retryable === true,
  )

  await assert.rejects(
    publishVerifiedNpmRelease(
      { cwd, packageName: proof.stageName, repository: REPO },
      proof,
      makeFinalizeDeps({
        verifyPublishedArtifact: async () => ({
          detail: 'digest mismatch',
          kind: 'mismatch',
        }),
      }).deps,
    ),
    /Public npm release verification failed: digest mismatch\./,
  )

  await assert.rejects(
    publishVerifiedNpmRelease(
      { cwd, packageName: proof.stageName, repository: REPO },
      proof,
      makeFinalizeDeps({
        release: async () => ({ detail: 'release failed', status: 'failed' }),
      }).deps,
    ),
    /release failed/,
  )

  // Default options (markPublished !== false) marks the journal published
  const { calls, deps } = makeFinalizeDeps()
  await publishVerifiedNpmRelease(
    { cwd, packageName: proof.stageName, repository: REPO },
    proof,
    deps,
  )
  assert.equal(calls.authorizeRelease, 1)
  assert.equal(calls.release, 1)
  assert.equal(calls.recordPublished, 1)
  const persisted = readNpmPublishJournal(cwd)
  assert.equal(persisted?.published, true)
  assert.equal(persisted?.approved, true)
  assert.equal(persisted?.stageId, STAGE_ID_1)
})
