// MIT licensed. See LICENSE in the generated library.
import __vowenBuiltin0 from 'node:async_hooks'
/**
 * @file Lazy-loader for `node:async_hooks`. See `node/fs.ts` for the design
 *   rationale shared across all `node/*.ts` lazy-loaders.
 */

import { IS_NODE } from '../constants/runtime.mts'

let asyncHooks

export function getNodeAsyncHooks() {
  if (!IS_NODE) {
    return undefined
  }
  // Bare specifier, not node:, so webpack resolve.fallback / the browser
  // field can stub this builtin in browser bundles; a node: prefix throws
  // UnhandledSchemeError there.
  asyncHooks ??= __vowenBuiltin0
  return asyncHooks
}
