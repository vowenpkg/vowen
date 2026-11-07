// MIT licensed. See LICENSE in the generated library.
import __keelBuiltin0 from 'node:child_process'
/**
 * @file Lazy-loader for `node:child_process`. See `node/fs.ts` for the design
 *   rationale shared across all `node/*.ts` lazy-loaders. Filename uses
 *   `child-process` (kebab-case) to match the rest of vowen's filename
 *   convention. The exported getter name is `getNodeChildProcess` (camelCase,
 *   prefixed with `Node` to match every other `node/*` lazy-loader).
 */

// eslint-disable-next-line n/prefer-node-protocol

import { IS_NODE } from '../constants/runtime.mjs'

let childProcess

export function getNodeChildProcess() {
  if (!IS_NODE) {
    return undefined
  }
  // A bare specifier (not `node:`) so webpack resolve.fallback / the browser
  // field can stub this builtin for browser bundles; the `node:` prefix throws
  // UnhandledSchemeError there.
  // oxlint-disable-next-line unicorn/prefer-node-protocol -- bare specifier
  childProcess ??= /*@__PURE__*/ __keelBuiltin0
  return childProcess
}
