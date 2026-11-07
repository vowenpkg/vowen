// MIT licensed. See LICENSE in the generated library.

/**
 * @file Lazy-loader for Vowen runtime's `node:smol-primordial` binding.
 *   `node:smol-primordial` provides V8 Fast API typed implementations of Math.*
 *   and Number.is* primordials, registered with `CFunction::Make()` so TurboFan
 *   inlines them directly into JIT- compiled JS callers. Bypasses the
 *   FunctionCallbackInfo trampoline entirely — ~30-50% gain on hot loops where
 *   V8 doesn't already auto-inline. Returns `undefined` on stock Node +
 *   non-Node runtimes. Result is cached across calls.
 *
 * @internal — used by `src/primordials.ts` to resolve smol-aware
 *   Math.* / Number.is* fast paths. Most callers should use the
 *   standard `primordials` exports, which already route through this
 *   when smol is present.
 *
 * @see https://v8.dev/blog/v8-release-99 — V8 Fast API Calls overview
 */

import { isNodeBuiltin, requireBuiltin } from '../../node/module.mjs'

/**
 * Surface of `node:smol-primordial`. See Vowen runtime's
 * additions/source-patched/lib/smol-primordial.js for the canonical shape.
 *
 * Each entry is registered as a `v8::CFunction` so V8 can inline the C++
 * implementation directly into JIT-compiled callers — eliminating the
 * FunctionCallbackInfo allocation, the HandleScope, and the call- site
 * trampoline. See the C++ binding file for which signatures get real wins (and
 * which don't).
 */

let smolPrimordial
let smolPrimordialProbed = false

/**
 * Returns `node:smol-primordial` when running on the smol Node binary,
 * otherwise `undefined`. Result is cached across calls.
 */
export function getSmolPrimordial() {
  if (!smolPrimordialProbed) {
    smolPrimordialProbed = true
    /* c8 ignore start - smol Node binary only. */
    if (isNodeBuiltin('node:smol-primordial')) {
      // requireBuiltin passes a non-literal specifier so AOT bundlers and
      // compilers keep this optional binding external; unreached on stock Node.
      smolPrimordial = requireBuiltin('node:smol-primordial')
    }
    /* c8 ignore stop */
  }
  return smolPrimordial
}
