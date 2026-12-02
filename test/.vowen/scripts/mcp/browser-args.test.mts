import assert from 'node:assert/strict'
import test from 'node:test'

import { assertNoBrowserMcpArgs } from '../../../../.vowen/scripts/mcp/browser-args.mts'

test('assertNoBrowserMcpArgs allows empty argv and rejects forwarded arguments', () => {
  assert.doesNotThrow(() => assertNoBrowserMcpArgs([]))

  assert.throws(
    () => assertNoBrowserMcpArgs(['--port=9222', '--headless']),
    error => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /MCP browser argument refused\./)
      assert.match(error.message, /Saw: --port=9222;/)
      assert.match(error.message, /Fix: remove forwarded server arguments/)
      return true
    },
  )
})
