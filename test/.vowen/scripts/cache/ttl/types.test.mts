import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  ClearOptions,
  TtlCache,
  TtlCacheEntry,
  TtlCacheOptions,
} from '../../../../../.vowen/scripts/cache/ttl/types.mts'

describe('cache/ttl/types', () => {
  it('loads as a type-only module at runtime', async () => {
    const mod =
      await import('../../../../../.vowen/scripts/cache/ttl/types.mts')
    assert.equal(typeof mod, 'object')
    assert.deepEqual(Object.keys(mod), [])
  })

  it('defines compatible TTL cache contract shapes', async () => {
    const clearOptions: ClearOptions = { memoOnly: true }
    const entry: TtlCacheEntry<string> = {
      data: 'cached-value',
      expiresAt: 1_700_000_000_000,
    }
    const options: TtlCacheOptions = {
      memoMaxSize: 50,
      memoize: true,
      prefix: 'test-prefix',
      ttl: 60_000,
    }
    const cache: TtlCache = {
      get: async () => undefined,
      getAll: async () => new Map(),
      getOrFetch: async (_key, fetcher) => await fetcher(),
      set: async () => {},
      delete: async () => {},
      deleteAll: async () => 0,
      clear: async () => {},
    }

    assert.equal(clearOptions.memoOnly, true)
    assert.equal(entry.data, 'cached-value')
    assert.equal(options.prefix, 'test-prefix')
    assert.equal(await cache.get('k'), undefined)
    assert.equal(await cache.deleteAll(), 0)
  })
})
