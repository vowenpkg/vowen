/**
 * @file Unit tests for primordial constructors + globals + JSON. Split out of
 *   the historical monolithic test/unit/primordials.test.mts to keep each test
 *   file under the vowen's 500-line soft cap.
 */

import { describe, expect, it } from 'vitest'

import { ArrayCtor } from '../../../../packages/pasta/src/primordials/array.mts'

import { DateCtor } from '../../../../packages/pasta/src/primordials/date.mts'

import { ErrorCtor } from '../../../../packages/pasta/src/primordials/error.mts'

import {
  atob as GlobalAtob,
  BigIntCtor,
  BooleanCtor,
  btoa as GlobalBtoa,
  decodeURIComponent as GlobalDecodeURIComponent,
  encodeURIComponent as GlobalEncodeURIComponent,
  globalThis as GlobalThis,
  InfinityValue,
  NaNValue,
  ProxyCtor,
  SharedArrayBufferCtor,
} from '../../../../packages/pasta/src/primordials/globals.mts'

import {
  JSONParse,
  JSONStringify,
} from '../../../../packages/pasta/src/primordials/json.mts'

import {
  MapCtor,
  SetCtor,
  WeakMapCtor,
  WeakRefCtor,
  WeakSetCtor,
} from '../../../../packages/pasta/src/primordials/map-set.mts'

import { NumberCtor } from '../../../../packages/pasta/src/primordials/number.mts'

import { ObjectCtor } from '../../../../packages/pasta/src/primordials/object.mts'

import { PromiseCtor } from '../../../../packages/pasta/src/primordials/promise.mts'

import { RegExpCtor } from '../../../../packages/pasta/src/primordials/regexp.mts'

import { StringCtor } from '../../../../packages/pasta/src/primordials/string.mts'

import { SymbolCtor } from '../../../../packages/pasta/src/primordials/symbol.mts'

import {
  URLCtor,
  URLSearchParamsCtor,
} from '../../../../packages/pasta/src/primordials/url.mts'

describe('constructors', () => {
  it('points at the JavaScript global constructors', () => {
    expect(ArrayCtor).toBe(Array)
    expect(BigIntCtor).toBe(BigInt)
    expect(BooleanCtor).toBe(Boolean)
    expect(DateCtor).toBe(Date)
    expect(ErrorCtor).toBe(Error)
    expect(MapCtor).toBe(Map)
    expect(NumberCtor).toBe(Number)
    expect(ObjectCtor).toBe(Object)
    expect(PromiseCtor).toBe(Promise)
    expect(ProxyCtor).toBe(Proxy)
    expect(RegExpCtor).toBe(RegExp)
    expect(SetCtor).toBe(Set)
    expect(SharedArrayBufferCtor).toBe(SharedArrayBuffer)
    expect(StringCtor).toBe(String)
    expect(SymbolCtor).toBe(Symbol)
    expect(URLCtor).toBe(URL)
    expect(URLSearchParamsCtor).toBe(URLSearchParams)
    expect(WeakMapCtor).toBe(WeakMap)
    expect(WeakRefCtor).toBe(WeakRef)
    expect(WeakSetCtor).toBe(WeakSet)
  })

  it('constructs usable instances', () => {
    expect(new ArrayCtor(3)).toHaveLength(3)
    expect(new MapCtor([['a', 1]]).get('a')).toBe(1)
    expect(new SetCtor([1, 2, 2]).size).toBe(2)
    expect(new DateCtor(0).getTime()).toBe(0)
    expect(new URLCtor('https://example.com').hostname).toBe('example.com')
    expect(new ErrorCtor('boom').message).toBe('boom')
  })

  it('BigIntCtor coerces and constructs BigInts', () => {
    // BigInt is callable as a function (no `new`); calling it with `new`
    // throws by spec. The primordial is the function reference, so
    // both styles below work the same as the global.
    expect(BigIntCtor(42)).toBe(42n)
    expect(BigIntCtor('100')).toBe(100n)
    expect(typeof BigIntCtor(0)).toBe('bigint')
    expect(
      () => new (BigIntCtor as unknown as new (n: number) => bigint)(1),
    ).toThrow(TypeError)
  })

  it('ProxyCtor wraps a target with handlers', () => {
    const target = { a: 1 }
    const proxy = new ProxyCtor(target, {
      get: (_, prop) => (prop === 'a' ? 42 : undefined),
    })
    expect(proxy.a).toBe(42)
  })

  it('SharedArrayBufferCtor allocates a fixed-size buffer', () => {
    const Ctor = SharedArrayBufferCtor!
    const sab = new Ctor(8)
    expect(sab.byteLength).toBe(8)
    expect(sab).toBeInstanceOf(SharedArrayBuffer)
  })
})

describe('global functions', () => {
  it('GlobalDecodeURIComponent / GlobalEncodeURIComponent round-trip', () => {
    const raw = 'hello world!'
    expect(GlobalDecodeURIComponent(GlobalEncodeURIComponent(raw))).toBe(raw)
  })

  it('GlobalAtob / GlobalBtoa round-trip', () => {
    const raw = 'hello world!'
    expect(GlobalAtob(GlobalBtoa(raw))).toBe(raw)
  })
})

describe('global values', () => {
  it('InfinityValue / NaNValue mirror the language globals', () => {
    expect(InfinityValue).toBe(Infinity)
    expect(InfinityValue).toBe(Number.POSITIVE_INFINITY)
    expect(Number.isNaN(NaNValue)).toBe(true)
    // NaN-equal-to-itself isn't a thing — but NaNValue must be a
    // float NaN, distinct from `null` / `undefined`.
    expect(typeof NaNValue).toBe('number')
  })

  it('GlobalThis is the same object as the live globalThis', () => {
    expect(GlobalThis).toBe(globalThis)
    expect(typeof GlobalThis.Object).toBe('function')
  })
})

describe('JSON', () => {
  it('JSONParse and JSONStringify preserve the built-in behavior', () => {
    const obj = { a: 1, b: [2, 3], c: { d: 'x' } }
    expect(JSONParse(JSONStringify(obj))).toEqual(obj)
    expect(JSONParse).toBe(JSON.parse)
    expect(JSONStringify).toBe(JSON.stringify)
  })
})
