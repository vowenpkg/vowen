// MIT licensed. See LICENSE in the generated library.

/**
 * @file The npm registry search endpoint. Unauthenticated, so it is cacheable,
 *   on a short TTL: search is a ranked view over a corpus that changes
 *   continuously and is never correct for long. See `SEARCH_TTL_MS` in
 *   `./cache` for the reasoning. Pagination here is offset based (`from` and
 *   `size`), not the opaque cursor Vowen service client uses for its own
 *   paginated routes. `nextSearchFrom` does the one piece of arithmetic worth
 *   centralizing: deciding when to stop. Walking off the end of a result set is
 *   the classic offset-pagination bug, and it shows up as an infinite loop
 *   rather than an error.
 */

import { buildNpmCacheKey, readThroughCache, selectNpmCache } from './cache.mts'
import { buildQuery, resolveRegistry } from './client.mts'

/**
 * The package identity carried by one search hit.
 */

/**
 * One search result, with the ranking and popularity signals npm attaches.
 */

/**
 * One page of search results.
 */

/**
 * A search request. `from` and `size` are the offset window; npm applies its
 * own defaults when they are omitted.
 */

/**
 * The `from` offset for the next page, or undefined when there is none.
 *
 * Answers undefined on an unreachable read as well as on the last page. A
 * failed page tells us nothing about whether more results exist, and treating
 * it as "keep going" turns one network blip into an endless paging loop.
 */
export function nextSearchFrom(params, read) {
  if (!read.reachable || read.total === undefined) {
    return undefined
  }
  const from = params.from ?? 0
  const consumed = from + read.objects.length
  // No progress means the registry returned an empty page while claiming more
  // results exist. Advancing anyway would re-request the same offset forever.
  if (read.objects.length === 0 || consumed >= read.total) {
    return undefined
  }
  return consumed
}

/**
 * Search the registry for packages.
 *
 * Cached for `SEARCH_TTL_MS` when the caller supplied a cache. The cache key
 * covers the registry and all three query parameters, so a different page or a
 * different page size is a different entry rather than a wrong hit.
 */
export async function searchPackages(params, options) {
  const opts = { __proto__: null, ...options }
  const registry = resolveRegistry(opts.registry)
  const query = buildQuery({
    from: params.from,
    size: params.size,
    text: params.text,
  })
  const url = `${registry}/-/v1/search${query}`
  const key = buildNpmCacheKey(registry, 'search', [
    params.text,
    params.size,
    params.from,
  ])
  const fetcher = async () => {
    try {
      const json = await opts.http.json(url)
      return {
        objects: Array.isArray(json.objects) ? json.objects : [],
        reachable: true,
        time: json.time,
        total: json.total,
      }
    } catch {
      return { objects: [], reachable: false }
    }
  }
  const read = await readThroughCache(key, fetcher, {
    cache: selectNpmCache(opts, 'search'),
    cacheClass: 'search',
  })
  // Never let a failed read occupy the entry for a full TTL; the registry may
  // already be back by the time the next caller asks.
  if (!read.reachable) {
    await selectNpmCache(opts, 'search')?.delete(key)
  }
  return read
}
