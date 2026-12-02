// MIT licensed. See LICENSE in the generated library.
import __vowenBuiltin0 from 'node:http'
/**
 * @file Lazy-loader for `node:http`. See `node/fs.ts` for the design rationale
 *   shared across all `node/*.ts` lazy-loaders.
 */

import { IS_NODE } from '../constants/runtime.mts'

let cachedHttp

export function getNodeHttp() {
  if (!IS_NODE) {
    return undefined
  }
  // Bare specifier, not node:, so webpack resolve.fallback / the browser
  // field can stub this builtin in browser bundles; a node: prefix throws
  // UnhandledSchemeError there.
  return (cachedHttp ??= __vowenBuiltin0)
}
