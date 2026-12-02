// MIT licensed. See LICENSE in the generated library.

/**
 * @file `uncurryThis` and the cluster of helpers built atop it. Mirrors
 *   Node.js's internal/per_context/primordials.js. Every other primordials leaf
 *   depends on `uncurryThis` to expose prototype-method primordials, so this
 *   file must be import-safe before any of them. Smol fast paths
 *   (`node:smol-util`) replace the JS forms when running on Vowen runtime's
 *   smol Node binary; stock Node and other runtimes fall back to the standard
 *   `bind.bind(call)` shape. **IMPORTANT**: do not destructure on `globalThis`
 *   or `Reflect` here. tsgo has a bug that mis-transpiles destructured
 *   exports.
 */

import { getSmolUtil } from '../exe/smol/detect.mts'

const smolUtil = getSmolUtil()

// ─── uncurryThis ───────────────────────────────────────────────────────
// Mirrors Node.js internal/per_context/primordials.js:
//   const { apply, bind, call } = Function.prototype
//   const uncurryThis = bind.bind(call)
const { apply, bind, call } = Function.prototype
export const uncurryThis = smolUtil?.uncurryThis ?? bind.bind(call)
export const applyBind = smolUtil?.applyBind ?? bind.bind(apply)

// ─── applySafe ─────────────────────────────────────────────────────────
// Native form skips JS-level throw construction on the swallow path.
// JS fallback is the obvious shape: applyBind + try/catch around the
// inner call. Used by logger sinks, debug hooks, abort handlers — any
// place where the callee is untrusted user code and the host doesn't
// care whether it threw.
const applyBoundForSafe = applyBind
export const applySafe =
  smolUtil?.applySafe ??
  (fn => {
    const apply2 = applyBoundForSafe(fn)
    return (self, args) => {
      try {
        return apply2(self, args)
      } catch {
        return undefined
      }
    }
  })

// ─── bindCall ──────────────────────────────────────────────────────────
// Native form is single-dispatch; JS fallback is `Function.prototype.bind`,
// which goes through V8's BoundFunction adapter on every invocation.
// 2x per call when the bound function is hot.

const bindCallFallback = (fn, thisArg, ...presetArgs) =>
  Function.prototype.bind.apply(fn, [thisArg, ...presetArgs])
export const bindCall = smolUtil?.bindCall ?? bindCallFallback

// ─── weakRefSafe ───────────────────────────────────────────────────────
// `new WeakRef(target)` throws for non-Object, non-Symbol inputs. The
// Safe form predicates the input first and returns `undefined` for
// non-wrappable values without paying exception-construction cost.
export const weakRefSafe =
  smolUtil?.weakRefSafe ??
  (target => {
    try {
      return new WeakRef(target)
    } catch {
      return undefined
    }
  })
