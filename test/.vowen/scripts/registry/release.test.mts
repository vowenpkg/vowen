import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface LogEntry {
  level: 'fail' | 'log'
  message: string
}

interface EnsureCall {
  options: Record<string, unknown> | undefined
  pkg: { name: string; version: string }
}

interface MockState {
  ensureCalls: EnsureCall[]
  ensureHandler: (
    pkg: { name: string; version: string },
    options?: Record<string, unknown> | undefined,
  ) => Promise<boolean | void>
  logs: LogEntry[]
  sleepCalls: number[]
}

const MOCK_KEY = Symbol.for('vowen.test.registryReleaseMocks')

const mockState: MockState = {
  ensureCalls: [],
  ensureHandler: async () => true,
  logs: [],
  sleepCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:registry-release-timers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryReleaseMocks')]
          export async function sleep(ms) {
            state.sleepCalls.push(ms)
          }
        `,
      }
    }
    if (url === 'mock:registry-release-reconcile') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryReleaseMocks')]
          export async function ensureTagAndRelease(pkg, options) {
            state.ensureCalls.push({ options, pkg })
            return await state.ensureHandler(pkg, options)
          }
        `,
      }
    }
    if (url === 'mock:registry-release-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryReleaseMocks')]
          export const logger = {
            fail(message) {
              state.logs.push({ level: 'fail', message })
            },
            log(message) {
              state.logs.push({ level: 'log', message })
            },
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/registry/release.mts')) {
      if (specifier === '../promises/timers.mts') {
        return {
          shortCircuit: true,
          url: 'mock:registry-release-timers',
        }
      }
      if (specifier === '../release/pipeline/reconcile/run.mts') {
        return {
          shortCircuit: true,
          url: 'mock:registry-release-reconcile',
        }
      }
      if (specifier === './shared.mts') {
        return {
          shortCircuit: true,
          url: 'mock:registry-release-shared',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { releaseBehindLiveGate, requireRegistryLive } =
  await import('../../../../.vowen/scripts/registry/release.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMockState(): void {
  mockState.ensureCalls = []
  mockState.ensureHandler = async () => true
  mockState.logs = []
  mockState.sleepCalls = []
}

test('requireRegistryLive returns true immediately when live on first attempt', async () => {
  resetMockState()
  const sleeps: number[] = []
  let calls = 0

  const result = await requireRegistryLive({
    attempts: 3,
    delayMs: 1000,
    isLive: async () => {
      calls += 1
      return true
    },
    registry: 'npm',
    sleepFn: async ms => {
      sleeps.push(ms)
    },
    subject: 'vowen@1.0.0',
  })

  assert.equal(result, true)
  assert.equal(calls, 1)
  assert.deepEqual(sleeps, [])
  assert.deepEqual(mockState.logs, [])
})

test('requireRegistryLive retries up to attempts and returns true once resolvable', async () => {
  resetMockState()
  const sleeps: number[] = []
  let calls = 0

  const result = await requireRegistryLive({
    attempts: 3,
    delayMs: 2000,
    isLive: async () => {
      calls += 1
      return calls === 3
    },
    registry: 'npm',
    sleepFn: async ms => {
      sleeps.push(ms)
    },
    subject: 'vowen@1.0.0',
  })

  assert.equal(result, true)
  assert.equal(calls, 3)
  assert.deepEqual(sleeps, [2000, 2000])
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message:
        'vowen@1.0.0 not yet resolvable on npm (attempt 1/3); retrying in 2s…',
    },
    {
      level: 'log',
      message:
        'vowen@1.0.0 not yet resolvable on npm (attempt 2/3); retrying in 2s…',
    },
  ])
})

test('requireRegistryLive uses default attempts, delayMs, and sleep and fails after exhausting attempts', async () => {
  resetMockState()
  let calls = 0

  const result = await requireRegistryLive({
    isLive: async () => {
      calls += 1
      return false
    },
    registry: 'crates.io',
    subject: 'vowen@2.0.0',
  })

  assert.equal(result, false)
  assert.equal(calls, 6)
  assert.deepEqual(mockState.sleepCalls, [5000, 5000, 5000, 5000, 5000])
  assert.equal(mockState.logs.length, 6)
  assert.equal(mockState.logs[5]?.level, 'fail')
  assert.match(
    mockState.logs[5]?.message ?? '',
    /Refusing to cut the tag \+ GitHub release: vowen@2\.0\.0 is not resolvable on crates\.io after 6 attempts/u,
  )
})

test('releaseBehindLiveGate short-circuits when requireRegistryLive returns false', async () => {
  resetMockState()
  let ensureCalled = false

  const ok = await releaseBehindLiveGate({
    attempts: 1,
    ensureRelease: async () => {
      ensureCalled = true
      return true
    },
    isLive: async () => false,
    pkg: { name: 'vowen', version: '1.0.0' },
    registry: 'npm',
  })

  assert.equal(ok, false)
  assert.equal(ensureCalled, false)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
})

test('releaseBehindLiveGate delegates to default ensureTagAndRelease and supports packAssets', async () => {
  resetMockState()
  const packAssets = async () => ['dist/a.tgz']

  const okWithPack = await releaseBehindLiveGate({
    attempts: 1,
    isLive: async () => true,
    packAssets,
    pkg: { name: 'vowen', version: '1.2.3' },
    registry: 'npm',
  })
  assert.equal(okWithPack, true)
  assert.equal(mockState.ensureCalls.length, 1)
  assert.deepEqual(mockState.ensureCalls[0]?.pkg, {
    name: 'vowen',
    version: '1.2.3',
  })
  assert.equal(mockState.ensureCalls[0]?.options?.packAssets, packAssets)

  resetMockState()
  const okWithoutPack = await releaseBehindLiveGate({
    attempts: 1,
    isLive: async () => true,
    pkg: { name: 'vowen', version: '1.2.4' },
    registry: 'npm',
  })
  assert.equal(okWithoutPack, true)
  assert.equal(mockState.ensureCalls[0]?.options, undefined)
})

test('releaseBehindLiveGate reports release gap failure when ensureRelease returns false or throws', async () => {
  resetMockState()
  const returnedFalse = await releaseBehindLiveGate({
    attempts: 1,
    ensureRelease: async () => false,
    isLive: async () => true,
    pkg: { name: 'vowen', version: '3.0.0' },
    registry: 'npm',
  })
  assert.equal(returnedFalse, false)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Release gap after a successful npm publish[\s\S]*the tag \+ GitHub release step reported failure/u,
  )

  resetMockState()
  const threwError = await releaseBehindLiveGate({
    attempts: 1,
    ensureRelease: async () => {
      throw new Error('tag push rejected')
    },
    isLive: async () => true,
    pkg: { name: 'vowen', version: '3.0.1' },
    registry: 'crates.io',
  })
  assert.equal(threwError, false)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'fail')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Release gap after a successful crates\.io publish[\s\S]*the tag \+ GitHub release step threw: tag push rejected/u,
  )
})
