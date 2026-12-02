import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const tempHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-ttl-store-'))

interface StoreMockState {
  homedir: string
  renameFailure: Error | null
  rmFailure: Error | null
}

const MOCK_KEY = Symbol.for('vowen.test.ttlStoreMocks')
const mockState: StoreMockState = {
  homedir: tempHome,
  renameFailure: null,
  rmFailure: null,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ttl-store-os') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ttlStoreMocks')]
          export default {
            homedir: () => state.homedir,
          }
        `,
      }
    }
    if (url === 'mock:ttl-store-fs-promises') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs/promises'
          const state = globalThis[Symbol.for('vowen.test.ttlStoreMocks')]
          export const mkdir = realFs.mkdir
          export const readFile = realFs.readFile
          export const writeFile = realFs.writeFile
          export async function rename(oldPath, newPath) {
            if (state.renameFailure) {
              const err = state.renameFailure
              state.renameFailure = null
              throw err
            }
            return realFs.rename(oldPath, newPath)
          }
          export async function rm(target, options) {
            if (state.rmFailure) {
              const err = state.rmFailure
              state.rmFailure = null
              throw err
            }
            return realFs.rm(target, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cache/ttl/store.mts')) {
      if (specifier === 'node:os') {
        return { shortCircuit: true, url: 'mock:ttl-store-os' }
      }
      if (specifier === 'node:fs/promises') {
        return { shortCircuit: true, url: 'mock:ttl-store-fs-promises' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { createTtlCache } =
  await import('../../../../../.vowen/scripts/cache/ttl/store.mts')

const cacheDir = path.join(tempHome, '.cache', 'vowen', 'ttl')
const indexFile = path.join(cacheDir, 'keys.json')

function diskFileFor(prefix: string, key: string): string {
  const hash = createHash('sha256').update(`${prefix}:${key}`).digest('hex')
  return path.join(cacheDir, `${hash}.json`)
}

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempHome, { recursive: true, force: true })
})

test('createTtlCache rejects wildcards in prefix and keys', async () => {
  assert.throws(
    () => createTtlCache({ prefix: 'bad*prefix' }),
    /Cache prefix cannot contain wildcards/,
  )
  const cache = createTtlCache()
  assert.throws(() => cache.get('a*b'), /Cache key cannot contain wildcards/)
  assert.throws(() => cache.set('a*b', 1), /Cache key cannot contain wildcards/)
  await assert.rejects(
    () => cache.getOrFetch('a*b', async () => 1),
    /Cache key cannot contain wildcards/,
  )
  await assert.rejects(
    () => cache.delete('a*b'),
    /Cache key cannot contain wildcards/,
  )
})

test('set, get, memoization, LRU eviction, and memoMaxSize: 0 work as specified', async () => {
  mkdirSync(cacheDir, { recursive: true })
  const cache = createTtlCache({ prefix: 'lru', memoMaxSize: 2, ttl: 60_000 })
  await cache.clear()

  await cache.set('a', 1)
  await cache.set('b', 2)
  // Touch 'a' via memo hit so 'b' becomes the least-recently-used entry
  assert.equal(await cache.get('a'), 1)
  await cache.set('c', 3)

  // Clear disk for 'b' and 'a' to prove 'a' and 'c' are in memo while 'b' was evicted
  rmSync(diskFileFor('lru', 'b'), { force: true })
  rmSync(diskFileFor('lru', 'a'), { force: true })
  assert.equal(await cache.get('a'), 1)
  assert.equal(await cache.get('b'), undefined)
  assert.equal(await cache.get('c'), 3)

  // memoMaxSize: 0 disables in-memory storage even when memoize: true
  const zeroMemo = createTtlCache({ prefix: 'zero-memo', memoMaxSize: 0 })
  await zeroMemo.set('k', 'v')
  rmSync(diskFileFor('zero-memo', 'k'), { force: true })
  assert.equal(await zeroMemo.get('k'), undefined)

  // memoize: false skips memo on both write and disk read
  const diskOnly = createTtlCache({ prefix: 'disk-only', memoize: false })
  await diskOnly.set('k', 'disk-val')
  assert.equal(await diskOnly.get('k'), 'disk-val')
  rmSync(diskFileFor('disk-only', 'k'), { force: true })
  assert.equal(await diskOnly.get('k'), undefined)

  // Re-reading from disk with memoize: true populates memo
  const reader = createTtlCache({ prefix: 'rehydrate', ttl: 60_000 })
  await reader.set('k', 'persisted')
  await reader.clear({ memoOnly: true })
  assert.equal(await reader.get('k'), 'persisted')
  rmSync(diskFileFor('rehydrate', 'k'), { force: true })
  assert.equal(await reader.get('k'), 'persisted')
})

test('expiration handles both past-TTL and excessive future clock skew', async t => {
  let now = 1_000_000
  t.mock.method(Date, 'now', () => now)

  const cache = createTtlCache({ prefix: 'ttl', ttl: 5000 })
  await cache.set('short', 'alive')
  assert.equal(await cache.get('short'), 'alive')

  // Advance past TTL: memo entry expires and falls back to disk, which also expires & deletes file
  now += 6000
  assert.equal(await cache.get('short'), undefined)
  assert.throws(() => readFileSync(diskFileFor('ttl', 'short'), 'utf8'))

  // Future skew > ttl + 10_000ms treats entry as expired
  await cache.set('skew', 'value')
  now -= 20_000
  assert.equal(await cache.get('skew'), undefined)
})

test('getAll and deleteAll handle patterns, prefixes, and stale index files', async () => {
  const a = createTtlCache({ prefix: 'alpha', ttl: 60_000 })
  const b = createTtlCache({ prefix: 'beta', ttl: 60_000 })
  await a.clear()
  await b.clear()

  await a.set('user:1', 'one')
  await a.set('user:2', 'two')
  await a.set('exact-key', 'exact')
  await b.set('user:1', 'beta-one')

  const matched = await a.getAll<string>('user:*')
  assert.deepEqual([...matched.entries()].toSorted(), [
    ['user:1', 'one'],
    ['user:2', 'two'],
  ])

  const exactMatch = await a.getAll<string>('exact-key')
  assert.deepEqual([...exactMatch.entries()], [['exact-key', 'exact']])

  // Corrupt or non-array keys.json degrades cleanly; mixed-type arrays filter non-strings
  writeFileSync(indexFile, '{not-json')
  const fromMemo = await a.getAll<string>('user:*')
  assert.equal(fromMemo.size, 2)

  writeFileSync(indexFile, JSON.stringify({ not: 'an-array' }))
  assert.equal((await a.getAll<string>('user:*')).size, 2)

  writeFileSync(
    indexFile,
    JSON.stringify(['alpha:user:1', 'alpha:missing', 42, null, 'beta:user:1']),
  )
  await a.clear({ memoOnly: true })
  const filtered = await a.getAll<string>('*')
  assert.deepEqual([...filtered.entries()], [['user:1', 'one']])

  // Restore keys and verify delete and deleteAll isolate by prefix and pattern
  await a.set('user:2', 'two')
  await a.set('other', 'keep')
  await b.set('user:1', 'beta-one')

  await a.delete('other')
  assert.equal(await a.get('other'), undefined)

  const deletedCount = await a.deleteAll('user:*')
  assert.equal(deletedCount, 2)
  assert.equal(await a.get('user:1'), undefined)
  assert.equal(await b.get('user:1'), 'beta-one')

  // Default deleteAll() pattern is '*' (removes both 'last' and stale 'missing' index entry)
  await a.set('last', 'bye')
  assert.equal(await a.deleteAll(), 2)
  assert.equal(await b.get('user:1'), 'beta-one')
})

test('getOrFetch deduplicates concurrent fetches, skips caching undefined, and cleans inflight on error', async () => {
  const cache = createTtlCache({ prefix: 'fetch', ttl: 60_000 })
  await cache.clear()

  let calls = 0
  let release!: (value: string) => void
  const gate = new Promise<string>(resolve => {
    release = resolve
  })

  const p1 = cache.getOrFetch('shared', () => {
    calls += 1
    return gate
  })
  const p2 = cache.getOrFetch('shared', () => {
    calls += 1
    return gate
  })
  release('computed')
  assert.deepEqual(await Promise.all([p1, p2]), ['computed', 'computed'])
  assert.equal(calls, 1)

  // Cached hit avoids calling fetcher
  const cached = await cache.getOrFetch('shared', async () => {
    calls += 1
    return 'new'
  })
  assert.equal(cached, 'computed')
  assert.equal(calls, 1)

  // Returning undefined does not write to cache
  const undefResult = await cache.getOrFetch('empty', async () => undefined)
  assert.equal(undefResult, undefined)
  assert.equal(await cache.get('empty'), undefined)

  // Fetcher rejection clears inflight so retry runs fresh
  await assert.rejects(
    () =>
      cache.getOrFetch('flaky', async () => {
        throw new Error('upstream down')
      }),
    /upstream down/,
  )
  assert.equal(
    await cache.getOrFetch('flaky', async () => 'recovered'),
    'recovered',
  )
})

test('write cleans up temp file and rethrows when rename fails, even if cleanup rm fails', async () => {
  const cache = createTtlCache({ prefix: 'err', ttl: 60_000 })
  await cache.clear()

  mockState.renameFailure = new Error('EXDEV rename failed')
  await assert.rejects(() => cache.set('k1', 'v1'), /EXDEV rename failed/)

  mockState.renameFailure = new Error('EIO rename failed')
  mockState.rmFailure = new Error('EPERM rm failed')
  await assert.rejects(() => cache.set('k2', 'v2'), /EIO rename failed/)
})
