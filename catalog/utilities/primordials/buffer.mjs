// MIT licensed. See LICENSE in the generated library.

/**
 * @file Safe references to Node's `Buffer` global. `Buffer` is a Node-only
 *   global; in browsers and in Deno without a compatibility shim the captured
 *   references are `undefined`. Cross- env consumers must null-check before
 *   calling.
 */

import { uncurryThis } from './uncurry.mjs'

// BufferCtor is a Node-only global; `undefined` in the browser. Callers
// that import it in browser code get a type-safe `undefined` rather than
// a runtime ReferenceError.
export const BufferCtor = globalThis.Buffer

// ─── Buffer (static) ───────────────────────────────────────────────────
// Buffer is a Node-only global; these helpers are `undefined` in browsers.
// Typed as the corresponding member type | undefined so TS forces a
// null-check in cross-env code.
export const BufferAlloc = BufferCtor?.alloc
export const BufferAllocUnsafe = BufferCtor?.allocUnsafe
export const BufferAllocUnsafeSlow = BufferCtor?.allocUnsafeSlow
export const BufferByteLength = BufferCtor?.byteLength
export const BufferConcat = BufferCtor?.concat
export const BufferFrom = BufferCtor?.from
export const BufferIsBuffer = BufferCtor?.isBuffer
export const BufferIsEncoding = BufferCtor?.isEncoding

// ─── Buffer (prototype) ────────────────────────────────────────────────
// BufferCtor undefined arm fires only on runtimes without Buffer.
/* c8 ignore start */
export const BufferPrototypeSlice = BufferCtor
  ? uncurryThis(BufferCtor.prototype.slice)
  : undefined
export const BufferPrototypeToString = BufferCtor
  ? uncurryThis(BufferCtor.prototype.toString)
  : undefined
/* c8 ignore stop */
