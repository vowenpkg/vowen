import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import { safeProcessEnv } from '../../../../.vowen/scripts/process/safe-env.mts'

test('safeProcessEnv returns process.env when process is defined', () => {
  assert.equal(safeProcessEnv(), process.env)
})

test('safeProcessEnv returns undefined when global process is unavailable', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'process')
  assert.ok(descriptor)

  let result: Record<string, string | undefined> | undefined
  try {
    Object.defineProperty(globalThis, 'process', {
      configurable: true,
      value: undefined,
      writable: true,
    })
    result = safeProcessEnv()
  } finally {
    Object.defineProperty(globalThis, 'process', descriptor)
  }

  assert.equal(result, undefined)
})
