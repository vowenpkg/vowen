import assert from 'node:assert/strict'
import process from 'node:process'
import { describe, it } from 'node:test'

import { debugNs } from '../../../../.vowen/scripts/check/debug.mts'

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
  it('ignores calls when SOCKET_DEBUG is unset or falsy', t => {
    const infoMock = t.mock.method(console, 'info', () => {})

    for (const value of [undefined, '', '0', 'false', 'NO', ' False ']) {
      withDebugEnv(t, value)
      debugNs('vowen:check', 'ignored message')
    }

    assert.equal(infoMock.mock.callCount(), 0)
  })

  it('ignores calls when namespace does not match include or matches exclude', t => {
    const infoMock = t.mock.method(console, 'info', () => {})

    withDebugEnv(t, 'vowen:check,-vowen:check:skip')
    debugNs('vowen:other', 'miss')
    debugNs('vowen:check:skip', 'excluded')

    withDebugEnv(t, '-vowen:secret')
    debugNs('vowen:secret', 'excluded only')

    assert.equal(infoMock.mock.callCount(), 0)
  })

  it('logs raw args when first argument is not a string', t => {
    const infoMock = t.mock.method(console, 'info', () => {})
    withDebugEnv(t, 'vowen:*')

    const payload = { ok: true }
    debugNs('vowen:check', payload, 42)
    debugNs('vowen:check')

    assert.equal(infoMock.mock.callCount(), 2)
    assert.deepEqual(infoMock.mock.calls[0]?.arguments, [payload, 42])
    assert.deepEqual(infoMock.mock.calls[1]?.arguments, [])
  })

  it('formats single-line and multi-line string messages with caller prefix and extra args', t => {
    const infoMock = t.mock.method(console, 'info', () => {})
    withDebugEnv(t, 'vowen.check+*, -vowen.check+skip')

    function namedCaller(): void {
      debugNs('vowen.check+one', 'first line\nsecond line', { detail: 1 })
    }
    namedCaller()

    assert.equal(infoMock.mock.callCount(), 1)
    const [formatted, extra] = infoMock.mock.calls[0]?.arguments ?? []
    assert.equal(typeof formatted, 'string')
    assert.match(
      String(formatted),
      /^\[DEBUG\] namedCaller ▸ first line\n {14}second line$/u,
    )
    assert.deepEqual(extra, { detail: 1 })
  })

  it('matches empty or wildcard namespaces and supports exclude-only filters', t => {
    const infoMock = t.mock.method(console, 'info', () => {})
    withDebugEnv(t, '-vowen:nope, -vowen:skip')

    debugNs('', 'empty namespace')
    debugNs('*', 'wildcard namespace')
    debugNs('vowen:ok', 'allowed by exclude-only filter')

    assert.equal(infoMock.mock.callCount(), 3)
    assert.match(
      String(infoMock.mock.calls[0]?.arguments[0]),
      /empty namespace/,
    )
    assert.match(
      String(infoMock.mock.calls[1]?.arguments[0]),
      /wildcard namespace/,
    )
    assert.match(
      String(infoMock.mock.calls[2]?.arguments[0]),
      /allowed by exclude-only filter/,
    )
  })

  it('falls back to anonymous caller when stack line does not match named frame', t => {
    const infoMock = t.mock.method(console, 'info', () => {})
    withDebugEnv(t, 'vowen:check')

    const origError = globalThis.Error
    t.after(() => {
      globalThis.Error = origError
    })
    globalThis.Error = class FakeError extends origError {
      override stack =
        'Error\n    at debugNs (file:///a.mjs:1:1)\n    at file:///anon.mjs:1:1'
    } as ErrorConstructor

    debugNs('vowen:check', 'anon msg')

    assert.equal(infoMock.mock.callCount(), 1)
    assert.equal(
      infoMock.mock.calls[0]?.arguments[0],
      '[DEBUG] anonymous ▸ anon msg',
    )
  })
})
