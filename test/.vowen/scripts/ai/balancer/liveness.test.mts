import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'

import {
  BALANCER_PORT,
  observeBalancerReadiness,
  observeLiveness,
  probeHealth,
  probeServes,
} from '../../../../../.vowen/scripts/ai/balancer/liveness.mts'
import {
  latencyPath,
  writeLatencyStore,
} from '../../../../../.vowen/scripts/balancer/latency.mts'

interface FakeRequest extends EventEmitter {
  destroyed: boolean
  destroy: () => void
}

function createFakeHttpGet(
  handler: (
    url: string,
    options: Record<string, unknown>,
    callback: (res: { statusCode?: number; resume: () => void }) => void,
    req: FakeRequest,
  ) => void,
) {
  return (
    url: string,
    options: Record<string, unknown>,
    callback: (res: { statusCode?: number; resume: () => void }) => void,
  ): FakeRequest => {
    const req = new EventEmitter() as FakeRequest
    req.destroyed = false
    req.destroy = () => {
      req.destroyed = true
    }
    queueMicrotask(() => handler(url, options, callback, req))
    return req
  }
}

function mockBuiltinHttp(
  t: test.TestContext,
  fakeGet: ReturnType<typeof createFakeHttpGet>,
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

test('probeHealth handles 2xx, non-2xx, missing statusCode, error, and timeout', async t => {
  assert.equal(BALANCER_PORT, 7778)

  let mode: 'ok' | 'redirect' | 'err500' | 'noStatus' | 'error' | 'timeout' =
    'ok'
  let lastReq: FakeRequest | undefined
  let resumed = 0

  mockBuiltinHttp(
    t,
    createFakeHttpGet((url, _options, callback, req) => {
      assert.equal(url, 'http://localhost:7778/health')
      lastReq = req
      if (mode === 'error') {
        req.emit('error', new Error('ECONNREFUSED'))
        return
      }
      if (mode === 'timeout') {
        req.emit('timeout')
        return
      }
      const statusCode =
        mode === 'ok'
          ? 200
          : mode === 'redirect'
            ? 300
            : mode === 'err500'
              ? 500
              : undefined
      callback({
        statusCode,
        resume: () => {
          resumed += 1
        },
      })
    }),
  )

  assert.equal(await probeHealth(), true)
  assert.equal(resumed, 1)

  mode = 'redirect'
  assert.equal(await probeHealth(), false)

  mode = 'err500'
  assert.equal(await probeHealth(), false)

  mode = 'noStatus'
  assert.equal(await probeHealth(), false)

  mode = 'error'
  assert.equal(await probeHealth(), false)

  mode = 'timeout'
  assert.equal(await probeHealth(), false)
  assert.equal(lastReq?.destroyed, true)
})

test('probeServes handles HTTP response, error, and timeout', async t => {
  let mode: 'ok' | 'error' | 'timeout' = 'ok'
  let lastReq: FakeRequest | undefined
  let resumed = 0

  mockBuiltinHttp(
    t,
    createFakeHttpGet((url, options, callback, req) => {
      assert.equal(url, 'http://localhost:7778/v1/models')
      assert.deepEqual(options['headers'], {
        'anthropic-version': '2023-06-01',
      })
      lastReq = req
      if (mode === 'error') {
        req.emit('error', new Error('ECONNRESET'))
        return
      }
      if (mode === 'timeout') {
        req.emit('timeout')
        return
      }
      callback({
        statusCode: 401,
        resume: () => {
          resumed += 1
        },
      })
    }),
  )

  const served = await probeServes()
  assert.equal(served.served, true)
  assert.equal(typeof served.serveMs, 'number')
  assert.ok((served.serveMs ?? -1) >= 0)
  assert.equal(resumed, 1)

  mode = 'error'
  assert.deepEqual(await probeServes(), { served: false })

  mode = 'timeout'
  assert.deepEqual(await probeServes(), { served: false })
  assert.equal(lastReq?.destroyed, true)
})

test('observeLiveness handles down, stalled, serving, and degraded states without touching real home', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-liveness-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const homeMock = mock.method(os, 'homedir', () => tmp)
  t.after(() => homeMock.mock.restore())

  let healthResult = false
  let serveResult = true

  mockBuiltinHttp(
    t,
    createFakeHttpGet((url, _options, callback, req) => {
      if (url.endsWith('/health')) {
        if (!healthResult) {
          req.emit('error', new Error('down'))
          return
        }
        callback({ statusCode: 200, resume: () => {} })
        return
      }
      if (!serveResult) {
        req.emit('timeout')
        return
      }
      callback({ statusCode: 200, resume: () => {} })
    }),
  )

  // 1. Down when health check fails
  assert.equal(await observeLiveness(), 'down')

  // 2. Stalled when health ok (explicit option) but serve times out
  serveResult = false
  assert.equal(await observeLiveness({ healthOk: true }), 'stalled')

  // 3. Serving when health and serve succeed, persists latency sample to tmp
  healthResult = true
  serveResult = true
  assert.equal(await observeLiveness(), 'serving')
  const stored = JSON.parse(
    readFileSync(latencyPath({ home: tmp }), 'utf8'),
  ) as { samples: number[]; breachStreak: number }
  assert.equal(stored.samples.length, 1)
  assert.equal(stored.breachStreak, 0)

  // 4. Degraded when baseline is tiny and serveMs breaches across streak
  writeLatencyStore(
    {
      samples: [10, 10, 10, 10, 10],
      breachStreak: 2,
    },
    { home: tmp },
  )
  let nowTick = 0
  const dateNowMock = mock.method(Date, 'now', () => {
    nowTick += 1500
    return nowTick
  })
  t.after(() => dateNowMock.mock.restore())

  assert.equal(await observeLiveness({ healthOk: true }), 'degraded')
})

test('observeBalancerReadiness handles refreshing, non-pending refresh health, and absent refresh health', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-readiness-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const homeMock = mock.method(os, 'homedir', () => tmp)
  t.after(() => homeMock.mock.restore())

  let fetchPayload: { ok: true; pending: boolean } | { ok: false } | 'throw' = {
    ok: true,
    pending: true,
  }
  const fetchMock = mock.method(globalThis, 'fetch', async () => {
    if (fetchPayload === 'throw') {
      throw new Error('network down')
    }
    if (!fetchPayload.ok) {
      return new Response('', { status: 503 })
    }
    return new Response(
      JSON.stringify({
        refresh: {
          activeRequests: 0,
          fingerprint: 'a'.repeat(64),
          instance: '12345678-1234-1234-1234-1234567890ab',
          pending: fetchPayload.pending,
          pid: 1234,
          policy: 'notify',
          source: 'current',
          supervised: false,
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  })
  t.after(() => fetchMock.mock.restore())

  let healthCalled = 0
  let serveCalled = 0
  mockBuiltinHttp(
    t,
    createFakeHttpGet((url, _options, callback, req) => {
      if (url.endsWith('/health')) {
        healthCalled += 1
        req.emit('error', new Error('down'))
        return
      }
      serveCalled += 1
      callback({ statusCode: 200, resume: () => {} })
    }),
  )

  // 1. Refresh pending -> returns 'refreshing' without calling health/serve
  assert.equal(await observeBalancerReadiness(), 'refreshing')
  assert.equal(healthCalled, 0)
  assert.equal(serveCalled, 0)

  // 2. Refresh present and not pending -> skips probeHealth (healthOk: true), runs probeServes
  fetchPayload = { ok: true, pending: false }
  assert.equal(await observeBalancerReadiness(), 'serving')
  assert.equal(healthCalled, 0)
  assert.equal(serveCalled, 1)

  // 3. Refresh absent -> falls back to probeHealth (down)
  fetchPayload = { ok: false }
  assert.equal(await observeBalancerReadiness(), 'down')
  assert.equal(healthCalled, 1)

  fetchPayload = 'throw'
  assert.equal(await observeBalancerReadiness(), 'down')
  assert.equal(healthCalled, 2)
})
