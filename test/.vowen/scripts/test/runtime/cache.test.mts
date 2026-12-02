import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { capacityIdentityKey } from '../../../../../.vowen/scripts/test/runtime/capacity.mts'
import type {
  CapacityIdentity,
  CapacityMeasurement,
} from '../../../../../.vowen/scripts/test/runtime/capacity.mts'
import type { CapacityReferenceCache } from '../../../../../.vowen/scripts/test/runtime/cache.mts'

interface DefaultCacheMockState {
  store: Map<string, unknown>
}

const MOCK_KEY = Symbol.for('vowen.test.capacityCacheMocks')
const mockState: DefaultCacheMockState = {
  store: new Map(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:capacity-ttl-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.capacityCacheMocks')]
          export function createTtlCache() {
            return {
              async get(key) {
                return state.store.get(key)
              },
              async set(key, value) {
                state.store.set(key, value)
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/test/runtime/cache.mts') &&
      specifier === '../../cache/ttl/store.mts'
    ) {
      return { shortCircuit: true, url: 'mock:capacity-ttl-store' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CAPACITY_REFERENCE_TTL_MS,
  loadCapacityReference,
  storeCapacityReference,
} = await import('../../../../../.vowen/scripts/test/runtime/cache.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeIdentity(
  overrides: Partial<CapacityIdentity> = {},
): CapacityIdentity {
  return {
    hardware: '["host","darwin","arm64",["Apple M3"]]',
    runtime: '["v24.0.0","13.0",[]]',
    workload: 'workload-sha',
    workers: 4,
    ...overrides,
  }
}

function makeMeasurement(
  overrides: Partial<CapacityMeasurement> = {},
): CapacityMeasurement {
  return {
    identity: makeIdentity(),
    measuredAt: 1_700_000_000_000,
    sampleMs: 50,
    serial: [10, 12, 11],
    parallel: [30, 32, 31],
    ...overrides,
  }
}

function createMemoryCache(): {
  cache: CapacityReferenceCache
  data: Map<string, unknown>
} {
  const data = new Map<string, unknown>()
  return {
    data,
    cache: {
      async get<T>(key: string) {
        return data.get(key) as T | undefined
      },
      async set<T>(key: string, value: T) {
        data.set(key, value)
      },
    },
  }
}

test('CAPACITY_REFERENCE_TTL_MS equals 7 days in milliseconds', () => {
  assert.equal(CAPACITY_REFERENCE_TTL_MS, 7 * 24 * 60 * 60 * 1000)
})

test('storeCapacityReference stores only valid measurements on AC power and swallows cache errors', async () => {
  const { cache, data } = createMemoryCache()
  const measurement = makeMeasurement()

  assert.equal(
    await storeCapacityReference({
      measurement,
      power: { state: 'battery' },
      cache,
    }),
    false,
  )
  assert.equal(
    await storeCapacityReference({
      measurement,
      power: { state: 'unknown' },
      cache,
    }),
    false,
  )
  assert.equal(
    await storeCapacityReference({
      measurement: makeMeasurement({ serial: [] }),
      power: { state: 'ac' },
      cache,
    }),
    false,
  )
  assert.equal(data.size, 0)

  assert.equal(
    await storeCapacityReference({
      measurement,
      power: { state: 'ac' },
      cache,
    }),
    true,
  )
  assert.deepEqual(
    data.get(capacityIdentityKey(measurement.identity)),
    measurement,
  )

  const failingCache: CapacityReferenceCache = {
    async get() {
      return undefined
    },
    async set() {
      throw new Error('disk full')
    },
  }
  assert.equal(
    await storeCapacityReference({
      measurement,
      power: { state: 'ac' },
      cache: failingCache,
    }),
    false,
  )
})

test('loadCapacityReference validates cached entry, clock, TTL, identity, and cache errors', async () => {
  const identity = makeIdentity()
  const key = capacityIdentityKey(identity)
  const { cache, data } = createMemoryCache()

  assert.equal(
    await loadCapacityReference({ identity, cache, now: 1_700_000_000_100 }),
    undefined,
  )

  data.set(key, { invalid: true })
  assert.equal(
    await loadCapacityReference({ identity, cache, now: 1_700_000_000_100 }),
    undefined,
  )

  const valid = makeMeasurement({ measuredAt: 1_000 })
  data.set(key, valid)

  assert.deepEqual(
    await loadCapacityReference({
      identity,
      cache,
      now: 1_000 + 500,
      ttlMs: 1_000,
    }),
    valid,
  )

  assert.equal(
    await loadCapacityReference({
      identity,
      cache,
      now: Number.NaN,
      ttlMs: 1_000,
    }),
    undefined,
  )
  assert.equal(
    await loadCapacityReference({
      identity,
      cache,
      now: 1_500,
      ttlMs: 0,
    }),
    undefined,
  )
  assert.equal(
    await loadCapacityReference({
      identity,
      cache,
      now: 1_500,
      ttlMs: Number.POSITIVE_INFINITY,
    }),
    undefined,
  )
  assert.equal(
    await loadCapacityReference({
      identity,
      cache,
      now: 999,
      ttlMs: 1_000,
    }),
    undefined,
  )
  assert.equal(
    await loadCapacityReference({
      identity,
      cache,
      now: 2_001,
      ttlMs: 1_000,
    }),
    undefined,
  )

  data.set(
    key,
    makeMeasurement({
      identity: makeIdentity({ runtime: 'other-runtime' }),
      measuredAt: 1_000,
    }),
  )
  assert.equal(
    await loadCapacityReference({
      identity,
      cache,
      now: 1_500,
      ttlMs: 1_000,
    }),
    undefined,
  )

  const throwingCache: CapacityReferenceCache = {
    async get() {
      throw new Error('corrupt cache')
    },
    async set() {
      return undefined
    },
  }
  assert.equal(
    await loadCapacityReference({ identity, cache: throwingCache }),
    undefined,
  )
})

test('storeCapacityReference and loadCapacityReference fall back to the default TTL cache and Date.now()', async () => {
  mockState.store.clear()
  const identity = makeIdentity()
  const freshMeasurement = makeMeasurement({
    identity,
    measuredAt: Date.now() - 100,
  })

  assert.equal(
    await storeCapacityReference({
      measurement: freshMeasurement,
      power: { state: 'ac' },
    }),
    true,
  )
  assert.deepEqual(await loadCapacityReference({ identity }), freshMeasurement)
})
