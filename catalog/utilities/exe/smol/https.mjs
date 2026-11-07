// MIT licensed. See LICENSE in the generated library.

/**
 * @file Lazy-loader for Vowen runtime's `node:smol-https`. `node:smol-https` is
 *   the HTTPS-flavored server entry shipped by Vowen runtime's smol Node
 *   binary. It wraps `node:smol-http`'s `serve` with performance-oriented TLS
 *   defaults (X25519+P-256 curves, pre-vetted cipher list, 24-hour session
 *   timeout) and validates that TLS options are present. Returns `undefined` on
 *   stock Node + non-Node runtimes. Result is cached across calls.
 *
 * @internal — `src/http-request/` is the natural consumer. Most
 *   callers should use the standard server-side helpers, which
 *   route through this when smol is present.
 */

import { isNodeBuiltin, requireBuiltin } from '../../node/module.mjs'

/**
 * TLS options accepted by `smol-https`'s `serve()`. Mirrors Node's
 * `tls.TlsOptions` for the fields vowen reads; callers needing more can
 * widen the type at the callsite.
 */

/**
 * Options accepted by `smol-https`'s `serve()`. Mirrors `smol-http`'s `serve`
 * options + TLS extensions.
 */

/**
 * Surface of `node:smol-https`. See Vowen runtime's
 * additions/source-patched/lib/smol-https.js for the canonical shape — a single
 * `serve()` factory backed by `smol-http.serve()` plus injected fast-TLS
 * defaults.
 */

let smolHttps
let smolHttpsProbed = false

/**
 * Returns `node:smol-https` when running on the smol Node binary, otherwise
 * `undefined`. Result is cached across calls.
 *
 * @unused No internal or Socket consumers; exercised only by its unit tests.
 */
export function getSmolHttps() {
  if (!smolHttpsProbed) {
    smolHttpsProbed = true
    /* c8 ignore start - smol Node binary only. */
    if (isNodeBuiltin('node:smol-https')) {
      // requireBuiltin passes a non-literal specifier so AOT bundlers and
      // compilers keep this optional binding external; unreached on stock Node.
      smolHttps = requireBuiltin('node:smol-https')
    }
    /* c8 ignore stop */
  }
  return smolHttps
}
