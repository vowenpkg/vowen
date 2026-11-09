import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { debugNs } from './debug.mts'

test('filters debug output by SOCKET_DEBUG namespaces', () => {
  const previous = process.env['SOCKET_DEBUG']
  const originalInfo = console.info
  const output: unknown[][] = []
  console.info = (...args) => output.push(args)

  try {
    process.env['SOCKET_DEBUG'] = 'check:*, -check:quiet'
    debugNs('check:ready', 'ready')
    debugNs('check:quiet', 'quiet')

    assert.equal(output.length, 1)
    assert.match(String(output[0]?.[0]), /^\[DEBUG\] .* ▸ ready$/u)

    for (const disabled of ['0', 'false', 'no']) {
      process.env['SOCKET_DEBUG'] = disabled
      debugNs('check:ready', 'disabled')
    }
    assert.equal(output.length, 1)

    process.env['SOCKET_DEBUG'] = 'check:ready'
    debugNs('*', 'any namespace')
    assert.equal(output.length, 2)
  } finally {
    if (previous === undefined) {
      delete process.env['SOCKET_DEBUG']
    } else {
      process.env['SOCKET_DEBUG'] = previous
    }
    console.info = originalInfo
  }
})
