// MIT licensed. See LICENSE in the generated library.
import __vowenBuiltin0 from 'node:https'
/**
 * @file Lazy-loader for `node:https`. See `node/fs.ts` for the design rationale
 *   shared across all `node/*.ts` lazy-loaders.
 */

import { IS_NODE } from '../constants/runtime.mts'

let cachedHttps

export function getNodeHttps() {
  if (!IS_NODE) {
    return undefined
  }
  // Bare specifier, not node:, so webpack resolve.fallback / the browser
  // field can stub this builtin in browser bundles; a node: prefix throws
  // UnhandledSchemeError there.
  cachedHttps ??= __vowenBuiltin0
  return cachedHttps
}
