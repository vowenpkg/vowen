import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import process from 'node:process'
import { describe, it, mock } from 'node:test'

import { probeShimReadiness } from '../../../../../.vowen/scripts/ai/bridge/readiness.mts'

interface FakeRequest extends EventEmitter {
  destroyed: boolean
  destroy: () => void
}

interface FakeResponse extends EventEmitter {
  destroyed: boolean
  destroy: () => void
  encoding?: string | undefined
  setEncoding: (enc: string) => void
  statusCode?: number | undefined
}

function createFakeRequest(): FakeRequest {
  const req = new EventEmitter() as FakeRequest
  req.destroyed = false
  req.destroy = () => {
    req.destroyed = true
  }
  return req
}

function createFakeResponse(statusCode?: number | undefined): FakeResponse {
  const res = new EventEmitter() as FakeResponse
  res.destroyed = false
  res.statusCode = statusCode
  res.destroy = () => {
    res.destroyed = true
  }
  res.setEncoding = (enc: string) => {
    res.encoding = enc
  }
  return res
}

function mockBuiltinHttpGet(
  t: { after: (fn: () => void) => void },
  fakeGet: (url: string, callback: (res: FakeResponse) => void) => FakeRequest,
): void {
  const original = process.getBuiltinModule.bind(process)
  const stub = mock.method(process, 'getBuiltinModule', (specifier: string) => {
    if (specifier === 'node:http') {
      return { get: fakeGet }
    }
    return original(specifier)
  })
  t.after(() => stub.mock.restore())
}

describe('probeShimReadiness', () => {
  it('returns timeout immediately when timeoutMs <= 0', async () => {
    assert.equal(await probeShimReadiness(8081, 0), 'timeout')
    assert.equal(await probeShimReadiness(8081, -10), 'timeout')
  })

  it('returns ready on 200 with ok status and authStatus, and unavailable on degraded or non-2xx', async t => {
    let responseStatus = 200
    let responseBody = JSON.stringify({ authStatus: 'ok', status: 'ok' })

    mockBuiltinHttpGet(t, (url, callback) => {
      assert.equal(url, 'http://127.0.0.1:8081/health')
      const req = createFakeRequest()
      queueMicrotask(() => {
        const res = createFakeResponse(responseStatus)
        callback(res)
        res.emit('data', responseBody)
        res.emit('end')
      })
      return req
    })

    assert.equal(await probeShimReadiness(8081, 2000), 'ready')

    responseBody = JSON.stringify({ authStatus: 'missing', status: 'degraded' })
    assert.equal(await probeShimReadiness(8081, 2000), 'unavailable')

    responseStatus = 503
    assert.equal(await probeShimReadiness(8081, 2000), 'unavailable')
  })

  it('handles request errors (ECONNREFUSED vs other) and synchronous http.get throws', async t => {
    let mode: 'refused' | 'reset' | 'throw' = 'refused'

    mockBuiltinHttpGet(t, url => {
      assert.equal(url, 'http://127.0.0.1:8081/health')
      if (mode === 'throw') {
        throw new Error('sync get failure')
      }
      const req = createFakeRequest()
      queueMicrotask(() => {
        const err = Object.assign(new Error('socket failure'), {
          code: mode === 'refused' ? 'ECONNREFUSED' : 'ECONNRESET',
        })
        req.emit('error', err)
      })
      return req
    })

    assert.equal(await probeShimReadiness(8081, 1000), 'unreachable')

    mode = 'reset'
    assert.equal(await probeShimReadiness(8081, 1000), 'unavailable')

    mode = 'throw'
    assert.equal(await probeShimReadiness(8081, 1000), 'unavailable')
  })

  it('handles timeout before response callback and destroys late response', async t => {
    let savedCallback: ((res: FakeResponse) => void) | undefined
    let savedReq: FakeRequest | undefined

    mockBuiltinHttpGet(t, (_url, callback) => {
      savedReq = createFakeRequest()
      savedCallback = callback
      return savedReq
    })

    const result = await probeShimReadiness(8081, 10)
    assert.equal(result, 'timeout')
    assert.equal(savedReq?.destroyed, true)

    const lateRes = createFakeResponse(200)
    assert.ok(savedCallback !== undefined)
    savedCallback(lateRes)
    assert.equal(lateRes.destroyed, true)

    // Calling finish again via response error after settlement is a no-op.
    lateRes.emit('error', new Error('late error'))
  })

  it('handles response error, aborted, non-2xx, and missing statusCode', async t => {
    let mode:
      | 'error'
      | 'aborted'
      | 'missingStatus'
      | 'status199'
      | 'status300' = 'error'

    mockBuiltinHttpGet(t, (_url, callback) => {
      const req = createFakeRequest()
      queueMicrotask(() => {
        if (mode === 'error') {
          const res = createFakeResponse(200)
          callback(res)
          res.emit('error', new Error('stream error'))
          // Trigger second finish to cover settled guard.
          res.emit('aborted')
          return
        }
        if (mode === 'aborted') {
          const res = createFakeResponse(200)
          callback(res)
          res.emit('aborted')
          return
        }
        if (mode === 'missingStatus') {
          callback(createFakeResponse(undefined))
          return
        }
        if (mode === 'status199') {
          callback(createFakeResponse(199))
          return
        }
        callback(createFakeResponse(300))
      })
      return req
    })

    assert.equal(await probeShimReadiness(8081, 1000), 'unavailable')

    mode = 'aborted'
    assert.equal(await probeShimReadiness(8081, 1000), 'unavailable')

    mode = 'missingStatus'
    assert.equal(await probeShimReadiness(8081, 1000), 'unavailable')

    mode = 'status199'
    assert.equal(await probeShimReadiness(8081, 1000), 'unavailable')

    mode = 'status300'
    assert.equal(await probeShimReadiness(8081, 1000), 'unavailable')
  })

  it('handles body limit overflow, malformed JSON, and invalid health payloads', async t => {
    const payloads: string[] = [
      'x'.repeat(4097),
      '{not-json',
      'null',
      '"ok"',
      '{}',
      JSON.stringify({ status: 'ok' }),
      JSON.stringify({ authStatus: 'ok', status: 'degraded' }),
      JSON.stringify({ authStatus: 'missing', status: 'ok' }),
      JSON.stringify({ authStatus: 'ok', model: 'gpt-6-luna', status: 'ok' }),
    ]
    let index = 0

    mockBuiltinHttpGet(t, (_url, callback) => {
      const req = createFakeRequest()
      const payload = payloads[index]!
      index += 1
      queueMicrotask(() => {
        const res = createFakeResponse(200)
        callback(res)
        assert.equal(res.encoding, 'utf8')
        const mid = Math.floor(payload.length / 2)
        if (mid > 0) {
          res.emit('data', payload.slice(0, mid))
        }
        res.emit('data', payload.slice(mid))
        res.emit('end')
      })
      return req
    })

    for (let i = 0; i < payloads.length - 1; i += 1) {
      assert.equal(await probeShimReadiness(8081, 1000), 'unavailable')
    }
    assert.equal(await probeShimReadiness(8081, 1000), 'ready')
  })
})
