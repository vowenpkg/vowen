// MIT licensed. See LICENSE in the generated library.

/**
 * Shallow-copy an object, then mutate the new copy's prototype to `null`.
 *
 * Object spread copies only own enumerable properties. Setting the prototype
 * mutates only the newly created copy, keeping it out of Object.prototype
 * while retaining the fast property layout of the ordinary object literal.
 * The input object is not mutated.
 */
import { ObjectSetPrototypeOf } from '../primordials/object.mts'

export function fastNullObject(options) {
  // Rationale: null creates the required null prototype.
  return ObjectSetPrototypeOf({ ...options }, null)
}
