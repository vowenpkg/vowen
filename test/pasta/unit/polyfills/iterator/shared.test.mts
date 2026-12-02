import { expect, test, vi } from 'vitest'

import {
  assertObjectReceiver,
  closeIteratorQuietly,
  closeOnThrow,
  closeThenThrow,
  iteratorRecordOf,
  makeIteratorHelper,
  stateOf,
} from '../../../../../packages/pasta/src/polyfills/iterator/shared.mts'

test('invalid callback cleanup closes once and retains the intended TypeError', () => {
  const close = vi.fn(() => {
    throw new Error('cleanup failure')
  })
  expect(() => closeThenThrow({ return: close }, 'invalid callback')).toThrow(
    new TypeError('invalid callback'),
  )
  expect(close).toHaveBeenCalledOnce()
})

test.each([null, undefined, 0, 'iterator', true])(
  'rejects primitive iterator receiver %s',
  value => {
    expect(() => assertObjectReceiver(value)).toThrow(TypeError)
    expect(() => stateOf(value)).toThrow(TypeError)
  },
)

test('reads next once, preserves its receiver and reads each yielded value once', () => {
  let nextReads = 0
  let valueReads = 0
  const source = {
    get next() {
      nextReads += 1
      return function () {
        expect(this).toBe(source)
        return {
          done: false,
          get value() {
            valueReads += 1
            return 42
          },
        }
      }
    },
  }
  const record = iteratorRecordOf(source)
  expect(nextReads).toBe(1)
  expect(record.next()).toEqual({ done: false, value: 42 })
  expect(record.next()).toEqual({ done: false, value: 42 })
  expect(nextReads).toBe(1)
  expect(valueReads).toBe(2)
})

test('done results never read value and are freshly allocated', () => {
  const source = {
    next: () => ({
      done: true,
      get value(): never {
        throw new Error('a completed value must not be read')
      },
    }),
  }
  const record = iteratorRecordOf(source)
  const first = record.next()
  expect(first).toEqual({ done: true, value: undefined })
  first.value = 'caller mutation'
  expect(record.next()).toEqual({ done: true, value: undefined })
})

test('step reentry rejects and a throwing step permanently completes its helper', () => {
  const failure = new Error('step failure')
  const step = vi.fn(() => {
    expect(() => helper.next()).toThrow(TypeError)
    expect(() => helper.return?.()).toThrow(TypeError)
    throw failure
  })
  const close = vi.fn()
  const helper = makeIteratorHelper({
    close,
    step,
    done: false,
    running: false,
  })
  expect(() => helper.next()).toThrow(failure)
  expect(stateOf(helper)).toMatchObject({ done: true, running: false })
  expect(helper.next()).toEqual({ done: true, value: undefined })
  expect(helper.return?.()).toEqual({ done: true, value: undefined })
  expect(step).toHaveBeenCalledOnce()
  expect(close).not.toHaveBeenCalled()
})

test('a completed step is returned intact, then never stepped again', () => {
  const result = { done: true, value: 42 }
  const step = vi.fn(() => result)
  const helper = makeIteratorHelper({
    close: vi.fn(),
    step,
    done: false,
    running: false,
  })
  expect(helper.next()).toBe(result)
  expect(helper.next()).toEqual({ done: true, value: undefined })
  expect(step).toHaveBeenCalledOnce()
  expect(() => stateOf({ done: true })).toThrow(TypeError)
})

test('record close methods bind the source and successful coercion does not close', () => {
  const source = {
    next: () => ({ done: true }),
    return: vi.fn(function () {
      expect(this).toBe(source)
    }),
  }
  const record = iteratorRecordOf(source)
  expect(assertObjectReceiver(source)).toBe(source)
  record.close()
  record.closeQuietly()
  expect(source.return).toHaveBeenCalledTimes(2)
  expect(closeOnThrow(source, () => 17)).toBe(17)
  expect(source.return).toHaveBeenCalledTimes(2)
  expect(() =>
    iteratorRecordOf({ next: () => null, return: 0 }).close(),
  ).not.toThrow()
})

test('captures next once and rejects non-callable and primitive results on stepping', () => {
  const next = vi.fn(() => 7)
  const source = { next }
  const record = iteratorRecordOf(source)
  source.next = vi.fn(() => 8)
  expect(() => record.next()).toThrow(TypeError)
  expect(next).toHaveBeenCalledOnce()
  expect(source.next).not.toHaveBeenCalled()
  expect(() => iteratorRecordOf({ next: 0 }).next()).toThrow(TypeError)
})

test('coercion errors close the receiver without replacing the pending error', () => {
  const failure = new Error('coercion failure')
  const close = vi.fn(() => {
    throw new Error('close failure')
  })
  expect(() =>
    closeOnThrow({ return: close }, () => {
      throw failure
    }),
  ).toThrow(failure)
  expect(close).toHaveBeenCalledOnce()
  expect(() => closeIteratorQuietly({ return: 0 })).not.toThrow()
})

test('return closes once and both reentrant operations reject during close', () => {
  const close = vi.fn(() => {
    expect(() => helper.next()).toThrow(TypeError)
    expect(() => helper.return?.()).toThrow(TypeError)
  })
  const helper = makeIteratorHelper({
    close,
    done: false,
    running: false,
    step: () => ({ done: false, value: 1 }),
  })
  expect(helper.return?.()).toEqual({ done: true, value: undefined })
  expect(helper.return?.()).toEqual({ done: true, value: undefined })
  expect(helper.next()).toEqual({ done: true, value: undefined })
  expect(close).toHaveBeenCalledOnce()
})

test('a throwing close finishes the helper and clears its running state', () => {
  const failure = new Error('close failure')
  const close = vi.fn(() => {
    throw failure
  })
  const helper = makeIteratorHelper({
    close,
    done: false,
    running: false,
    step: () => ({ done: false, value: 1 }),
  })
  expect(() => helper.return?.()).toThrow(failure)
  expect(stateOf(helper).running).toBe(false)
  expect(helper.return?.()).toEqual({ done: true, value: undefined })
  expect(close).toHaveBeenCalledOnce()
})

test('quiet close preserves a pending error when reading return throws', () => {
  const failure = new Error('coercion failure')
  const source = {
    get return(): never {
      throw new Error('return getter failure')
    },
  }
  expect(() =>
    closeOnThrow(source, () => {
      throw failure
    }),
  ).toThrow(failure)
})
