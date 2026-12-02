// MIT licensed. See LICENSE in the generated library.

/**
 * @file Shims for the `Promise` statics newer than Node >= 18.
 *   `Promise.withResolvers` landed in Node 22, `Promise.try` in Node 23.
 *   Neither algorithm is the risky part; the details a hand-rolled version
 *   skips are. `try` has to catch a SYNCHRONOUS throw from the callback and
 *   reject with it rather than letting it escape, and it has to forward extra
 *   arguments, which the obvious `new Promise(r => r(fn()))` spelling drops.
 *   Both statics are `this`-generic: called on a `Promise` subclass they build
 *   an instance of that subclass, and called on something that is not a
 *   constructor they throw. Each one therefore has two exports: a `*SpecShim`
 *   that reads its constructor from `this`, which is what a global install
 *   uses, and the plain shim, which is the ergonomic free function this package
 *   calls internally and which always builds a real `Promise`.
 */

import { TypeErrorCtor } from '../primordials/error.mts'
import { PromiseCtor } from '../primordials/promise.mts'
import { ReflectApply } from '../primordials/reflect.mts'

/**
 * The spec's NewPromiseCapability over an arbitrary constructor.
 *
 * A non-constructor throws a TypeError, which is what makes both statics
 * `this`-generic rather than hardwired to `Promise`. The executor runs
 * synchronously during construction, so both functions are assigned before this
 * returns; a constructor that fails to call it leaves them undefined, and the
 * spec throws for that too.
 */
export function newPromiseCapability(ctor) {
  if (typeof ctor !== 'function') {
    throw new TypeErrorCtor('The receiver must be a constructor')
  }
  let resolve
  let reject
  const promise = new ctor((res, rej) => {
    resolve = res
    reject = rej
  })
  if (typeof resolve !== 'function' || typeof reject !== 'function') {
    throw new TypeErrorCtor('The constructor did not supply both resolvers')
  }
  return { promise, reject, resolve }
}

/**
 * The native `Promise.try`, or undefined below Node 23.
 */
export const promiseTryNative =
  typeof PromiseCtor.try === 'function'
    ? (fn, ...args) => PromiseCtor.try(fn, ...args)
    : undefined

/**
 * `Promise.try` shim, always building a real `Promise`.
 */
export function promiseTryShim(fn, ...args) {
  return ReflectApply(promiseTrySpecShim, PromiseCtor, [fn, ...args])
}

/**
 * `Promise.try` in its spec shape: the constructor comes from `this`.
 *
 * The call sits INSIDE the try so a synchronous throw becomes a rejection,
 * which is the whole reason the method exists.
 */
export function promiseTrySpecShim(fn, ...args) {
  const capability = newPromiseCapability(this)
  try {
    capability.resolve(ReflectApply(fn, undefined, args))
  } catch (e) {
    capability.reject(e)
  }
  return capability.promise
}

export const promiseTry = promiseTryNative ?? promiseTryShim

/**
 * The native `Promise.withResolvers`, or undefined below Node 22.
 */
export const promiseWithResolversNative =
  typeof PromiseCtor.withResolvers === 'function'
    ? () => PromiseCtor.withResolvers()
    : undefined

/**
 * `Promise.withResolvers` shim, always building a real `Promise`.
 */
export function promiseWithResolversShim() {
  return newPromiseCapability(PromiseCtor)
}

/**
 * `Promise.withResolvers` in its spec shape: the constructor comes from `this`.
 */
export function promiseWithResolversSpecShim() {
  return newPromiseCapability(this)
}

export const promiseWithResolvers =
  promiseWithResolversNative ?? promiseWithResolversShim
