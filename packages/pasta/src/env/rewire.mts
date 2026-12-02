// MIT licensed. See LICENSE in the generated library.
// Copyright (c) 2026 Vowen Authors
// MIT licensed. See LICENSE in the generated library.

/**
 * @file Environment variable rewiring utilities for testing. Uses
 *   AsyncLocalStorage for context-isolated overrides that work with concurrent
 *   tests. Features:
 *
 *   - Context-isolated overrides via withEnv() for advanced use cases
 *   - Test-friendly setEnv/clearEnv/resetEnv that work in beforeEach/afterEach
 *   - Compatible with vi.stubEnv() - reads from process.env as final fallback
 *   - Independent persistent state for each physical module copy
 */

import { IS_NODE } from '../constants/runtime.mts'
import { hasOwn } from '../objects/predicates.mts'
import { envAsBoolean } from './boolean.mts'
import { getNodeAsyncHooks } from '../node/async-hooks.mts'

import { MapCtor } from '../primordials/map-set.mts'

import { ObjectEntries } from '../primordials/object.mts'

// Isolated execution context storage for nested overrides (withEnv/withEnvSync).
// AsyncLocalStorage creates isolated contexts that don't leak between concurrent
// code. Construction is DEFERRED to first use (see getIsolatedOverridesStorage
// below) to keep module import snapshot-safe.
let isolatedOverridesStorage

// Persistent test overrides belong to this copied module instance. Preserve
// the existing import-time Vitest gate; scoped withEnv overrides work separately.
const isVitestEnv = envAsBoolean(safeProcessEnv()?.['VITEST'])
const persistentOverrides = isVitestEnv ? new MapCtor() : undefined

/**
 * Clear a specific environment variable override.
 *
 * @example
 *   ;```typescript
 *   import { setEnv, clearEnv } from '@vowen/utilities/env/rewire'
 *
 *   setEnv('CI', '1')
 *   clearEnv('CI')
 *   ```
 *
 * @param key - The environment variable name to clear.
 */
export function clearEnv(key) {
  persistentOverrides?.delete(key)
}

/**
 * Lazily load the async_hooks module. Aliases the canonical `node/async-hooks`
 * accessor, the single owner of the bundler-safe require; kept as an export so
 * this module's surface is unchanged.
 *
 * @private
 */
export const getAsyncHooks = getNodeAsyncHooks

/**
 * Get an environment variable value, checking overrides first.
 *
 * Resolution order: 1. Isolated overrides (temporary - set via
 * withEnv/withEnvSync) 2. Module overrides (persistent - set via setEnv in
 * beforeEach) 3. process.env (including vi.stubEnv modifications)
 *
 * @example
 *   ;```typescript
 *   import { getEnvValue } from '@vowen/utilities/env/rewire'
 *
 *   const value = getEnvValue('NODE_ENV')
 *   // e.g. 'production' or undefined
 *   ```
 *
 * @internal Used by env getters to support test rewiring
 */
export function getEnvValue(key) {
  // Check isolated overrides first (highest priority - temporary via withEnv)
  const isolatedOverrides = getIsolatedOverrides()
  if (isolatedOverrides?.has(key)) {
    return isolatedOverrides.get(key)
  }

  // Check module overrides (persistent via setEnv in beforeEach)
  if (persistentOverrides?.has(key)) {
    return persistentOverrides.get(key)
  }

  // Fall back to process.env (works with vi.stubEnv)
  return safeProcessEnv()?.[key]
}

/**
 * Get the current isolated-override map, or undefined when none is active.
 * Off Node, in browser bundles, there is no AsyncLocalStorage and no isolated
 * context — env getters fall straight through to the other tiers.
 *
 * @private
 */
export function getIsolatedOverrides() {
  return IS_NODE ? getIsolatedOverridesStorage().getStore() : undefined
}

/**
 * Get the module-local AsyncLocalStorage used for nested env overrides
 * (withEnv/withEnvSync).
 *
 * Constructed LAZILY (memoized) rather than at module-eval: an
 * AsyncLocalStorage holds a live native handle, and constructing it at import
 * time pins that handle into every module transitively importing this leaf —
 * aborting V8 --build-snapshot serialization. Deferring to first use keeps the
 * single-store semantics while leaving module import snapshot-safe.
 *
 * @private
 */
export function getIsolatedOverridesStorage() {
  if (isolatedOverridesStorage === undefined) {
    const { AsyncLocalStorage } = getNodeAsyncHooks()
    isolatedOverridesStorage = new AsyncLocalStorage()
  }
  return isolatedOverridesStorage
}

/**
 * Check if an environment variable has been overridden.
 *
 * @example
 *   ;```typescript
 *   import { setEnv, hasOverride } from '@vowen/utilities/env/rewire'
 *
 *   hasOverride('CI') // false
 *   setEnv('CI', '1')
 *   hasOverride('CI') // true
 *   ```
 *
 * @param key - The environment variable name to check.
 *
 * @returns `true` if the variable has been overridden, `false` otherwise
 */
export function hasOverride(key) {
  const isolatedOverrides = getIsolatedOverrides()
  return !!(isolatedOverrides?.has(key) || persistentOverrides?.has(key))
}

/**
 * Check if an environment variable key exists, checking overrides first.
 *
 * Resolution order: 1. Isolated overrides (temporary - set via
 * withEnv/withEnvSync) 2. Module overrides (persistent - set via setEnv in
 * beforeEach) 3. process.env (including vi.stubEnv modifications)
 *
 * @example
 *   ;```typescript
 *   import { isInEnv } from '@vowen/utilities/env/rewire'
 *
 *   isInEnv('PATH') // true (usually set)
 *   isInEnv('MISSING') // false
 *   ```
 *
 * @internal Used by env getters to check for key presence rather than value
 *   truthiness.
 */
export function isInEnv(key) {
  // Check isolated overrides first (highest priority - temporary via withEnv)
  const isolatedOverrides = getIsolatedOverrides()
  if (isolatedOverrides?.has(key)) {
    return true
  }

  // Check module overrides (persistent via setEnv in beforeEach)
  if (persistentOverrides?.has(key)) {
    return true
  }

  // Fall back to process.env (works with vi.stubEnv)
  const env = safeProcessEnv()
  return env ? hasOwn(env, key) : false
}

/**
 * Clear all environment variable overrides. Useful in afterEach hooks to ensure
 * clean test state.
 *
 * @example
 *   ;```typescript
 *   import { resetEnv } from './rewire.mts'
 *
 *   afterEach(() => {
 *     resetEnv()
 *   })
 *   ```
 */
export function resetEnv() {
  persistentOverrides?.clear()
}

/**
 * Read `process.env` without assuming a real Node `process`. Probes the
 * GLOBAL `process` via `typeof` (no `node:process` import — webpack throws
 * UnhandledSchemeError on `node:` specifiers before the `browser`-field stubs
 * apply), so browser bundles load this leaf cleanly and env getters read as
 * unset instead of throwing.
 *
 * @private
 */
export function safeProcessEnv() {
  return typeof process !== 'undefined' && process ? process.env : undefined
}

/**
 * Set an environment variable override for testing. This does not modify
 * process.env, only affects env getters.
 *
 * Works in test hooks (beforeEach) without needing AsyncLocalStorage context.
 * Each copied module instance owns its persistent overrides.
 *
 * @example
 *   ;```typescript
 *   import { setEnv, resetEnv } from './rewire.mts'
 *   import { isCI } from './ci.mts'
 *
 *   beforeEach(() => {
 *     setEnv('CI', '1')
 *   })
 *
 *   afterEach(() => {
 *     resetEnv()
 *   })
 *
 *   it('should detect CI environment', () => {
 *     expect(isCI()).toBe(true)
 *   })
 *   ```
 */
export function setEnv(key, value) {
  persistentOverrides?.set(key, value)
}

/**
 * Run code with environment overrides in an isolated AsyncLocalStorage context.
 * Creates true context isolation - overrides don't leak to concurrent code.
 *
 * Useful for tests that need temporary overrides without affecting other tests
 * or for nested override scenarios.
 *
 * @example
 *   ;```typescript
 *   import { withEnv } from './rewire.mts'
 *   import { isCI } from './ci.mts'
 *
 *   // Temporary override in isolated context
 *   await withEnv({ CI: '1' }, async () => {
 *     expect(isCI()).toBe(true)
 *   })
 *   expect(isCI()).toBe(false) // Override is gone
 *   ```
 *
 * @example
 *   ;```typescript
 *   // Nested overrides work correctly
 *   setEnv('CI', '1') // Module override (persistent)
 *
 *   await withEnv({ CI: '0' }, async () => {
 *     expect(isCI()).toBe(false) // Isolated override takes precedence
 *   })
 *
 *   expect(isCI()).toBe(true) // Back to module override
 *   ```
 */
export async function withEnv(overrides, fn) {
  const map = new MapCtor(ObjectEntries(overrides))
  return await getIsolatedOverridesStorage().run(map, fn)
}

/**
 * Synchronous version of withEnv for non-async code.
 *
 * @example
 *   ;```typescript
 *   import { withEnvSync } from './rewire.mts'
 *   import { isCI } from './ci.mts'
 *
 *   const result = withEnvSync({ CI: '1' }, () => {
 *     return isCI()
 *   })
 *   expect(result).toBe(true)
 *   ```
 */
export function withEnvSync(overrides, fn) {
  const map = new MapCtor(ObjectEntries(overrides))
  return getIsolatedOverridesStorage().run(map, fn)
}
