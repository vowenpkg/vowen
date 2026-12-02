import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBrowserTtlCache } from '../../../packages/pasta/src/cache/ttl/browser.mts'
import {
  buildMetaCacheKey,
  createNpmMetaCache,
  getCachePeers,
  getStaleMeta,
  normalizeRegistryUrl,
  PackumentNotFoundError,
  rememberStaleMeta,
} from '../../../packages/pasta/src/eco/npm/meta-cache/shared.mts'
import {
  fetchPackumentSlim,
  resolvePackumentSlim,
} from '../../../packages/pasta/src/eco/npm/meta-cache/shared-policy.mts'
import { parseProvenancePredicate } from '../../../packages/pasta/src/eco/npm/registry/index.mts'
import { lruSet } from '../../../packages/pasta/src/cache/ttl/shared.mts'

vi.mock(
  import('../../../packages/pasta/src/primordials/date.mts'),
  async importOriginal => ({
    ...(await importOriginal()),
    DateNow: () => Date.now(),
  }),
)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(1000)
})
afterEach(() => vi.useRealTimers())
const RAW = {
  name: 'example',
  'dist-tags': { latest: '1.0.0' },
  versions: {
    '1.0.0': {
      name: 'example',
      version: '1.0.0',
      dist: { tarball: 'https://example.test/example.tgz' },
    },
  },
}
function policyFixture() {
  const json = vi.fn(async () => RAW)
  const platform = {
    createCache: createBrowserTtlCache,
    getDefaultCache: () => cache,
    http: { json },
  }
  const cache = createNpmMetaCache(platform, { prefix: 'vowen-policy' })
  const key = buildMetaCacheKey(
    'https://registry.npmjs.org',
    'example',
    'abbreviated',
  )
  return { platform, cache, json, key }
}
const notFound = () =>
  Object.assign(new Error('missing'), { response: { status: 404 } })

describe('metadata cache failure policy with injected cache and HTTP capabilities', () => {
  it('propagates an ordinary refresh error when no stale data exists', async () => {
    const { platform, json } = policyFixture()
    const failure = new Error('offline without prior data')
    json.mockRejectedValue(failure)
    await expect(resolvePackumentSlim(platform, 'example')).rejects.toBe(
      failure,
    )
    expect(json).toHaveBeenCalledTimes(1)
  })

  it('publishes a successful forced refresh after the coalescing window and supports default cache options', async () => {
    const { platform, json } = policyFixture()
    await resolvePackumentSlim(platform, 'example')
    vi.setSystemTime(31_001)
    json.mockResolvedValue({ ...RAW, name: 'updated example' })
    expect(
      (await resolvePackumentSlim(platform, 'example', { force: true })).name,
    ).toBe('updated example')
    expect(json).toHaveBeenCalledTimes(2)
    const defaults = createNpmMetaCache(platform)
    await defaults.set('key', 42)
    expect(await defaults.get('key')).toBe(42)
  })
  it('serves persisted data after a refresh error and coalesces subsequent requests through the storm cache', async () => {
    const { platform, cache, json, key } = policyFixture()
    const initial = await resolvePackumentSlim(platform, 'example')
    await cache.delete(key)
    json.mockRejectedValue(new Error('offline'))
    const stale = await resolvePackumentSlim(platform, 'example')
    expect(stale).toEqual(initial)
    expect(stale).not.toBe(initial)
    expect(await resolvePackumentSlim(platform, 'example')).toEqual(initial)
    expect(json).toHaveBeenCalledTimes(2)
    expect(await getCachePeers(platform, cache).storm.get(key)).toEqual(initial)
  })

  it('coalesces a recent forced refresh and uses stale data when an older forced refresh fails', async () => {
    const { platform, cache, json } = policyFixture()
    const initial = await resolvePackumentSlim(platform, 'example')
    expect(
      await resolvePackumentSlim(platform, 'example', { force: true }),
    ).toEqual(initial)
    expect(json).toHaveBeenCalledTimes(1)
    vi.setSystemTime(31_001)
    json.mockRejectedValue(new Error('offline'))
    expect(
      await resolvePackumentSlim(platform, 'example', { force: true }),
    ).toEqual(initial)
    expect(json).toHaveBeenCalledTimes(2)
    expect(
      await getStaleMeta(
        platform,
        cache,
        buildMetaCacheKey(
          'https://registry.npmjs.org',
          'example',
          'abbreviated',
        ),
      ),
    ).toEqual(initial)
  })

  it('propagates a forced refresh error when there is no known-good data', async () => {
    const { platform, json } = policyFixture()
    const failure = new Error('offline')
    json.mockRejectedValue(failure)
    await expect(
      resolvePackumentSlim(platform, 'example', { force: true }),
    ).rejects.toBe(failure)
    expect(json).toHaveBeenCalledTimes(1)
  })

  it('negative-caches a definitive forced 404 and refetches after the negative window expires', async () => {
    const { platform, cache, json, key } = policyFixture()
    json.mockRejectedValueOnce(notFound())
    await expect(
      resolvePackumentSlim(platform, 'example', { force: true }),
    ).rejects.toBeInstanceOf(PackumentNotFoundError)
    expect(await cache.get(key)).toEqual({
      kind: 'miss',
      status: 404,
      cachedAt: 1000,
    })
    await expect(
      resolvePackumentSlim(platform, 'example'),
    ).rejects.toBeInstanceOf(PackumentNotFoundError)
    expect(json).toHaveBeenCalledTimes(1)
    vi.setSystemTime(46_001)
    const recovered = await resolvePackumentSlim(platform, 'example')
    expect(recovered.name).toBe('example')
    expect(json).toHaveBeenCalledTimes(2)
  })

  it('discards a fresh negative entry when persisted known-good data exists', async () => {
    const { platform, cache, json, key } = policyFixture()
    const initial = await resolvePackumentSlim(platform, 'example')
    await cache.set(key, { kind: 'miss', status: 404, cachedAt: 1000 })
    const recovered = await resolvePackumentSlim(platform, 'example')
    expect(recovered).toEqual(initial)
    expect(json).toHaveBeenCalledTimes(2)
    expect((await cache.get(key)).kind).toBe('hit')
  })

  it('serves known-good data even when the refresh reports a new 404', async () => {
    const { platform, cache, json, key } = policyFixture()
    const initial = await resolvePackumentSlim(platform, 'example')
    await cache.delete(key)
    json.mockRejectedValue(notFound())
    expect(await resolvePackumentSlim(platform, 'example')).toEqual(initial)
    expect(json).toHaveBeenCalledTimes(2)
  })

  it('requests the full metadata variant with bounded retries and a normalized registry path', async () => {
    const { platform, json } = policyFixture()
    const result = await resolvePackumentSlim(platform, 'example', {
      registry: 'https://REGISTRY.example.test/base',
      variant: 'full',
      retries: 99,
      timeout: 123,
    })
    expect(result.name).toBe('example')
    expect(json).toHaveBeenCalledWith(
      'https://registry.example.test/base/example',
      { headers: { Accept: 'application/json' }, retries: 5, timeout: 123 },
    )
    expect(
      (
        await fetchPackumentSlim('example', {
          http: platform.http,
          registry: 'https://registry.example.test/',
          variant: 'full',
          retries: 0,
        })
      ).name,
    ).toBe('example')
  })

  it('creates peer caches lazily and keeps caller-visible stale values independent', async () => {
    const { platform } = policyFixture()
    const cache = createBrowserTtlCache({ prefix: 'external' })
    const peers = getCachePeers(platform, cache)
    expect(getCachePeers(platform, cache)).toBe(peers)
    expect(await getStaleMeta(platform, cache, 'key')).toBeUndefined()
    const meta = { name: 'example', versions: {}, distTags: {}, time: {} }
    await rememberStaleMeta(platform, cache, 'key', meta)
    meta.name = 'changed by caller'
    const stored = await getStaleMeta(platform, cache, 'key')
    expect(stored.name).toBe('example')
    stored.name = 'changed by reader'
    expect((await getStaleMeta(platform, cache, 'key')).name).toBe('example')
    expect(normalizeRegistryUrl('not a URL')).toBe('not a URL')
    expect(normalizeRegistryUrl('https://REGISTRY.example.test/path?x=1')).toBe(
      'https://registry.example.test/path/?x=1',
    )
    expect(
      new PackumentNotFoundError('example', 404, 'custom missing message')
        .message,
    ).toBe('custom missing message')
  })
})

it('handles an accessor that invalidates its attestation array after validation', () => {
  let reads = 0
  const bundle = {
    get attestations() {
      reads += 1
      return reads === 1 ? [] : undefined
    },
  }
  expect(parseProvenancePredicate(bundle)).toBeUndefined()
  expect(reads).toBe(2)
})

it('keeps an empty memo cache empty when the requested capacity is zero', () => {
  const memo = new Map()
  lruSet(memo, 0, 'key', { data: 'value', expiresAt: 1000 })
  expect([...memo]).toEqual([])
})
