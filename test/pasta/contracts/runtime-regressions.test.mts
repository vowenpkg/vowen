import { expect, it, vi } from 'vitest'
import {
  arrayToSplicedFallback,
  arrayWithFallback,
} from '../../../packages/pasta/src/primordials/array.mts'
import { pRetry } from '../../../packages/pasta/src/promises/retry.mts'

it.each([
  { arguments_: [undefined, 9], expected: [9, 2, 3] },
  { arguments_: [], expected: [undefined, 2, 3] },
  { arguments_: ['1', 9], expected: [1, 9, 3] },
])(
  'replaces the coerced array-with index without mutating the caller $arguments_',
  ({ arguments_, expected }) => {
    const input = [1, 2, 3]
    expect(
      Reflect.apply(arrayWithFallback, undefined, [input, ...arguments_]),
    ).toEqual(expected)
    expect(input).toEqual([1, 2, 3])
  },
)

it('rejects a thrown undefined after all retries rather than resolving it as a missing error', async () => {
  const callback = vi.fn(() => {
    throw undefined
  })
  await expect(
    pRetry(callback, { retries: 1, baseDelayMs: 0, jitter: false }),
  ).rejects.toBeUndefined()
  expect(callback).toHaveBeenCalledTimes(2)
})

it.each([
  { arguments_: [], expected: [1, 2, 3] },
  { arguments_: [undefined], expected: [] },
  { arguments_: [Number.NaN], expected: [] },
  { arguments_: [1], expected: [1] },
  { arguments_: [1, undefined], expected: [1, 2, 3] },
  { arguments_: [undefined, undefined, 9], expected: [9, 1, 2, 3] },
  { arguments_: ['1', '1', 9], expected: [1, 9, 3] },
])(
  'copies and splices with native argument-count semantics $arguments_',
  ({ arguments_, expected }) => {
    const input = [1, 2, 3]
    const actual = Reflect.apply(arrayToSplicedFallback, undefined, [
      input,
      ...arguments_,
    ])
    expect(actual).toEqual(expected)
    expect(actual).not.toBe(input)
    expect(input).toEqual([1, 2, 3])
  },
)

it.each([{ arguments_: [1n] }, { arguments_: [0, 1n] }])(
  'rejects BigInt argument coercion $arguments_',
  ({ arguments_ }) => {
    expect(() =>
      Reflect.apply(arrayToSplicedFallback, undefined, [
        [1, 2, 3],
        ...arguments_,
      ]),
    ).toThrow(TypeError)
  },
)
