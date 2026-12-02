import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { TtlCache, TtlCacheEntry, TtlCacheOptions } from './types.mts'

const DEFAULT_TTL_MS = 5 * 60 * 1000
const MAX_FUTURE_SKEW_MS = 10_000
const cacheDir = path.join(os.homedir(), '.cache', 'vowen', 'ttl')
const indexFile = path.join(cacheDir, 'keys.json')

/**
 * Persistent TTL cache with a bounded in-memory LRU and per-key fetch dedupe.
 */
export function createTtlCache(options?: TtlCacheOptions): TtlCache {
  const opts = {
    ttl: DEFAULT_TTL_MS,
    memoize: true,
    memoMaxSize: 1000,
    prefix: 'ttl-cache',
    ...options,
  }
  if (opts.prefix.includes('*')) {
    throw new TypeError('Cache prefix cannot contain wildcards (*)')
  }
  const memo = new Map<string, TtlCacheEntry<unknown>>()
  const inflight = new Map<string, Promise<unknown>>()
  const fullKey = (key: string) => {
    if (key.includes('*')) {
      throw new TypeError('Cache key cannot contain wildcards (*)')
    }
    return `${opts.prefix}:${key}`
  }
  const fileFor = (key: string) =>
    path.join(
      cacheDir,
      createHash('sha256').update(key).digest('hex') + '.json',
    )
  async function allKeys(): Promise<string[]> {
    try {
      const keys = JSON.parse(await readFile(indexFile, 'utf8'))
      return Array.isArray(keys)
        ? keys.filter(key => typeof key === 'string')
        : []
    } catch {
      return []
    }
  }
  async function saveKeys(keys: string[]): Promise<void> {
    const temp = `${indexFile}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify([...new Set(keys)]), { mode: 0o600 })
    await rename(temp, indexFile)
  }
  const expired = (entry: TtlCacheEntry<unknown>) =>
    Date.now() > entry.expiresAt ||
    entry.expiresAt > Date.now() + opts.ttl + MAX_FUTURE_SKEW_MS
  const memoSet = (key: string, entry: TtlCacheEntry<unknown>) => {
    memo.delete(key)
    while (memo.size >= opts.memoMaxSize && memo.size > 0) {
      memo.delete(memo.keys().next().value!)
    }
    if (opts.memoMaxSize > 0) {
      memo.set(key, entry)
    }
  }
  async function read<T>(key: string): Promise<T | undefined> {
    const hot = memo.get(key)
    if (hot) {
      if (!expired(hot)) {
        memo.delete(key)
        memo.set(key, hot)
        return hot.data as T
      }
      memo.delete(key)
    }
    try {
      const entry = JSON.parse(
        await readFile(fileFor(key), 'utf8'),
      ) as TtlCacheEntry<T>
      if (expired(entry)) {
        await rm(fileFor(key), { force: true })
        return undefined
      }
      if (opts.memoize) {
        memoSet(key, entry)
      }
      return entry.data
    } catch {
      return undefined
    }
  }
  async function write<T>(key: string, data: T): Promise<void> {
    const entry = { data, expiresAt: Date.now() + opts.ttl }
    if (opts.memoize) {
      memoSet(key, entry)
    }
    await mkdir(cacheDir, { recursive: true })
    const file = fileFor(key),
      temp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`
    try {
      await writeFile(temp, JSON.stringify(entry), { mode: 0o600 })
      await rename(temp, file)
      await saveKeys([...(await allKeys()), key])
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      throw error
    }
  }
  function matches(key: string, pattern: string): boolean {
    const expression = new RegExp(
      `^${pattern
        .split('*')
        .map(part => part.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&'))
        .join('.*')}$`,
    )
    return expression.test(key)
  }
  return {
    get: <T,>(key: string) => read<T>(fullKey(key)),
    async getAll<T>(pattern: string) {
      const result = new Map<string, T>()
      const keys = new Set([...(await allKeys()), ...memo.keys()])
      for (const key of keys) {
        if (
          key.startsWith(`${opts.prefix}:`) &&
          matches(key.slice(opts.prefix.length + 1), pattern)
        ) {
          const value = await read<T>(key)
          if (value !== undefined) {
            result.set(key.slice(opts.prefix.length + 1), value)
          }
        }
      }
      return result
    },
    async getOrFetch<T>(key: string, fetcher: () => Promise<T>) {
      const full = fullKey(key),
        cached = await read<T>(full)
      if (cached !== undefined) {
        return cached
      }
      const pending = inflight.get(full)
      if (pending) {
        return pending as Promise<T>
      }
      const request = fetcher()
        .then(async value => {
          if (value !== undefined) {
            await write(full, value)
          }
          return value
        })
        .finally(() => inflight.delete(full))
      inflight.set(full, request)
      return request
    },
    set: <T,>(key: string, data: T) => write(fullKey(key), data),
    async delete(key: string) {
      const full = fullKey(key)
      memo.delete(full)
      await rm(fileFor(full), { force: true })
      await saveKeys((await allKeys()).filter(entry => entry !== full))
    },
    async deleteAll(pattern = '*') {
      let count = 0
      const keys = new Set([...(await allKeys()), ...memo.keys()])
      for (const key of keys) {
        if (
          key.startsWith(`${opts.prefix}:`) &&
          matches(key.slice(opts.prefix.length + 1), pattern)
        ) {
          memo.delete(key)
          await rm(fileFor(key), { force: true })
          count++
        }
      }
      await saveKeys(
        (await allKeys()).filter(
          key =>
            !key.startsWith(`${opts.prefix}:`) ||
            !matches(key.slice(opts.prefix.length + 1), pattern),
        ),
      )
      return count
    },
    async clear(clearOptions) {
      if (!clearOptions?.memoOnly) {
        await this.deleteAll('*')
      } else {
        memo.clear()
      }
    },
  }
}
