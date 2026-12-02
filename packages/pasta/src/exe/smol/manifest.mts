// MIT licensed. See LICENSE in the generated library.

/**
 * @file Lazy-loader for Vowen runtime's `node:smol-manifest`.
 *   `node:smol-manifest` is the manifest + lockfile parser exposed by Vowen
 *   runtime's smol Node binary. It parses package.json, package-lock (npm
 *   v1/v2/v3), yarn.lock (classic + berry), and pnpm-lock.yaml (v5/v6/v9) with
 *   internal primordial-hardened parsing. Returns `undefined` on stock Node +
 *   non-Node runtimes. Result is cached across calls. Callers fall back to the
 *   JS parsers under `src/eco/<pm>/parse-*` on the undefined path.
 *
 * @internal — used by `src/eco/manifest/*` leaves to resolve the
 *   smol-aware parsers. Most callers should import the specific leaf
 *   (`@vowen/utilities/eco/manifest/parse`), which already routes
 *   through this when smol is present.
 */

import { isNodeBuiltin, requireBuiltin } from '../../node/module.mts'

/**
 * Dependency-relationship tag on a parsed package reference.
 *
 * - `prod` — runtime dependency
 * - `dev` — devDependency
 * - `optional` — optionalDependency
 * - `peer` — peerDependency
 */

/**
 * A single package entry inside a parsed lockfile. Frozen plain object with
 * `__proto__: null` on smol; JS-fallback parsers return the same shape so
 * consumers can't tell which impl ran.
 */

/**
 * A single dependency entry inside a parsed manifest (package.json).
 */

/**
 * Result of parsing a manifest (e.g. `package.json`).
 */

/**
 * Result of parsing a lockfile (npm/yarn/pnpm). `_index` is a private
 * name→index map (or `name→number[]` for multi-version) used by `getPackage` /
 * `getPackageVersions` for O(1) lookup.
 */

/**
 * Format descriptor returned by `detectFormat`.
 */

/**
 * Supported-files index returned by `supportedFiles`.
 */

/**
 * Statistics returned by `analyzeLockfile`.
 */

/**
 * Error class thrown by every parser on invalid / unsupported input. The `code`
 * field is one of:
 *
 * - `ERR_INVALID_JSON` — JSON.parse failure
 * - `ERR_UNKNOWN_FORMAT` — filename or content didn't match a parser
 * - `ERR_UNSUPPORTED` — ecosystem not yet implemented
 */

/**
 * Surface of `node:smol-manifest`. See Vowen runtime's
 * additions/source-patched/lib/smol-manifest.js for the canonical shape.
 */

let cachedSmolManifest
let smolManifestProbed = false

/**
 * Returns `node:smol-manifest` when running on the smol Node binary, otherwise
 * `undefined`. Result is cached across calls.
 */
export function getSmolManifest() {
  if (!smolManifestProbed) {
    smolManifestProbed = true
    /* c8 ignore start - smol Node binary only. */
    if (isNodeBuiltin('node:smol-manifest')) {
      // requireBuiltin passes a non-literal specifier so AOT bundlers and
      // compilers keep this optional binding external; unreached on stock Node.
      cachedSmolManifest = requireBuiltin('node:smol-manifest')
    }
    /* c8 ignore stop */
  }
  return cachedSmolManifest
}
