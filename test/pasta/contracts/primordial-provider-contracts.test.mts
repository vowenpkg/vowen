import { expect, it, vi } from 'vitest'

const provider = vi.hoisted(() => ({
  arrayIsArray: vi.fn(Array.isArray),
  numberIsFinite: vi.fn(Number.isFinite),
  numberIsInteger: vi.fn(Number.isInteger),
  numberIsNaN: vi.fn(Number.isNaN),
  numberIsSafeInteger: vi.fn(Number.isSafeInteger),
  numberParseFloat: vi.fn(Number.parseFloat),
  numberParseInt10: vi.fn((value: string) => Number.parseInt(value, 10)),
  stringCharCodeAt: vi.fn((value: string, index: number) =>
    Number.isNaN(value.charCodeAt(index)) ? -1 : value.charCodeAt(index),
  ),
  stringIsWellFormed: vi.fn((value: string) => value.isWellFormed()),
}))
vi.mock(import('../../../packages/pasta/src/exe/smol/primordial.mts'), () => ({
  getSmolPrimordial: () => provider,
}))
import * as numbers from '../../../packages/pasta/src/primordials/number.mts'
import { ArrayIsArray } from '../../../packages/pasta/src/primordials/array.mts'
import {
  StringPrototypeCharCodeAt,
  StringPrototypeIsWellFormed,
} from '../../../packages/pasta/src/primordials/string.mts'

it('selects supplied primordial methods by identity and retains their value contracts', () => {
  expect(ArrayIsArray).toBe(provider.arrayIsArray)
  expect(ArrayIsArray([])).toBe(true)
  expect(ArrayIsArray({ length: 0 })).toBe(false)
  expect(numbers.NumberIsFinite).toBe(provider.numberIsFinite)
  expect(numbers.NumberIsInteger).toBe(provider.numberIsInteger)
  expect(numbers.NumberIsNaN).toBe(provider.numberIsNaN)
  expect(numbers.NumberIsSafeInteger).toBe(provider.numberIsSafeInteger)
  expect(numbers.NumberParseFloat).toBe(provider.numberParseFloat)
  expect(numbers.NumberIsFinite(Infinity)).toBe(false)
  expect(numbers.NumberIsInteger(2.5)).toBe(false)
  expect(numbers.NumberIsNaN(Number.NaN)).toBe(true)
  expect(numbers.NumberIsSafeInteger(42)).toBe(true)
  expect(numbers.NumberParseFloat('1.5tail')).toBe(1.5)
})

it('routes only decimal radix requests through the supplied integer parser', () => {
  expect(numbers.NumberParseInt('12tail')).toBe(12)
  expect(numbers.NumberParseInt('34tail', 10)).toBe(34)
  expect(numbers.NumberParseInt('ff', 16)).toBe(255)
  expect(numbers.NumberParseInt('11', 2)).toBe(3)
  expect(numbers.NumberParseInt('010', 0)).toBe(10)
  expect(provider.numberParseInt10.mock.calls).toEqual([['12tail'], ['34tail']])
})

it('translates only the provider out-of-bounds sentinel and forwards exact string arguments', () => {
  expect(StringPrototypeCharCodeAt('ABC', 1)).toBe(66)
  expect(StringPrototypeCharCodeAt('ABC', -1)).toBeNaN()
  expect(StringPrototypeCharCodeAt('ABC', 3)).toBeNaN()
  expect(StringPrototypeCharCodeAt('\u0000', 0)).toBe(0)
  expect(provider.stringCharCodeAt.mock.calls).toEqual([
    ['ABC', 1],
    ['ABC', -1],
    ['ABC', 3],
    ['\u0000', 0],
  ])
  expect(StringPrototypeIsWellFormed).toBe(provider.stringIsWellFormed)
  expect(StringPrototypeIsWellFormed('valid')).toBe(true)
  expect(StringPrototypeIsWellFormed('\uD800')).toBe(false)
})
