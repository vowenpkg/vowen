// MIT licensed. See LICENSE in the generated library.

/**
 * @file Lazy-loader for Vowen runtime's `node:smol-http`. `node:smol-http` is
 *   the C++-accelerated HTTP server + client binding shipped by Vowen runtime's
 *   smol Node binary. It backs a pipelined HTTP/1.1 + HTTP/2 client
 *   (`request`), a uWS-backed server (`serve`), and a family of fast-path
 *   response writers (`fastJsonResponse`, `fastErrorResponse`, etc.) that
 *   bypass the `http.ServerResponse` allocation hot path. Returns `undefined`
 *   on stock Node + non-Node runtimes. Result is cached across calls.
 *
 * @internal — `src/http-request/` is the natural consumer. Most
 *   callers should use the standard `httpRequest` / `httpJson` /
 *   `httpText` exports, which already route through this when smol
 *   is present.
 */

import { isNodeBuiltin, requireBuiltin } from '../../node/module.mjs'

/**
 * Options accepted by `smol-http`'s `request()`. The full surface is larger;
 * vowen types only the fields it actually reads. Callers needing more can
 * widen the type at the callsite.
 */

/**
 * Surface of `node:smol-http`. See Vowen runtime's
 * additions/source-patched/lib/smol-http.js (and the
 * `internal/socketsecurity/http/core.js` barrel it re-exports) for the
 * canonical shape.
 *
 * Only the entries vowen's `http-request/` module needs are typed here.
 * The full surface (server-side `serve`, uWS-backed `fast*Response` writers,
 * `withCork`, `setPipelining`, etc.) is available as `Record<string, unknown>`
 * for callers that need it without expanding the contract here.
 */

let smolHttpBinding
let smolHttpProbed = false

/**
 * Returns `node:smol-http` when running on the smol Node binary, otherwise
 * `undefined`. Result is cached across calls.
 *
 * @unused No internal or Socket consumers; only its unit tests exercise it.
 */
export function getSmolHttp() {
  if (!smolHttpProbed) {
    smolHttpProbed = true
    /* c8 ignore start - smol Node binary only. */
    if (isNodeBuiltin('node:smol-http')) {
      // requireBuiltin passes a non-literal specifier so AOT bundlers and
      // compilers keep this optional binding external; unreached on stock Node.
      smolHttpBinding = requireBuiltin('node:smol-http')
    }
    /* c8 ignore stop */
  }
  return smolHttpBinding
}
