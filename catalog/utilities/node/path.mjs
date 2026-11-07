// MIT licensed. See LICENSE in the generated library.
import __keelBuiltin0 from 'node:path'
/**
 * @file Early-snapshot accessor for `node:path`. See `node/fs.ts` for the
 *   shared rationale: the `require` runs at module load behind the runtime
 *   `IS_NODE` guard (false in browsers → never executes there), giving a
 *   load-time snapshot in Node while staying browser-safe.
 */

import { IS_NODE } from '../constants/runtime.mjs'

// Bare specifier, not node:, so webpack resolve.fallback / the browser field
// can stub this builtin in browser bundles; a node: prefix throws
// UnhandledSchemeError there.
// oxlint-disable-next-line unicorn/prefer-node-protocol -- browser stub
const nodePath = IS_NODE ? /*@__PURE__*/ __keelBuiltin0 : undefined

// `getNodePath()` returns the module object with LATE method lookup (spy-able).
// For a hot path wanting tamper-proof methods, use the frozen `path<Method>`
// snapshots below — see node/fs.ts for the full two-surface rationale.
export function getNodePath() {
  return nodePath
}

// ── Frozen hot-method snapshots ──────────────────────────────────────
// Socket's hottest path methods, captured by reference at load off the
// IS_NODE-gated module, which is undefined in a browser. path methods are
// standalone (no `this`), so a member read freezes the reference; a later
// `nodePath.join = tampered` can't redirect these. Frozen refs aren't spy-able —
// use `getNodePath()` for the test injection path. Direct-const exports (the
// primordials/intl shape) keep it sort-clean + tree-shakable.
export const PathBasename = nodePath?.basename
export const PathDirname = nodePath?.dirname
export const PathExtname = nodePath?.extname
export const PathIsAbsolute = nodePath?.isAbsolute
export const PathJoin = nodePath?.join
export const PathRelative = nodePath?.relative
export const PathResolve = nodePath?.resolve
