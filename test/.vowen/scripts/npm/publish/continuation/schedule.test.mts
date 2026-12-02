import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  readNpmPublishJournal,
  writeNpmPublishJournal,
} from '../../../../../../.vowen/scripts/npm/publish/journal.mts'
import type { NpmPublishJournal } from '../../../../../../.vowen/scripts/npm/publish/journal.mts'
import {
  npmContinuationId,
  readNpmContinuationState,
  writeNpmContinuationState,
} from '../../../../../../.vowen/scripts/npm/publish/continuation/state.mts'
import type { NpmContinuationState } from '../../../../../../.vowen/scripts/npm/publish/continuation/state.mts'

const MOCK_KEY = Symbol.for('vowen.test.continuationScheduleMocks')

interface ScheduleMockState {
  logs: string[]
  captureHandler: (
    command: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
  registerCalls: Array<{ cwd: string; state: NpmContinuationState }>
}

const mockState: ScheduleMockState = {
  logs: [],
  captureHandler: async () => ({ code: 1, stdout: '' }),
  registerCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:schedule-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.continuationScheduleMocks')]
          export const logger = {
            log(msg) { state.logs.push(String(msg)) },
          }
          export async function runCapture(command, args, cwd) {
            return state.captureHandler(command, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:schedule-service') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.continuationScheduleMocks')]
          export async function registerNpmContinuationService(cwd, contState) {
            state.registerCalls.push({ cwd, state: contState })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/npm/publish/continuation/schedule.mts',
      )
    ) {
      if (specifier === '../../../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:schedule-shared' }
      }
      if (specifier === './service.mts') {
        return { shortCircuit: true, url: 'mock:schedule-service' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { scheduleNpmPublishContinuation } =
  await import('../../../../../../.vowen/scripts/npm/publish/continuation/schedule.mts')

test.after(() => {
  hooks.deregister()
})

const SHA = 'a'.repeat(40)
const STAGE_ID = '11111111-1111-4111-8111-111111111111'
const COORDINATOR_ID = '22222222-2222-4222-8222-222222222222'
const REPO = 'vowen-org/vowen'
const PKG = 'vowen'
const VERSION = '1.2.3'
const RUN_ID = 42

function baseJournal(
  overrides: Partial<NpmPublishJournal> = {},
): NpmPublishJournal {
  return {
    schemaVersion: 1,
    repository: REPO,
    taskName: 'publish:npm',
    coordinatorId: COORDINATOR_ID,
    specHash: 'b'.repeat(64),
    ref: 'main',
    baselineRunIds: [],
    dispatchRunId: RUN_ID,
    distTag: 'latest',
    ...overrides,
  }
}

function stageCapture(attempt = 1) {
  return async (
    _cmd: string,
    args: string[],
  ): Promise<{ code: number; stdout: string }> => {
    if (
      args[0] === 'api' &&
      args[1] === `repos/${REPO}/actions/runs/${RUN_ID}`
    ) {
      return {
        code: 0,
        stdout: JSON.stringify({
          id: RUN_ID,
          event: 'workflow_dispatch',
          status: 'completed',
          conclusion: 'success',
          run_attempt: attempt,
          head_sha: SHA,
        }),
      }
    }
    if (args[0] === 'run' && args[1] === 'view') {
      return {
        code: 0,
        stdout: [
          `[bump] step committed ${SHA} via the release App.`,
          `+ ${PKG}@${VERSION} (staged with id ${STAGE_ID})`,
        ].join('\n'),
      }
    }
    throw new Error(`Unexpected capture args: ${args.join(' ')}`)
  }
}

test('scheduleNpmPublishContinuation returns published early when journal is already published', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-sched-pub-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeNpmPublishJournal(
    dir,
    baseJournal({
      approved: true,
      published: true,
      stageId: STAGE_ID,
      stageSha1: 'c'.repeat(40),
      stageSha512: `${'d'.repeat(86)}==`,
      sourceSha: SHA,
    }),
  )

  const result = await scheduleNpmPublishContinuation({
    cwd: dir,
    repository: REPO,
    packageName: PKG,
    runId: RUN_ID,
  })
  assert.deepEqual(result, { kind: 'published' })
})

test('scheduleNpmPublishContinuation persists pendingPullRequest when workflow opened a PR', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-sched-pr-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeNpmPublishJournal(dir, baseJournal())
  const prUrl = `https://github.com/${REPO}/pull/19`

  const result = await scheduleNpmPublishContinuation({
    cwd: dir,
    repository: REPO,
    packageName: PKG,
    runId: RUN_ID,
    capture: async (_cmd, args) => {
      if (args[0] === 'api') {
        return {
          code: 0,
          stdout: JSON.stringify({
            id: RUN_ID,
            event: 'workflow_dispatch',
            status: 'completed',
            conclusion: 'success',
            run_attempt: 1,
            head_sha: SHA,
          }),
        }
      }
      return {
        code: 0,
        stdout: `[publish:npm] merge the release reservation PR, then dispatch publish-npm.yml from the default branch with resume-publish=true: ${prUrl}`,
      }
    },
  })

  assert.deepEqual(result, { kind: 'pending-pull-request', url: prUrl })
  assert.equal(readNpmPublishJournal(dir)?.pendingPullRequest, prUrl)
})

test('scheduleNpmPublishContinuation creates state, uses default capture/register, and logs paths', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-sched-new-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    mockState.logs.length = 0
    mockState.registerCalls.length = 0
  })

  writeNpmPublishJournal(dir, baseJournal())
  mockState.captureHandler = stageCapture(2)

  const result = await scheduleNpmPublishContinuation({
    cwd: dir,
    repository: REPO,
    packageName: PKG,
    runId: RUN_ID,
  })

  const expectedId = npmContinuationId({
    repository: REPO,
    sourceSha: SHA,
    packageName: PKG,
    version: VERSION,
    stageId: STAGE_ID,
    runId: RUN_ID,
    runAttempt: 2,
    coordinatorId: COORDINATOR_ID,
  })
  assert.deepEqual(result, { kind: 'scheduled', id: expectedId })

  const savedState = readNpmContinuationState(dir, expectedId)
  assert.equal(savedState?.state, 'pending')
  assert.equal(savedState?.starts, 0)
  assert.equal(savedState?.runAttempt, 2)

  const savedJournal = readNpmPublishJournal(dir)
  assert.equal(savedJournal?.packageName, PKG)
  assert.equal(savedJournal?.sourceSha, SHA)
  assert.equal(savedJournal?.stageId, STAGE_ID)
  assert.equal(savedJournal?.targetVersion, VERSION)
  assert.equal(savedJournal?.publishSourceRunAttempt, 2)

  assert.equal(mockState.registerCalls.length, 1)
  assert.equal(mockState.registerCalls[0]?.cwd, dir)
  assert.equal(mockState.registerCalls[0]?.state.id, expectedId)
  assert.equal(mockState.logs.length, 1)
  assert.match(
    mockState.logs[0]!,
    /Continuation status:.*Authentication instructions/,
  )
})

test('scheduleNpmPublishContinuation resumes authentication-required, keeps pending, and rejects blocked or mismatched saved state', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-sched-prev-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeNpmPublishJournal(dir, baseJournal())

  const id = npmContinuationId({
    repository: REPO,
    sourceSha: SHA,
    packageName: PKG,
    version: VERSION,
    stageId: STAGE_ID,
    runId: RUN_ID,
    runAttempt: 1,
    coordinatorId: COORDINATOR_ID,
  })

  const baseState: NpmContinuationState = {
    schemaVersion: 1,
    id,
    repository: REPO,
    sourceSha: SHA,
    packageName: PKG,
    version: VERSION,
    stageId: STAGE_ID,
    runId: RUN_ID,
    runAttempt: 1,
    coordinatorId: COORDINATOR_ID,
    state: 'pending',
    starts: 2,
  }

  // Case 1: authentication-required -> resets to pending with code cleared.
  writeNpmContinuationState(dir, {
    ...baseState,
    state: 'authentication-required',
    code: 'NPM_AUTH_REQUIRED',
  })
  let registeredState: NpmContinuationState | undefined
  await scheduleNpmPublishContinuation({
    cwd: dir,
    repository: REPO,
    packageName: PKG,
    runId: RUN_ID,
    capture: stageCapture(1),
    register: async (_cwd, state) => {
      registeredState = state
    },
  })
  assert.equal(registeredState?.state, 'pending')
  assert.equal(registeredState?.code, undefined)
  assert.equal(registeredState?.starts, 2)

  // Case 2: existing running state -> preserves previous state object.
  writeNpmContinuationState(dir, { ...baseState, state: 'running', starts: 3 })
  await scheduleNpmPublishContinuation({
    cwd: dir,
    repository: REPO,
    packageName: PKG,
    runId: RUN_ID,
    capture: stageCapture(1),
    register: async (_cwd, state) => {
      registeredState = state
    },
  })
  assert.equal(registeredState?.state, 'running')
  assert.equal(registeredState?.starts, 3)

  // Case 3: blocked state with code and without code -> throws.
  writeNpmContinuationState(dir, {
    ...baseState,
    state: 'blocked',
    code: 'SCAN_FAILED',
  })
  await assert.rejects(
    () =>
      scheduleNpmPublishContinuation({
        cwd: dir,
        repository: REPO,
        packageName: PKG,
        runId: RUN_ID,
        capture: stageCapture(1),
      }),
    /Npm continuation is blocked \(SCAN_FAILED\)\./,
  )

  writeNpmContinuationState(dir, {
    ...baseState,
    state: 'blocked',
    code: undefined,
  })
  await assert.rejects(
    () =>
      scheduleNpmPublishContinuation({
        cwd: dir,
        repository: REPO,
        packageName: PKG,
        runId: RUN_ID,
        capture: stageCapture(1),
      }),
    /Npm continuation is blocked \(UNKNOWN\)\./,
  )

  // Case 4: mismatched runId, runAttempt, or coordinatorId -> throws.
  for (const mismatch of [
    { runId: 999 },
    { runAttempt: 9 },
    { coordinatorId: '33333333-3333-4333-8333-333333333333' },
  ]) {
    writeNpmContinuationState(dir, { ...baseState, ...mismatch })
    await assert.rejects(
      () =>
        scheduleNpmPublishContinuation({
          cwd: dir,
          repository: REPO,
          packageName: PKG,
          runId: RUN_ID,
          capture: stageCapture(1),
        }),
      /A different npm continuation is saved\./,
    )
  }
})
