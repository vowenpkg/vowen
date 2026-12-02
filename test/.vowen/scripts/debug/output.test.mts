import assert from 'node:assert/strict'
import process from 'node:process'
import { describe, it } from 'node:test'
import type { TestContext } from 'node:test'

import { debugNs } from '../../../../.vowen/scripts/debug/output.mts'

function setSocketDebug(t: TestContext, value: string | undefined): void {
  const hadKey = Object.hasOwn(process.env, 'SOCKET_DEBUG')
  const previous = process.env['SOCKET_DEBUG']
  t.after(() => {
    if (hadKey) {
      process.env['SOCKET_DEBUG'] = previous
    } else {
      delete process.env['SOCKET_DEBUG']
    }
  })
  if (value === undefined) {
    delete process.env['SOCKET_DEBUG']
  } else {
    process.env['SOCKET_DEBUG'] = value
  }
}

describe('debugNs', () => {
  it('skips output when SOCKET_DEBUG is unset or disabled', t => {
    const infoMock = t.mock.method(console, 'info', () => {})

    for (const disabledValue of [
      undefined,
      '',
      '0',
      ' 0 ',
      'false',
      'FALSE',
      'no',
      ' No ',
    ]) {
      setSocketDebug(t, disabledValue)
      debugNs('app', 'should not log')
    }

    assert.equal(infoMock.mock.callCount(), 0)
  })

  it('passes non-string first arguments straight to console.info', t => {
    setSocketDebug(t, '*')
    const infoMock = t.mock.method(console, 'info', () => {})

    const payload = { ok: true }
    debugNs('app', payload, 42)
    debugNs('app')

    assert.equal(infoMock.mock.callCount(), 2)
    assert.deepEqual(infoMock.mock.calls[0]?.arguments, [payload, 42])
    assert.deepEqual(infoMock.mock.calls[1]?.arguments, [])
  })

  it('prefixes single and multi-line strings with the caller name', t => {
    setSocketDebug(t, '*')
    const infoMock = t.mock.method(console, 'info', () => {})

    function namedCaller() {
      debugNs('app', 'first line\nsecond line', { extra: 1 })
    }
    namedCaller()

    assert.equal(infoMock.mock.callCount(), 1)
    assert.deepEqual(infoMock.mock.calls[0]?.arguments, [
      '[DEBUG] namedCaller ▸ first line\n              second line',
      { extra: 1 },
    ])
  })

  it('extracts async caller names and falls back to anonymous when unmatched', async t => {
    setSocketDebug(t, '*')
    const infoMock = t.mock.method(console, 'info', () => {})

    async function asyncCaller() {
      debugNs('app', 'from async')
    }
    await asyncCaller()

    const OriginalError = globalThis.Error
    t.after(() => {
      globalThis.Error = OriginalError
    })
    globalThis.Error = class FakeError extends OriginalError {
      override stack =
        'Error\n    at debugNs (output.mts:20)\n    at file:///anon.mts:1:1'
    }
    debugNs('app', 'from anonymous frame')

    assert.equal(infoMock.mock.callCount(), 2)
    assert.deepEqual(infoMock.mock.calls[0]?.arguments, [
      '[DEBUG] asyncCaller ▸ from async',
    ])
    assert.deepEqual(infoMock.mock.calls[1]?.arguments, [
      '[DEBUG] anonymous ▸ from anonymous frame',
    ])
  })

  it('always logs when target namespace is empty or wildcard', t => {
    setSocketDebug(t, 'specific-only')
    const infoMock = t.mock.method(console, 'info', () => {})

    debugNs('', 'empty ns')
    debugNs('*', 'wildcard ns')

    assert.equal(infoMock.mock.callCount(), 2)
  })

  it('matches include, exclude, whitespace-separated, and wildcard patterns', t => {
    const infoMock = t.mock.method(console, 'info', () => {})

    setSocketDebug(t, 'app:*  other, -app:secret')
    debugNs('app:init', 'included')
    debugNs('app:secret', 'excluded')
    debugNs('other', 'included space-separated')
    debugNs('unrelated', 'not matched')

    assert.equal(infoMock.mock.callCount(), 2)
    assert.match(String(infoMock.mock.calls[0]?.arguments[0]), /included$/)
    assert.match(
      String(infoMock.mock.calls[1]?.arguments[0]),
      /included space-separated$/,
    )
  })

  it('supports exclude-only filters and escapes regex metacharacters', t => {
    const infoMock = t.mock.method(console, 'info', () => {})

    setSocketDebug(t, '-noisy')
    debugNs('noisy', 'blocked')
    debugNs('quiet', 'allowed')

    setSocketDebug(t, 'v1.0+test[0]?*')
    debugNs('v1.0+test[0]?abc', 'escaped match')
    debugNs('v1x0+test[0]?abc', 'dot must not match x')

    assert.equal(infoMock.mock.callCount(), 2)
    assert.match(String(infoMock.mock.calls[0]?.arguments[0]), /allowed$/)
    assert.match(String(infoMock.mock.calls[1]?.arguments[0]), /escaped match$/)
  })
})
