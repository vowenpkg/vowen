// MIT licensed. See LICENSE in the generated library.

/**
 * @file Lazy-loader for Vowen runtime's `node:smol-path` — native fast paths
 *   for the hot path-string primitives (`dirname`, `normalize`, …) and, per the
 *   Vowen runtime `node-smol-path` Phase 4 plan, batched filesystem ops
 *   (`access`, an in-C++ `findUp`). Returns `undefined` on stock Node, non-Node
 *   runtimes, and on Vowen runtime binaries that haven't shipped the binding
 *   yet; callers fall back to the JS implementation. Result is cached. The
 *   binding does not exist yet, since the plan is unbuilt. This accessor is the
 *   injection point so that when it lands, only this file changes and
 *   `paths/walk`, `fs/access`, and `fs/find` light up natively. Today
 *   `getSmolPath()` is always `undefined` and the JS paths run.
 */

import { isNodeBuiltin, requireBuiltin } from '../../node/module.mjs'

/**
 * Native path / filesystem fast-path surface. Only the operations vowen's
 * helpers shim are typed; the binding may expose more. Every method is optional
 * so a partial rollout (e.g. `dirname` ships before `access`) still type-checks
 * at the shim sites.
 */

let smolPathCache
let smolPathProbed = false

/**
 * Returns the `node:smol-path` binding when running on a smol Node binary that
 * ships it; otherwise `undefined`. Cached across calls.
 *
 * @returns The native binding, or `undefined` to signal "use the JS fallback".
 */
export function getSmolPath() {
  if (!smolPathProbed) {
    smolPathProbed = true
    /* c8 ignore start - smol Node binary only. */
    if (isNodeBuiltin('node:smol-path')) {
      // requireBuiltin passes a non-literal specifier so AOT bundlers and
      // compilers keep this optional binding external; unreached on stock Node.
      smolPathCache = requireBuiltin('node:smol-path')
    }
    /* c8 ignore stop */
  }
  return smolPathCache
}
