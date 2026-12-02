import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type {
  WorktreeSweepConfig,
  WorktreeSweepResult,
} from '../../../../.vowen/scripts/worktree-sweep.mts'

interface WorktreeMocksState {
  calls: WorktreeSweepConfig[]
  handler: (config: WorktreeSweepConfig) => Promise<WorktreeSweepResult>
}

const MOCK_KEY = Symbol.for('vowen.test.sweepWorktreeMocks')

function makeResult(
  overrides: Partial<WorktreeSweepResult> = {},
): WorktreeSweepResult {
  return {
    errors: [],
    removed: [],
    verdicts: [],
    ...overrides,
  }
}

const mockState: WorktreeMocksState = {
  calls: [],
  handler: async () => makeResult(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sweep-worktree-runner') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sweepWorktreeMocks')]
          export function sweepWorktrees(config) {
            state.calls.push(config)
            return state.handler(config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/sweep/worktree.mts') &&
      specifier === '../worktree-sweep.mts'
    ) {
      return { shortCircuit: true, url: 'mock:sweep-worktree-runner' }
    }
    return nextResolve(specifier, context)
  },
})

const { runWorktreeSweepLane } =
  await import('../../../../.vowen/scripts/sweep/worktree.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.calls = []
  mockState.handler = async () => makeResult()
}

test('runWorktreeSweepLane uses default empty worktree options when omitted', async t => {
  resetMocks()
  t.mock.method(Date, 'now', () => 2000)
  const expectedData = makeResult({ removed: ['/tmp/wt-1'] })
  mockState.handler = async () => expectedData

  const result = await runWorktreeSweepLane({
    deadline: 12_000,
    repoRoot: '/tmp/vowen-repo',
  })

  assert.equal(mockState.calls.length, 1)
  assert.deepEqual(mockState.calls[0], {
    budgetMs: 10_000,
    candidatePath: undefined,
    fix: true,
    repoRoot: '/tmp/vowen-repo',
    staleDays: undefined,
    targetRef: undefined,
  })
  assert.deepEqual(result, {
    data: expectedData,
    errors: [],
    lane: 'worktrees',
    ok: true,
  })
})

test('runWorktreeSweepLane forwards explicit worktree options and clamps expired budget', async t => {
  resetMocks()
  t.mock.method(Date, 'now', () => 50_000)
  const expectedData = makeResult({
    errors: ['target branch missing'],
    targetMissing: true,
  })
  mockState.handler = async () => expectedData

  const result = await runWorktreeSweepLane({
    deadline: 40_000,
    repoRoot: '/tmp/vowen-repo',
    worktree: {
      candidatePath: '/tmp/vowen-wt',
      staleDays: 7,
      targetRef: 'main',
    },
  })

  assert.equal(mockState.calls.length, 1)
  assert.deepEqual(mockState.calls[0], {
    budgetMs: 1,
    candidatePath: '/tmp/vowen-wt',
    fix: true,
    repoRoot: '/tmp/vowen-repo',
    staleDays: 7,
    targetRef: 'main',
  })
  assert.deepEqual(result, {
    data: expectedData,
    errors: ['target branch missing'],
    lane: 'worktrees',
    ok: false,
  })
})

test('runWorktreeSweepLane propagates rejections from sweepWorktrees', async t => {
  resetMocks()
  t.mock.method(Date, 'now', () => 1000)
  mockState.handler = async () => {
    throw new Error('worktree sweep failed')
  }

  await assert.rejects(
    runWorktreeSweepLane({
      deadline: 5000,
      repoRoot: '/tmp/vowen-repo',
    }),
    /worktree sweep failed/,
  )
})
