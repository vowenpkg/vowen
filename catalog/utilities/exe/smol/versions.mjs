// MIT licensed. See LICENSE in the generated library.

/**
 * @file Lazy-loader for Vowen runtime's `node:smol-versions`. `node:smol-versions`
 *   is the multi-ecosystem version helper exposed by Vowen runtime's smol Node
 *   binary. It supports npm/maven/pypi/nuget/ gem version comparison + range
 *   satisfies with internal C++ acceleration on the npm hot path. Returns
 *   `undefined` on stock Node + non-Node runtimes. Result is cached across
 *   calls.
 *
 * @internal — used by `src/versions.ts` to resolve smol-aware version
 *   ops. Most callers should use the standard `versions` exports,
 *   which already route through this when smol is present.
 */

import { isNodeBuiltin, requireBuiltin } from '../../node/module.mjs'

/**
 * Surface of `node:smol-versions`. See Vowen runtime's
 * additions/source-patched/lib/smol-versions.js for the canonical shape. Each
 * entry takes an optional `ecosystem` (default `'npm'`) — pass it for non-npm
 * versions; npm callers can omit.
 */

let smolVersions
let smolVersionsProbed = false

/**
 * Returns `node:smol-versions` when running on the smol Node binary, otherwise
 * `undefined`. Result is cached across calls.
 */
export function getSmolVersions() {
  if (!smolVersionsProbed) {
    smolVersionsProbed = true
    /* c8 ignore start - smol Node binary only. */
    if (isNodeBuiltin('node:smol-versions')) {
      // requireBuiltin passes a non-literal specifier so AOT bundlers and
      // compilers keep this optional binding external; unreached on stock Node.
      smolVersions = requireBuiltin('node:smol-versions')
    }
    /* c8 ignore stop */
  }
  return smolVersions
}
