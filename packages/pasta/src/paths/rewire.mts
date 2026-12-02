// MIT licensed. See LICENSE in the generated library.
// Copyright (c) 2026 Vowen Authors
// MIT licensed. See LICENSE in the generated library.

/**
 * @file Path rewiring utilities for testing. Allows tests to override
 *   os.tmpdir() and os.homedir() without directly modifying them. Features:
 *
 *   - Test-friendly setPath/clearPath/resetPaths that work in
 *     beforeEach/afterEach
 *   - Automatic cache invalidation for path-dependent modules
 *   - Independent state for each physical module copy
 */

import { MapCtor } from '../primordials/map-set.mts'
// Overrides and callbacks belong to this copied module instance.
const testOverrides = new MapCtor()
const cacheInvalidationCallbacks = []

/**
 * Clear a specific path override.
 */
export function clearPath(key) {
  testOverrides.delete(key)
  // Invalidate all path-related caches
  invalidateCaches()
}

/**
 * Get a path value, checking overrides first.
 *
 * Resolution order:
 *
 * 1. Test overrides, set via setPath in beforeEach.
 * 2. Original function call, recomputed on every call.
 *
 * `originalFn` is not memoized here: its typical inputs (env vars such as
 * HOME / SOCKET_HOME, os.homedir(), os.tmpdir()) can change without going
 * through setPath/clearPath/resetPaths - `env/rewire`'s setEnv/clearEnv, or a
 * direct process.env write, update those inputs without calling this
 * module's invalidateCaches(). A memo keyed only on `key` would then serve a
 * value computed against the OLD input forever, since nothing here observes
 * the env change to know the memo is stale. `originalFn` is a cheap pure
 * read (a string join, an env lookup) in every current caller, so recomputing
 * it every call costs nothing measurable and removes the staleness class
 * entirely.
 *
 * @internal Used by path getters to support test rewiring
 */
export function getPathValue(key, originalFn) {
  // Check test overrides first
  if (testOverrides.has(key)) {
    return testOverrides.get(key)
  }

  return originalFn()
}

/**
 * Check if a path has been overridden.
 */
export function hasOverride(key) {
  return testOverrides.has(key)
}

/**
 * Run every registered cache-invalidation callback. Called automatically
 * when setPath/clearPath/resetPaths are used, so a module that maintains its
 * OWN cache derived from a path (via registerCacheInvalidation) still gets
 * to clear it on override changes. getPathValue itself has nothing to
 * invalidate - it no longer memoizes - so this only reaches other modules'
 * registered caches.
 *
 * @internal Primarily for internal use, but exported for advanced testing
 */
export function invalidateCaches() {
  // Call registered callbacks
  for (const callback of cacheInvalidationCallbacks) {
    try {
      callback()
    } catch {
      // Ignore errors from cache invalidation
    }
  }
}

/**
 * Register a cache invalidation callback. Called by modules that need to clear
 * their caches when paths change.
 *
 * @internal Used by paths.ts and fs.ts
 */
export function registerCacheInvalidation(callback) {
  cacheInvalidationCallbacks.push(callback)
}

/**
 * Clear all path overrides and reset caches. Useful in afterEach hooks to
 * ensure clean test state.
 *
 * @example
 *   ;```typescript
 *   import { resetPaths } from '#paths/rewire'
 *
 *   afterEach(() => {
 *     resetPaths()
 *   })
 *   ```
 */
export function resetPaths() {
  testOverrides.clear()
  // Invalidate all path-related caches
  invalidateCaches()
}

/**
 * Set a path override for testing. This triggers cache invalidation for
 * path-dependent modules.
 *
 * @example
 *   ;```typescript
 *   import { setPath, resetPaths } from '#paths/rewire'
 *   import { getOsTmpDir } from './'
 *
 *   beforeEach(() => {
 *     setPath('tmpdir', '/custom/tmp')
 *   })
 *
 *   afterEach(() => {
 *     resetPaths()
 *   })
 *
 *   it('should use custom temp directory', () => {
 *     expect(getOsTmpDir()).toBe('/custom/tmp')
 *   })
 *   ```
 */
export function setPath(key, value) {
  testOverrides.set(key, value)
  // Invalidate all path-related caches
  invalidateCaches()
}
