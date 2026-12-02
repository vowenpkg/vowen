import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

import type { LockstepCandidatePlan } from '../../../../../.vowen/scripts/lockstep/candidate/plan.mts'
import type { LockstepVerificationReport } from '../../../../../.vowen/scripts/lockstep/candidate/verify.mts'
import type {
  LockstepVerification,
  Row,
  VersionPinRow,
} from '../../../../../.vowen/scripts/lockstep/schema.mts'
import type { Manifest } from '../../../../../.vowen/scripts/lockstep/types.mts'

interface CliMockState {
  assistCalls: Array<{
    reports: readonly LockstepVerificationReport[]
    root: string
  }>
  assistImpl: (
    root: string,
    reports: readonly LockstepVerificationReport[],
  ) => Promise<unknown>
  logs: Array<{ level: 'error' | 'log' | 'write'; message: string }>
  planCalls: Array<{
    manifest: Manifest
    options: { offline?: boolean | undefined }
    root: string
    row: VersionPinRow
  }>
  planImpl: (
    root: string,
    row: VersionPinRow,
    manifest: Manifest,
    options: { offline?: boolean | undefined },
  ) => LockstepCandidatePlan
  verifyCalls: Array<{
    plan: LockstepCandidatePlan
    root: string
    verification: LockstepVerification
  }>
  verifyImpl: (
    root: string,
    plan: LockstepCandidatePlan,
    verification: LockstepVerification,
  ) => Promise<LockstepVerificationReport>
}

const MOCK_KEY = Symbol.for('vowen.test.lockstepCandidateCliMocks')
const mockState: CliMockState = {
  assistCalls: [],
  assistImpl: async () => ({ outcome: 'skipped', reason: 'disabled' }),
  logs: [],
  planCalls: [],
  planImpl: () => {
    throw new Error('unmocked planLockstepCandidate')
  },
  verifyCalls: [],
  verifyImpl: async () => {
    throw new Error('unmocked verifyLockstepCandidate')
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:lockstep-cli-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepCandidateCliMocks')]
          const logger = {
            log(message) { state.logs.push({ level: 'log', message }) },
            error(message) { state.logs.push({ level: 'error', message }) },
            write(message) { state.logs.push({ level: 'write', message }) },
          }
          export function getDefaultLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:lockstep-cli-plan') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepCandidateCliMocks')]
          export function planLockstepCandidate(root, row, manifest, options) {
            state.planCalls.push({ root, row, manifest, options })
            return state.planImpl(root, row, manifest, options)
          }
        `,
      }
    }
    if (url === 'mock:lockstep-cli-verify') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepCandidateCliMocks')]
          export async function verifyLockstepCandidate(root, plan, verification) {
            state.verifyCalls.push({ root, plan, verification })
            return state.verifyImpl(root, plan, verification)
          }
        `,
      }
    }
    if (url === 'mock:lockstep-cli-assist') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepCandidateCliMocks')]
          export async function summarizeLockstepVerification(root, reports) {
            state.assistCalls.push({ root, reports })
            return state.assistImpl(root, reports)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/lockstep/candidate/cli.mts')
    ) {
      if (specifier === '../../logger/default.mts') {
        return { shortCircuit: true, url: 'mock:lockstep-cli-logger' }
      }
      if (specifier === './plan.mts') {
        return { shortCircuit: true, url: 'mock:lockstep-cli-plan' }
      }
      if (specifier === './verify.mts') {
        return { shortCircuit: true, url: 'mock:lockstep-cli-verify' }
      }
      if (specifier === './assist.mts') {
        return { shortCircuit: true, url: 'mock:lockstep-cli-assist' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { emitLockstepCandidateResults, runLockstepCandidateFlow } =
  await import('../../../../../.vowen/scripts/lockstep/candidate/cli.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetState() {
  mockState.assistCalls.length = 0
  mockState.logs.length = 0
  mockState.planCalls.length = 0
  mockState.verifyCalls.length = 0
}

function makePlan(
  id: string,
  overrides: Partial<LockstepCandidatePlan> = {},
): LockstepCandidatePlan {
  return {
    baselineSha: 'a'.repeat(40),
    candidateSha: 'b'.repeat(40),
    candidateTag: 'v1.2.0',
    changedFiles: ['src/a.ts'],
    checkout: '/tmp/checkout',
    eligible: true,
    id,
    messages: [],
    policy: 'track-latest',
    upstream: 'up',
    ...overrides,
  }
}

function makeReport(
  plan: LockstepCandidatePlan,
  status: LockstepVerificationReport['status'] = 'passed',
): LockstepVerificationReport {
  return {
    inputHash: 'hash',
    plan,
    result: {
      features: [{ evidence: ['ok'], id: 'f1', status }],
      status,
      unmappedChanges: [],
    },
    status,
    version: 1,
  }
}

const emptyManifest: Manifest = {
  rows: [],
  upstreams: {
    up: { repo: 'https://github.com/org/repo', submodule: 'deps/up' },
  },
}

const verification: LockstepVerification = {
  inputs: ['src/a.ts'],
  script: '.vowen/scripts/verify.mts',
}

function versionPinRow(id: string, withVerification = false): VersionPinRow {
  return {
    id,
    kind: 'version-pin',
    upgrade_policy: 'track-latest',
    upstream: 'up',
    ...(withVerification ? { verification } : {}),
  }
}

function fileForkRow(id: string): Row {
  return {
    deviations: ['trimmed'],
    forked_at_sha: 'a'.repeat(40),
    id,
    kind: 'file-fork',
    local: 'src/fork.ts',
    upstream: 'up',
    upstream_path: 'src/orig.ts',
  }
}

test('emitLockstepCandidateResults formats JSON and human-readable output', () => {
  resetState()
  const eligiblePlan = makePlan('row-ok', { eligible: true })
  const blockedPlan = makePlan('row-blocked', { eligible: false })
  const report = makeReport(eligiblePlan, 'passed')

  emitLockstepCandidateResults({
    assistance: { outcome: 'skipped', reason: 'disabled' },
    errors: [{ id: 'row-err', message: 'boom' }],
    json: true,
    plans: [eligiblePlan, blockedPlan],
    reports: [report],
  })

  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'write')
  const parsed = JSON.parse(mockState.logs[0]!.message) as {
    assistance: unknown
    errors: unknown[]
    plans: unknown[]
    reports: unknown[]
  }
  assert.equal(parsed.plans.length, 2)
  assert.equal(parsed.reports.length, 1)
  assert.equal(parsed.errors.length, 1)
  assert.deepEqual(parsed.assistance, {
    outcome: 'skipped',
    reason: 'disabled',
  })

  resetState()
  emitLockstepCandidateResults({
    assistance: undefined,
    errors: [{ id: 'row-err', message: 'boom' }],
    json: false,
    plans: [eligiblePlan, blockedPlan],
    reports: [report],
  })

  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message: `row-ok: v1.2.0 ${'b'.repeat(40)} (eligible)`,
    },
    {
      level: 'log',
      message: `row-blocked: v1.2.0 ${'b'.repeat(40)} (blocked)`,
    },
    { level: 'log', message: 'row-ok: verification passed' },
    { level: 'error', message: 'row-err: boom' },
  ])
})

test('runLockstepCandidateFlow exits 0 in plan mode when eligible and candidate matches baseline', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  resetState()
  const sameSha = 'c'.repeat(40)
  mockState.planImpl = () =>
    makePlan('row-1', {
      baselineSha: sameSha,
      candidateSha: sameSha,
      eligible: true,
    })

  await runLockstepCandidateFlow(
    '/tmp/repo',
    [{ row: fileForkRow('ff-1') }, { row: versionPinRow('row-1') }],
    emptyManifest,
    { mode: 'plan', offline: true },
    { json: false },
  )

  assert.equal(process.exitCode, 0)
  assert.equal(mockState.planCalls.length, 1)
  assert.deepEqual(mockState.planCalls[0]?.options, { offline: true })
  assert.equal(mockState.assistCalls.length, 0)
})

test('runLockstepCandidateFlow exits 2 in plan mode when candidate differs from baseline or is blocked', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  resetState()
  mockState.planImpl = () => makePlan('row-drift', { eligible: true })

  await runLockstepCandidateFlow(
    '/tmp/repo',
    [{ row: versionPinRow('row-drift') }],
    emptyManifest,
    { mode: 'plan', offline: false },
    { json: true },
  )
  assert.equal(process.exitCode, 2)

  resetState()
  const sameSha = 'd'.repeat(40)
  mockState.planImpl = () =>
    makePlan('row-blocked', {
      baselineSha: sameSha,
      candidateSha: sameSha,
      eligible: false,
    })

  await runLockstepCandidateFlow(
    '/tmp/repo',
    [{ row: versionPinRow('row-blocked') }],
    emptyManifest,
    { mode: 'plan', offline: false },
    { json: false },
  )
  assert.equal(process.exitCode, 2)
})

test('runLockstepCandidateFlow runs verify mode, summarizes, and sets exitCode 0 or 2', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetState()
  mockState.planImpl = () => makePlan('row-pass', { eligible: true })
  mockState.verifyImpl = async (_root, plan) => makeReport(plan, 'passed')
  mockState.assistImpl = async () => ({ lines: [], outcome: 'ok' })

  await runLockstepCandidateFlow(
    '/tmp/repo',
    [{ row: versionPinRow('row-pass', true) }],
    emptyManifest,
    { mode: 'verify', offline: false },
    { json: true },
  )
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.verifyCalls.length, 1)
  assert.equal(mockState.assistCalls.length, 1)

  resetState()
  mockState.planImpl = () => makePlan('row-fail', { eligible: true })
  mockState.verifyImpl = async (_root, plan) => makeReport(plan, 'failed')

  await runLockstepCandidateFlow(
    '/tmp/repo',
    [{ row: versionPinRow('row-fail', true) }],
    emptyManifest,
    { mode: 'verify', offline: false },
    { json: false },
  )
  assert.equal(process.exitCode, 2)
})

test('runLockstepCandidateFlow sets exitCode 1 on missing verification, planner error, or empty version-pin selection', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetState()
  mockState.planImpl = (_root, row) => {
    if (row.id === 'row-throw') {
      throw new Error('bad baseline')
    }
    return makePlan(row.id)
  }

  await runLockstepCandidateFlow(
    '/tmp/repo',
    [
      { row: versionPinRow('row-no-verify', false) },
      { row: versionPinRow('row-throw', true) },
    ],
    emptyManifest,
    { mode: 'verify', offline: false },
    { json: true },
  )
  assert.equal(process.exitCode, 1)
  const payload = JSON.parse(
    mockState.logs.find(l => l.level === 'write')!.message,
  ) as { errors: Array<{ id: string; message: string }> }
  assert.deepEqual(payload.errors, [
    {
      id: 'row-no-verify',
      message:
        'Candidate behavior is unknown: this row has no verification adapter.',
    },
    { id: 'row-throw', message: 'bad baseline' },
  ])

  resetState()
  await runLockstepCandidateFlow(
    '/tmp/repo',
    [{ row: fileForkRow('ff-only') }],
    emptyManifest,
    { id: 'ff-only', mode: 'plan', offline: false },
    { json: false },
  )
  assert.equal(process.exitCode, 1)
  assert.deepEqual(mockState.logs, [
    {
      level: 'error',
      message: 'ff-only: Selection contains no version-pin rows.',
    },
  ])

  resetState()
  await runLockstepCandidateFlow(
    '/tmp/repo',
    [],
    emptyManifest,
    { mode: 'plan', offline: false },
    { json: false },
  )
  assert.equal(process.exitCode, 1)
  assert.deepEqual(mockState.logs, [
    { level: 'error', message: ': Selection contains no version-pin rows.' },
  ])
})
