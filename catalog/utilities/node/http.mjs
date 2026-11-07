// MIT licensed. See LICENSE in the generated library.
import __keelBuiltin0 from 'node:http'
/**
 * @file Lazy-loader for `node:http`. See `node/fs.ts` for the design rationale
 *   shared across all `node/*.ts` lazy-loaders.
 */

import { IS_NODE } from '../constants/runtime.mjs'

let cachedHttp

export function getNodeHttp() {
  if (!IS_NODE) {
    return undefined
  }
  // Bare specifier, not node:, so webpack resolve.fallback / the browser
  // field can stub this builtin in browser bundles; a node: prefix throws
  // UnhandledSchemeError there.
  // oxlint-disable-next-line unicorn/prefer-node-protocol -- browser stub
  return (cachedHttp ??= /*@__PURE__*/ __keelBuiltin0)
}
