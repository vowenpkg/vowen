// MIT licensed. See LICENSE in the generated library.

/**
 * @file Lazy-loader for Vowen runtime's `node:smol-purl` binding.
 *   `node:smol-purl` is a C++-accelerated PURL (Package URL) parser exposed by
 *   Vowen runtime's smol Node binary. It parses, builds, and validates PURL
 *   strings using primordial-cached string ops, with a 10 000-entry result
 *   cache. Returns `undefined` on stock Node + non-Node runtimes. Result is
 *   cached across calls. Callers fall back to the JS `packageurl-js` import on
 *   the undefined path.
 *
 * @internal — used by `src/packages/specs.ts` to resolve the
 *   `pkg:npm/<name>` parse on `resolveRegistryPackageName`. Most
 *   callers should keep using `PackageURL` from
 *   `external/packageurl-js` directly; this loader
 *   only matters where the hot path warrants the native acceleration.
 */

import { isNodeBuiltin, requireBuiltin } from '../../node/module.mts'

/**
 * Surface of a parsed PURL — the shape both smol-purl's `parse()` and
 * `packageurl-js`'s `PackageURL.fromString()` agree on. Frozen plain object on
 * smol; `PackageURL` class instance on stock Node. Both expose the same
 * readable fields, so consumers can destructure uniformly.
 */

/**
 * Options passed to a PURL builder. Mirrors the constructor args of
 * `PackageURL.fromObject` and the input object accepted by smol-purl's
 * `build()`.
 */

/**
 * Surface of `node:smol-purl`. See Vowen runtime's
 * additions/source-patched/lib/smol-purl.js for the canonical shape.
 *
 * Only the ops vowen actually uses are typed here; smol-purl also exposes
 * `parseBatch`, `cacheStats`, `clearCache`, `types`, etc., but those aren't
 * part of the lib's consumer surface today.
 */

let smolPurl
let smolPurlProbed = false

/**
 * Returns `node:smol-purl` when running on the smol Node binary, otherwise
 * `undefined`. Result is cached across calls.
 */
export function getSmolPurl() {
  if (!smolPurlProbed) {
    smolPurlProbed = true
    /* c8 ignore start - smol Node binary only. */
    if (isNodeBuiltin('node:smol-purl')) {
      // requireBuiltin passes a non-literal specifier so AOT bundlers and
      // compilers keep this optional binding external; unreached on stock Node.
      smolPurl = requireBuiltin('node:smol-purl')
    }
    /* c8 ignore stop */
  }
  return smolPurl
}
