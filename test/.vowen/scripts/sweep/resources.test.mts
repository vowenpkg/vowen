import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type {
  ResourceSweepOptions,
  ResourceSweepReport,
} from '../../../../.vowen/scripts/process/resource-sweep.mts'

interface ResourceMocksState {
  calls: ResourceSweepOptions[]
  handler: (options: ResourceSweepOptions) => Promise<ResourceSweepReport>
}

const MOCK_KEY = Symbol.for('vowen.test.sweepResourcesMocks')

function makeReport(
  overrides: Partial<ResourceSweepReport> = {},
): ResourceSweepReport {
  return {
    candidate: [],
    duplicate: [],
    errors: [],
    exited: [],
    fix: true,
    highDescriptorConsumers: [],
    largestConsumers: [],
    polls: 0,
    protected: [],
    protectedWaitExpired: false,
    sampledRssKb: 0,
    selected: [],
    signalled: [],
    survivors: [],
    system: [],
    timedOut: false,
    unknown: [],
    zombie: [],
    ...overrides,
  }
}

const mockState: ResourceMocksState = {
  calls: [],
  handler: async () => makeReport(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sweep-resources-runner') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sweepResourcesMocks')]
          export function runResourceSweep(options) {
            state.calls.push(options)
            return state.handler(options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/sweep/resources.mts') &&
      specifier === '../process/resource-sweep.mts'
    ) {
      return { shortCircuit: true, url: 'mock:sweep-resources-runner' }
    }
    return nextResolve(specifier, context)
  },
})

const { runResourceSweepLane } =
  await import('../../../../.vowen/scripts/sweep/resources.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.calls = []
  mockState.handler = async () => makeReport()
}

test('runResourceSweepLane forwards options, computes positive budget, and succeeds cleanly', async t => {
  resetMocks()
  t.mock.method(Date, 'now', () => 1000)
  const report = makeReport({ fix: false, sampledRssKb: 128 })
  mockState.handler = async () => report

  const result = await runResourceSweepLane({
    deadline: 5500,
    repoRoot: '/tmp/vowen-repo',
    resources: {
      budgetMs: 999,
      fix: false,
    },
  })

  assert.equal(mockState.calls.length, 1)
  assert.deepEqual(mockState.calls[0], {
    budgetMs: 4500,
    fix: false,
    repoRoot: '/tmp/vowen-repo',
  })
  assert.deepEqual(result, {
    data: report,
    errors: [],
    lane: 'resources',
    ok: true,
  })
})

test('runResourceSweepLane clamps non-positive remaining budget to 1ms', async t => {
  resetMocks()
  t.mock.method(Date, 'now', () => 10_000)

  await runResourceSweepLane({
    deadline: 10_000,
    repoRoot: '/tmp/vowen-repo',
    resources: { fix: true },
  })
  await runResourceSweepLane({
    deadline: 2000,
    repoRoot: '/tmp/vowen-repo',
    resources: { fix: true },
  })

  assert.equal(mockState.calls.length, 2)
  assert.equal(mockState.calls[0]?.budgetMs, 1)
  assert.equal(mockState.calls[1]?.budgetMs, 1)
})

test('runResourceSweepLane marks ok false on report errors and/or timedOut', async t => {
  resetMocks()
  t.mock.method(Date, 'now', () => 1000)

  const errOnlyReport = makeReport({
    errors: ['probe failed'],
    timedOut: false,
  })
  mockState.handler = async () => errOnlyReport
  const errOnly = await runResourceSweepLane({
    deadline: 2000,
    repoRoot: '/tmp/vowen-repo',
    resources: { fix: true },
  })
  assert.deepEqual(errOnly, {
    data: errOnlyReport,
    errors: ['probe failed'],
    lane: 'resources',
    ok: false,
  })

  const timedOutOnlyReport = makeReport({ errors: [], timedOut: true })
  mockState.handler = async () => timedOutOnlyReport
  const timedOutOnly = await runResourceSweepLane({
    deadline: 2000,
    repoRoot: '/tmp/vowen-repo',
    resources: { fix: true },
  })
  assert.deepEqual(timedOutOnly, {
    data: timedOutOnlyReport,
    errors: ['resource sweep budget exhausted'],
    lane: 'resources',
    ok: false,
  })

  const bothReport = makeReport({ errors: ['signal denied'], timedOut: true })
  mockState.handler = async () => bothReport
  const both = await runResourceSweepLane({
    deadline: 2000,
    repoRoot: '/tmp/vowen-repo',
    resources: { fix: true },
  })
  assert.deepEqual(both, {
    data: bothReport,
    errors: ['signal denied', 'resource sweep budget exhausted'],
    lane: 'resources',
    ok: false,
  })
})

test('runResourceSweepLane propagates rejections from runResourceSweep', async t => {
  resetMocks()
  t.mock.method(Date, 'now', () => 1000)
  mockState.handler = async () => {
    throw new Error('sweep crashed')
  }

  await assert.rejects(
    runResourceSweepLane({
      deadline: 3000,
      repoRoot: '/tmp/vowen-repo',
      resources: { fix: true },
    }),
    /sweep crashed/,
  )
})
