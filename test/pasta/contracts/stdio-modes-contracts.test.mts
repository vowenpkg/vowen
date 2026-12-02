import { expect, it } from 'vitest'
import { isStdioType } from '../../../packages/pasta/src/process/spawn/stdio.mts'

it.each(['pipe', 'ignore', 'inherit', 'overlapped'])(
  'recognizes mode %s in both overloads',
  mode => {
    expect(isStdioType(mode)).toBe(true)
    expect(isStdioType(mode, mode)).toBe(true)
    expect(isStdioType([mode, mode, mode], mode)).toBe(true)
  },
)

it.each([
  { value: null, expected: true },
  { value: undefined, expected: true },
  { value: 'inherit', expected: false },
  { value: [], expected: false },
  { value: ['pipe', 'pipe'], expected: false },
  { value: ['ignore', 'pipe', 'pipe'], expected: false },
  { value: ['pipe', 'ignore', 'pipe'], expected: false },
  { value: ['pipe', 'pipe', 'ignore'], expected: false },
  { value: ['pipe', 'pipe', 'pipe', 'ipc'], expected: true },
  { value: 0, expected: false },
])('checks default pipe and mixed tuple $value', ({ value, expected }) => {
  expect(isStdioType(value, 'pipe')).toBe(expected)
  expect(isStdioType(value)).toBe(value === 'inherit')
})

it('distinguishes omitted second argument from explicit undefined', () => {
  expect(isStdioType()).toBe(true)
  expect(isStdioType(undefined)).toBe(false)
  expect(isStdioType(undefined, undefined)).toBe(true)
  expect(isStdioType(null, 'inherit')).toBe(false)
})
