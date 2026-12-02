import assert from 'node:assert/strict'
import process from 'node:process'
import { describe, it } from 'node:test'

import { debugNs } from '../../../../.vowen/scripts/cover/debug.mts'

function withDebugEnv(
  t: { after: (fn: () => void) => void },
  value: string | undefined,
): void {
  const hadKey = Object.hasOwn(process.env, 'SOCKET_DEBUG')
  const previous = process.env['SOCKET_DEBUG']
  if (value === undefined) {
    delete process.env['SOCKET_DEBUG']
  } else {
    process.env['SOCKET_DEBUG'] = value
  }
  t.after(() => {
    if (hadKey) {
      process.env['SOCKET_DEBUG'] = previous
    } else {
      delete process.env['SOCKET_DEBUG']
    }
  })
}

describe('debugNs', () => {
  it('ignores calls when SOCKET_DEBUG is unset or disabled', t => {
    const infoMock = t.mock.method(console, 'info', () => {})

    for (const value of [undefined, '', '0', 'false', 'NO', ' False ']) {
      withDebugEnv(t, value)
      debugNs('vowen:cover', 'suppressed')
    }

    assert.equal(infoMock.mock.callCount(), 0)
  })

  it('filters namespaces with include/exclude patterns and special regex characters', t => {
    const infoMock = t.mock.method(console, 'info', () => {})
    withDebugEnv(t, 'vowen.cover+*, -vowen.cover+skip')

    debugNs('vowen.other', 'wrong namespace')
    debugNs('vowen.cover+skip', 'excluded')
    debugNs('vowen.cover+run', 'included')

    assert.equal(infoMock.mock.callCount(), 1)
    assert.match(String(infoMock.mock.calls[0]?.arguments[0]), /included$/)
  })

  it('allows empty/wildcard namespaces and exclude-only filters', t => {
    const infoMock = t.mock.method(console, 'info', () => {})
    withDebugEnv(t, '-vowen:skip -vowen:mute')

    debugNs('', 'empty ns')
    debugNs('*', 'wildcard ns')
    debugNs('vowen:skip', 'hidden')
    debugNs('vowen:cover', 'visible')

    assert.equal(infoMock.mock.callCount(), 3)
    assert.match(String(infoMock.mock.calls[0]?.arguments[0]), /empty ns$/)
    assert.match(String(infoMock.mock.calls[1]?.arguments[0]), /wildcard ns$/)
    assert.match(String(infoMock.mock.calls[2]?.arguments[0]), /visible$/)
  })

  it('treats whitespace-only SOCKET_DEBUG as matching all namespaces', t => {
    const infoMock = t.mock.method(console, 'info', () => {})
    withDebugEnv(t, '   ')

    debugNs('vowen:cover', 'whitespace filter')

    assert.equal(infoMock.mock.callCount(), 1)
    assert.match(
      String(infoMock.mock.calls[0]?.arguments[0]),
      /whitespace filter$/,
    )
  })

  it('passes non-string arguments directly to console.info', t => {
    const infoMock = t.mock.method(console, 'info', () => {})
    withDebugEnv(t, 'vowen:*')

    const detail = { count: 2 }
    debugNs('vowen:cover', detail, 'extra')
    debugNs('vowen:cover')

    assert.equal(infoMock.mock.callCount(), 2)
    assert.deepEqual(infoMock.mock.calls[0]?.arguments, [detail, 'extra'])
    assert.deepEqual(infoMock.mock.calls[1]?.arguments, [])
  })

  it('formats single-line, multiline, async caller, and anonymous fallback output', async t => {
    const infoMock = t.mock.method(console, 'info', () => {})
    withDebugEnv(t, 'vowen:cover')

    function syncCaller(): void {
      debugNs('vowen:cover', 'line1\nline2', { ok: true })
    }
    syncCaller()

    async function asyncCaller(): Promise<void> {
      debugNs('vowen:cover', 'async line')
    }
    await asyncCaller()

    const origError = globalThis.Error
    t.after(() => {
      globalThis.Error = origError
    })
    globalThis.Error = class FakeError extends origError {
      override stack =
        'Error\n    at debugNs (file:///a.mjs:1:1)\n    at file:///anon.mjs:1:1'
    } as ErrorConstructor
    debugNs('vowen:cover', 'anon message')

    assert.equal(infoMock.mock.callCount(), 3)
    assert.match(
      String(infoMock.mock.calls[0]?.arguments[0]),
      /^\[DEBUG\] syncCaller ▸ line1\n {14}line2$/u,
    )
    assert.deepEqual(infoMock.mock.calls[0]?.arguments[1], { ok: true })
    assert.equal(
      infoMock.mock.calls[1]?.arguments[0],
      '[DEBUG] asyncCaller ▸ async line',
    )
    assert.equal(
      infoMock.mock.calls[2]?.arguments[0],
      '[DEBUG] anonymous ▸ anon message',
    )
  })
})
