import { afterEach, expect, it, vi } from 'vitest'
import { getCallerInfo } from '../../../packages/pasta/src/debug/caller-info.mts'
afterEach(() => vi.restoreAllMocks())

it('reads a real named caller from the native stack', () => {
  function namedCaller() {
    return getCallerInfo(2)
  }
  expect(namedCaller()).toBe('namedCaller')
})

it.each([
  ['async runFix', 'runFix'],
  ['bound runFix', 'runFix'],
  ['get setting', 'setting'],
  ['set setting', 'setting'],
  ['new Worker', 'Worker'],
  ['Object.customMethod', 'customMethod'],
  ['Object.keys', 'Object.keys'],
  ['plainFunction', 'plainFunction'],
])('normalizes the platform stack name %s', (frame, expected) => {
  vi.spyOn(Error, 'captureStackTrace').mockImplementation(object => {
    object.stack = `Error\n    at ${frame} (/fixture.mts:1:1)\n    at parent (/fixture.mts:2:1)\n`
  })
  expect(getCallerInfo(2)).toBe(expected)
  expect(getCallerInfo()).toBe('parent')
})

it.each([undefined, null, {}, 'Error', 'Error\n    malformed frame\n'])(
  'returns an empty name for an unavailable or malformed stack %#',
  stack => {
    vi.spyOn(Error, 'captureStackTrace').mockImplementation(object => {
      object.stack = stack
    })
    expect(getCallerInfo(2)).toBe('')
  },
)

it('returns an empty name when the requested offset is outside the available frames', () => {
  vi.spyOn(Error, 'captureStackTrace').mockImplementation(object => {
    object.stack = 'Error\n    at caller (/fixture.mts:1:1)\n'
  })
  expect(getCallerInfo(99)).toBe('')
})

it('works on embedders without the native stack capture capability', () => {
  const descriptor = Object.getOwnPropertyDescriptor(
    Error,
    'captureStackTrace',
  )!
  let result: string
  try {
    Object.defineProperty(Error, 'captureStackTrace', {
      ...descriptor,
      value: undefined,
    })
    result = getCallerInfo()
  } finally {
    Object.defineProperty(Error, 'captureStackTrace', descriptor)
  }
  expect(result).toBe('')
})
