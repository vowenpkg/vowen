import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { CapacityBudget } from '../../../../.vowen/scripts/test/runtime/budget.mts'
import type { CoverageCapacitySession } from '../../../../.vowen/scripts/cover/lane-budget.mts'

interface CapacityMockState {
  phaseCalls: Array<{ name: string }>
  workerCalls: Array<{ root: string; args: readonly string[] }>
  workerReturn: number | undefined
  sessionRefreshResult: CapacityBudget
  sessionBudgetResult: CapacityBudget
}

const MOCK_KEY = Symbol.for('vowen.test.coverCapacityMocks')

const defaultBudget = (
  overrides: Partial<CapacityBudget> = {},
): CapacityBudget => ({
  baseMs: 1000,
  effectiveMs: 1000,
  multiplier: 1,
  reason: 'normal',
  refused: false,
  ...overrides,
})

const mockState: CapacityMockState = {
  phaseCalls: [],
  workerCalls: [],
  workerReturn: 4,
  sessionRefreshResult: defaultBudget(),
  sessionBudgetResult: defaultBudget(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cover-capacity-session') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverCapacityMocks')]
          export async function configuredCapacityWorkers(config) {
            state.workerCalls.push({ root: config.root, args: [...config.args] })
            return state.workerReturn
          }
          export class CapacitySession {
            constructor(options) {
              this.options = options
            }
            async refresh() {
              await this.options.workers()
              return state.sessionRefreshResult
            }
            budget(baseMs) {
              return { ...state.sessionBudgetResult, baseMs }
            }
          }
        `,
      }
    }
    if (url === 'mock:cover-capacity-phases') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverCapacityMocks')]
          export async function measureCoveragePhase(name, run) {
            state.phaseCalls.push({ name })
            return await run()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/capacity.mts')) {
      if (specifier === '../test/runtime/session.mts') {
        return { shortCircuit: true, url: 'mock:cover-capacity-session' }
      }
      if (specifier === './phases.mts') {
        return { shortCircuit: true, url: 'mock:cover-capacity-phases' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  createCoverageBaselineVerifier,
  createCoverageCapacity,
  measureCapacityCoveragePhase,
} = await import('../../../../.vowen/scripts/cover/capacity.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.phaseCalls.length = 0
  mockState.workerCalls.length = 0
  mockState.workerReturn = 4
  mockState.sessionRefreshResult = defaultBudget()
  mockState.sessionBudgetResult = defaultBudget()
}

test('createCoverageCapacity wires workers, updates args on refresh, and delegates budget', async () => {
  resetMocks()
  const capacity = createCoverageCapacity({
    root: '/tmp/repo',
    args: ['--maxWorkers=2'],
  })

  const first = await capacity.refresh()
  assert.equal(first.multiplier, 1)
  assert.deepEqual(mockState.workerCalls, [
    { root: '/tmp/repo', args: ['--maxWorkers=2'] },
  ])

  const second = await capacity.refresh(['--no-file-parallelism'])
  assert.equal(second.reason, 'normal')
  assert.deepEqual(mockState.workerCalls, [
    { root: '/tmp/repo', args: ['--maxWorkers=2'] },
    { root: '/tmp/repo', args: ['--no-file-parallelism'] },
  ])

  const budget = capacity.budget(5000)
  assert.equal(budget.baseMs, 5000)
  assert.equal(budget.effectiveMs, 1000)
})

test('createCoverageBaselineVerifier passes when capacity is stable and throws on drift', async () => {
  resetMocks()
  let currentBudget = defaultBudget({ reason: 'ac-normal', multiplier: 1 })
  let refreshCount = 0
  const capacity: CoverageCapacitySession = {
    async refresh() {
      refreshCount += 1
      return currentBudget
    },
    budget(baseMs) {
      return { ...currentBudget, baseMs }
    },
  }

  const verifyStable = createCoverageBaselineVerifier(capacity, 2000)
  await verifyStable()
  assert.equal(refreshCount, 1)

  // Multiplier drift
  currentBudget = defaultBudget({ reason: 'ac-normal', multiplier: 2 })
  await assert.rejects(
    () => verifyStable(),
    /Coverage baseline capacity changed/,
  )

  // Reason drift with multiplier === 1
  currentBudget = defaultBudget({ reason: 'battery-throttled', multiplier: 1 })
  await assert.rejects(
    () => verifyStable(),
    /Coverage baseline capacity changed/,
  )
})

test('measureCapacityCoveragePhase refreshes capacity when present and handles undefined capacity', async () => {
  resetMocks()
  let refreshed = 0
  const capacity: CoverageCapacitySession = {
    async refresh() {
      refreshed += 1
      return defaultBudget()
    },
    budget(baseMs) {
      return defaultBudget({ baseMs })
    },
  }

  const withCapacity = await measureCapacityCoveragePhase(
    capacity,
    'fast-lane',
    async () => 'done-with-capacity',
  )
  assert.equal(withCapacity, 'done-with-capacity')
  assert.equal(refreshed, 1)
  assert.deepEqual(mockState.phaseCalls, [{ name: 'fast-lane' }])

  const withoutCapacity = await measureCapacityCoveragePhase(
    undefined,
    'summary-phase',
    async () => 42,
  )
  assert.equal(withoutCapacity, 42)
  assert.equal(refreshed, 1)
  assert.deepEqual(mockState.phaseCalls, [
    { name: 'fast-lane' },
    { name: 'summary-phase' },
  ])
})
