import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { debugNs } from './debug.mts'

test('filters coverage debug output and formats multiline caller output', () => {
  const previous = process.env['SOCKET_DEBUG']
  const originalInfo = console.info
  const output: unknown[][] = []
  console.info = (...args) => output.push(args)

  try {
    process.env['SOCKET_DEBUG'] = 'vowen:*, -vowen:quiet'
    debugNs('vowen:quiet', 'hidden')
    debugNs('vowen:cover', 'first\nsecond', 'detail')

    assert.equal(output.length, 1)
    assert.match(
      String(output[0]?.[0]),
      /^\[DEBUG\] .* ▸ first\n              second$/u,
    )
    assert.equal(output[0]?.[1], 'detail')

    for (const disabled of ['0', 'false', 'no']) {
      process.env['SOCKET_DEBUG'] = disabled
      debugNs('vowen:cover', 'disabled')
    }
    assert.equal(output.length, 1)

    process.env['SOCKET_DEBUG'] = 'vowen:cover'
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
