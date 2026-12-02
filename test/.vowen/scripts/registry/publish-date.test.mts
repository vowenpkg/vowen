import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type {
  TtlCache,
  TtlCacheOptions,
} from '../../../../.vowen/scripts/cache/ttl/types.mts'

interface HttpCall {
  options: Record<string, unknown> | undefined
  url: string
}

interface MockState {
  cacheCreations: Array<{
    cache: TtlCache
    options: TtlCacheOptions | undefined
  }>
  httpCalls: HttpCall[]
  httpHandler: (
    url: string,
    options: Record<string, unknown> | undefined,
  ) => Promise<unknown>
}

const MOCK_KEY = Symbol.for('vowen.test.publishDateMocks')

function createMemoryTtlCache(): TtlCache {
  const store = new Map<string, unknown>()
  return {
    async clear() {
      store.clear()
    },
    async delete(key: string) {
      store.delete(key)
    },
    async deleteAll() {
      const count = store.size
      store.clear()
      return count
    },
    async get<T>(key: string) {
      return store.get(key) as T | undefined
    },
    async getAll<T>() {
      return new Map(store) as Map<string, T>
    },
    async getOrFetch<T>(key: string, fetcher: () => Promise<T>) {
      if (store.has(key)) {
        return store.get(key) as T
      }
      const value = await fetcher()
      if (value !== undefined) {
        store.set(key, value)
      }
      return value
    },
    async set<T>(key: string, data: T) {
      store.set(key, data)
    },
  }
}

const mockState: MockState = {
  cacheCreations: [],
  httpCalls: [],
  httpHandler: async () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:publish-date-ttl-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.publishDateMocks')]
          export function createTtlCache(options) {
            const cache = state.createCache()
            state.cacheCreations.push({ cache, options })
            return cache
          }
        `,
      }
    }
    if (url === 'mock:publish-date-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.publishDateMocks')]
          export async function httpJson(url, options) {
            state.httpCalls.push({ options, url })
            return await state.httpHandler(url, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/publish-date.mts')
    ) {
      if (specifier === '../cache/ttl/store.mts') {
        return {
          shortCircuit: true,
          url: 'mock:publish-date-ttl-store',
        }
      }
      if (specifier === '../http-request.mts') {
        return {
          shortCircuit: true,
          url: 'mock:publish-date-http-request',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})
;(mockState as MockState & { createCache: () => TtlCache }).createCache =
  createMemoryTtlCache

const { createRegistryPublishDateCache, fetchPackagePublishDate } =
  await import('../../../../.vowen/scripts/registry/publish-date.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMockState(): void {
  mockState.cacheCreations = []
  mockState.httpCalls = []
  mockState.httpHandler = async () => undefined
}

test('createRegistryPublishDateCache sets defaults and allows option overrides', () => {
  resetMockState()

  const defaultOptsCache = createRegistryPublishDateCache()
  assert.ok(defaultOptsCache)
  assert.equal(mockState.cacheCreations.length, 1)
  assert.deepEqual(mockState.cacheCreations[0]?.options, {
    prefix: 'registry-publish-date',
    ttl: 24 * 60 * 60 * 1000,
  })

  const customCache = createRegistryPublishDateCache({
    memoMaxSize: 5,
    prefix: 'custom-publish-date',
    ttl: 60_000,
  })
  assert.ok(customCache)
  assert.equal(mockState.cacheCreations.length, 2)
  assert.deepEqual(mockState.cacheCreations[1]?.options, {
    memoMaxSize: 5,
    prefix: 'custom-publish-date',
    ttl: 60_000,
  })
})

test('fetchPackagePublishDate lazily creates and reuses the default cache singleton', async () => {
  resetMockState()
  mockState.httpHandler = async () => ({
    time: { '1.0.0': '2025-01-15T08:09:10.000Z' },
  })

  const first = await fetchPackagePublishDate('lodash', '1.0.0')
  assert.equal(first, '2025-01-15')
  assert.equal(mockState.cacheCreations.length, 1)
  assert.equal(mockState.httpCalls.length, 1)

  // Second call hits the cached default singleton without creating another cache or fetching again.
  const second = await fetchPackagePublishDate('lodash', '1.0.0')
  assert.equal(second, '2025-01-15')
  assert.equal(mockState.cacheCreations.length, 1)
  assert.equal(mockState.httpCalls.length, 1)
})

test('fetchPackagePublishDate encodes scoped package names and returns ISO date from cache after first fetch', async () => {
  resetMockState()
  const cache = createMemoryTtlCache()
  mockState.httpHandler = async () => ({
    time: { '2.3.4': '2024-11-02T23:59:59.999Z' },
  })

  const date = await fetchPackagePublishDate('@scope/pkg', '2.3.4', cache)
  assert.equal(date, '2024-11-02')
  assert.equal(mockState.httpCalls.length, 1)
  assert.equal(
    mockState.httpCalls[0]?.url,
    'https://registry.npmjs.org/@scope%2Fpkg',
  )
  assert.deepEqual(mockState.httpCalls[0]?.options, {
    headers: { accept: 'application/json' },
    timeout: 10_000,
  })

  const cached = await fetchPackagePublishDate('@scope/pkg', '2.3.4', cache)
  assert.equal(cached, '2024-11-02')
  assert.equal(mockState.httpCalls.length, 1)
})

test('fetchPackagePublishDate returns undefined without retrying or caching when version timestamp is absent or non-string', async () => {
  resetMockState()
  const cache = createMemoryTtlCache()

  mockState.httpHandler = async () => ({ time: { '1.0.0': 123_456 } })
  assert.equal(
    await fetchPackagePublishDate('pkg-nonstring', '1.0.0', cache),
    undefined,
  )
  assert.equal(mockState.httpCalls.length, 1)

  mockState.httpCalls = []
  mockState.httpHandler = async () => ({ time: {} })
  assert.equal(
    await fetchPackagePublishDate('pkg-nonstring', '1.0.0', cache),
    undefined,
  )
  assert.equal(mockState.httpCalls.length, 1)

  mockState.httpCalls = []
  mockState.httpHandler = async () => undefined
  assert.equal(
    await fetchPackagePublishDate('pkg-nonstring', '1.0.0', cache),
    undefined,
  )
  assert.equal(mockState.httpCalls.length, 1)
})

test('fetchPackagePublishDate retries once on transient errors and fails open without caching', async () => {
  resetMockState()
  const cache = createMemoryTtlCache()

  let attempt = 0
  mockState.httpHandler = async () => {
    attempt += 1
    if (attempt === 1) {
      throw new Error('transient timeout')
    }
    return { time: { '3.0.0': '2026-03-04T01:02:03.000Z' } }
  }
  assert.equal(
    await fetchPackagePublishDate('retry-ok', '3.0.0', cache),
    '2026-03-04',
  )
  assert.equal(mockState.httpCalls.length, 2)

  // Now fail both attempts -> returns undefined and is NOT cached.
  mockState.httpCalls = []
  mockState.httpHandler = async () => {
    throw new Error('registry unreachable')
  }
  assert.equal(
    await fetchPackagePublishDate('always-fail', '1.0.0', cache),
    undefined,
  )
  assert.equal(mockState.httpCalls.length, 2)

  // Next call retries fresh rather than returning a cached negative.
  mockState.httpHandler = async () => ({
    time: { '1.0.0': '2026-04-01T00:00:00.000Z' },
  })
  assert.equal(
    await fetchPackagePublishDate('always-fail', '1.0.0', cache),
    '2026-04-01',
  )
  assert.equal(mockState.httpCalls.length, 3)
})
