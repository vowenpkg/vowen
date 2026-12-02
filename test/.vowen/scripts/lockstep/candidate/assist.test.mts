import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type {
  OdaiBatchEntry,
  OdaiBatchRun,
  RunOdaiConfig,
} from '../../../../../.vowen/scripts/ai/odai.mts'
import type { LockstepVerificationReport } from '../../../../../.vowen/scripts/lockstep/candidate/verify.mts'

interface AssistMockState {
  batchCalls: Array<{
    config: RunOdaiConfig
    entries: readonly OdaiBatchEntry[]
  }>
  batchResult: OdaiBatchRun
  localAssistEnabled: (root: string) => boolean
  odaiBin: string | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.lockstepCandidateAssistMocks')
const mockState: AssistMockState = {
  batchCalls: [],
  batchResult: { lines: [], outcome: 'ok' },
  localAssistEnabled: () => true,
  odaiBin: '/usr/local/bin/odai',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:lockstep-assist-odai') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepCandidateAssistMocks')]
          export function localAssistEnabled(root) {
            return state.localAssistEnabled(root)
          }
          export function resolveOdaiBin() {
            return state.odaiBin
          }
          export async function runOdaiBatch(entries, config) {
            state.batchCalls.push({ entries, config })
            return state.batchResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/lockstep/candidate/assist.mts',
      ) &&
      specifier === '../../ai/odai.mts'
    ) {
      return { shortCircuit: true, url: 'mock:lockstep-assist-odai' }
    }
    return nextResolve(specifier, context)
  },
})

const { summarizeLockstepVerification } =
  await import('../../../../../.vowen/scripts/lockstep/candidate/assist.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeReport(
  id: string,
  overrides: {
    featureCount?: number
    messages?: string[]
    status?: LockstepVerificationReport['status']
    unmappedCount?: number
  } = {},
): LockstepVerificationReport {
  const featureCount = overrides.featureCount ?? 1
  const unmappedCount = overrides.unmappedCount ?? 1
  return {
    inputHash: 'hash',
    plan: {
      baselineSha: 'a'.repeat(40),
      candidateSha: 'b'.repeat(40),
      candidateTag: 'v1.2.0',
      changedFiles: ['src/index.ts'],
      checkout: '/tmp/checkout',
      eligible: true,
      id,
      messages: overrides.messages ?? ['ready'],
      policy: 'track-latest',
      upstream: 'up',
    },
    result: {
      features: Array.from({ length: featureCount }, (_, idx) => ({
        evidence: ['test'],
        id: `feat-${idx}`,
        status: 'passed' as const,
      })),
      status: 'passed',
      unmappedChanges: Array.from(
        { length: unmappedCount },
        (_, idx) => `file-${idx}.ts`,
      ),
    },
    status: overrides.status ?? 'passed',
    version: 1,
  }
}

test('summarizeLockstepVerification skips when localAssist is disabled', async () => {
  mockState.batchCalls.length = 0
  mockState.localAssistEnabled = root => {
    assert.equal(root, '/tmp/repo')
    return false
  }
  mockState.odaiBin = '/usr/local/bin/odai'

  const res = await summarizeLockstepVerification('/tmp/repo', [
    makeReport('row-1'),
  ])
  assert.deepEqual(res, {
    outcome: 'skipped',
    reason: 'Local assistance is disabled.',
  })
  assert.equal(mockState.batchCalls.length, 0)
})

test('summarizeLockstepVerification skips when odai binary is unavailable', async () => {
  mockState.batchCalls.length = 0
  mockState.localAssistEnabled = () => true
  mockState.odaiBin = undefined

  const res = await summarizeLockstepVerification('/tmp/repo', [
    makeReport('row-1'),
  ])
  assert.deepEqual(res, {
    outcome: 'skipped',
    reason: 'Local assistance is unavailable.',
  })
  assert.equal(mockState.batchCalls.length, 0)
})

test('summarizeLockstepVerification skips when reports list is empty', async () => {
  mockState.batchCalls.length = 0
  mockState.localAssistEnabled = () => true
  mockState.odaiBin = '/usr/local/bin/odai'

  const res = await summarizeLockstepVerification('/tmp/repo', [])
  assert.deepEqual(res, {
    outcome: 'skipped',
    reason: 'No verification results.',
  })
  assert.equal(mockState.batchCalls.length, 0)
})

test('summarizeLockstepVerification returns non-ok batch outcome verbatim', async () => {
  mockState.batchCalls.length = 0
  mockState.localAssistEnabled = () => true
  mockState.odaiBin = '/usr/local/bin/odai'
  mockState.batchResult = {
    outcome: 'failed',
    reason: 'odai exited 1',
  }

  const res = await summarizeLockstepVerification('/tmp/repo', [
    makeReport('row-1'),
  ])
  assert.deepEqual(res, {
    outcome: 'failed',
    reason: 'odai exited 1',
  })
  assert.equal(mockState.batchCalls.length, 1)
})

test('summarizeLockstepVerification caps entries/fields, runs batch, and maps ok/unavailable lines', async () => {
  mockState.batchCalls.length = 0
  mockState.localAssistEnabled = () => true
  mockState.odaiBin = '/opt/bin/odai'

  const longSummary = 's'.repeat(4500)
  mockState.batchResult = {
    lines: [
      { id: 'row-0', ok: true, value: { summary: longSummary } },
      { id: 'row-1', ok: true, value: { summary: 123 } },
      { id: 'row-2', ok: true, value: null },
      { error: 'timeout', id: 'row-3', ok: false },
    ],
    outcome: 'ok',
  }

  const reports = Array.from({ length: 10 }, (_, idx) =>
    makeReport(`row-${idx}`, {
      featureCount: idx === 0 ? 50 : 1,
      messages: idx === 0 ? ['m'.repeat(20_000)] : ['ok'],
      unmappedCount: idx === 0 ? 150 : 1,
    }),
  )

  const res = await summarizeLockstepVerification('/tmp/repo', reports)
  assert.equal(mockState.batchCalls.length, 1)
  const call = mockState.batchCalls[0]!
  assert.deepEqual(call.config, {
    bin: '/opt/bin/odai',
    cwd: '/tmp/repo',
    timeoutMs: 15_000,
  })
  assert.equal(call.entries.length, 8)
  assert.equal(Object.getPrototypeOf(call.entries[0]), null)
  assert.equal(call.entries[0]?.task, 'summarize')
  assert.equal(String(call.entries[0]?.input).length, 16_000)

  const secondParsed = JSON.parse(String(call.entries[1]?.input)) as {
    features: unknown[]
    id: string
    status: string
    unmappedChanges: unknown[]
  }
  assert.equal(secondParsed.id, 'row-1')
  assert.equal(secondParsed.status, 'passed')
  assert.equal(secondParsed.features.length, 1)
  assert.equal(secondParsed.unmappedChanges.length, 1)

  assert.deepEqual(res, {
    lines: [
      { id: 'row-0', summary: 's'.repeat(4000) },
      { id: 'row-1', unavailable: true },
      { id: 'row-2', unavailable: true },
      { id: 'row-3', unavailable: true },
    ],
    outcome: 'ok',
  })
})
