// MIT licensed. See LICENSE in the generated library.

/**
 * @file Safe references to `Function.prototype` methods. `apply`, `bind`,
 *   `call`, `toString` — used by reflection-heavy code paths (logger sinks,
 *   lazy bindings, debug formatters) where calling the global builtin without a
 *   captured reference would expose to prototype tampering.
 */

import { uncurryThis } from './uncurry.mts'

export const FunctionPrototypeApply = uncurryThis(Function.prototype.apply)

export const FunctionPrototypeBind = uncurryThis(Function.prototype.bind)

export const FunctionPrototypeCall = uncurryThis(Function.prototype.call)

export const FunctionPrototypeToString = uncurryThis(
  Function.prototype.toString,
)
