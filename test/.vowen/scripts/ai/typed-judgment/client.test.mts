import assert from 'node:assert/strict'
import process from 'node:process'
import { describe, it } from 'node:test'

import { TYPESAFE_LOCAL_BASE_URL } from '../../../../../.vowen/scripts/ai/balancer/typesafe/client.mts'
import { TYPESAFE_JUDGMENT_PREFIX } from '../../../../../.vowen/scripts/ai/balancer/typesafe/protocol.mts'
import {
  createLoopbackJudgmentClient,
  evaluateJudgment,
} from '../../../../../.vowen/scripts/ai/typed-judgment/client.mts'
import { JudgmentError } from '../../../../../.vowen/scripts/ai/typed-judgment/errors.mts'
import {
  JUDGMENT_MODEL,
  JUDGMENT_PROFILES,
} from '../../../../../.vowen/scripts/ai/typed-judgment/policy.mts'
import { createNoulQuestion } from '../../../../../.vowen/scripts/ai/typed-judgment/questions.mts'
import type {
  JudgmentQuestions,
  JudgmentRequest,
} from '../../../../../.vowen/scripts/ai/typed-judgment/types.mts'

function makeRequest(
  overrides: Partial<JudgmentRequest<JudgmentQuestions>> = {},
): JudgmentRequest<JudgmentQuestions> {
  return {
    profile: 'hook-v1',
    provenance: 'hook',
    questions: {
      safe: createNoulQuestion('Is this safe?'),
    } as unknown as JudgmentQuestions,
    revision: 'rev_1',
    state: { status: 'ok' },
    ...overrides,
  }
}

describe('typed-judgment client', () => {
  it('rejects pre-aborted signals and unknown profiles immediately', async () => {
    const client = createLoopbackJudgmentClient({
      readCapability: async () => 'a'.repeat(64),
    })

    await assert.rejects(
      () => client(makeRequest(), { signal: AbortSignal.abort() }),
      error => error instanceof JudgmentError && error.code === 'aborted',
    )

    await assert.rejects(
      () =>
        client(
          makeRequest({
            profile:
              'unknown-v1' as unknown as JudgmentRequest<JudgmentQuestions>['profile'],
          }),
        ),
      error =>
        error instanceof JudgmentError && error.code === 'invalid_request',
    )
  })

  it('returns unconfigured when loopback capability is missing', async () => {
    const client = createLoopbackJudgmentClient({
      readCapability: async () => undefined,
    })
    const result = await client(makeRequest())
    assert.equal(Object.getPrototypeOf(result), null)
    assert.deepEqual(result, {
      __proto__: null,
      code: 'unconfigured',
      ok: false,
      status: 'unconfigured',
    })
  })

  it('dispatches judgment requests with capability auth and parses response', async () => {
    const capability = '0123456789abcdef'.repeat(4)
    const calls: Array<{ init: RequestInit | undefined; url: string }> = []
    const client = createLoopbackJudgmentClient({
      fetch: async (input, init) => {
        calls.push({ init, url: String(input) })
        return new Response(
          JSON.stringify({
            answers: { safe: { noul: 0.9, type: 'noul' } },
            model: JUDGMENT_MODEL,
            request_id: 'req_client_1',
            usage: { input_tokens: 12, output_tokens: 4 },
          }),
          {
            headers: { 'content-type': 'application/json' },
            status: 200,
          },
        )
      },
      readCapability: async () => capability,
    })

    const result = await client(makeRequest())
    assert.equal(calls.length, 1)
    assert.equal(
      calls[0]?.url,
      `${TYPESAFE_LOCAL_BASE_URL}${TYPESAFE_JUDGMENT_PREFIX}/hook-v1`,
    )
    assert.equal(calls[0]?.init?.method, 'POST')
    assert.equal(calls[0]?.init?.cache, 'no-store')
    assert.equal(calls[0]?.init?.redirect, 'error')
    assert.deepEqual(calls[0]?.init?.headers, {
      authorization: `Bearer ${capability}`,
      'content-type': 'application/json',
      'x-vowen-judgment-provenance': 'hook',
      'x-vowen-judgment-revision': 'rev_1',
    })
    assert.equal(result.ok, true)
    if (result.ok) {
      assert.deepEqual(result.answers, {
        safe: { probability: 0.9, type: 'noul' },
      })
      assert.equal(result.receipt.providerRequestId, 'req_client_1')
      assert.equal(result.receipt.usageStatus, 'reconciled')
    }
  })

  it('uses globalThis.fetch when options.fetch is omitted', async t => {
    const capability = 'fedcba9876543210'.repeat(4)
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
      return new Response(
        JSON.stringify({
          answers: { safe: { noul: 0.5, type: 'noul' } },
          model: JUDGMENT_MODEL,
          usage: { input_tokens: 8, output_tokens: 2 },
        }),
        { status: 200 },
      )
    })

    const client = createLoopbackJudgmentClient({
      readCapability: async () => capability,
    })
    const result = await client(makeRequest())
    assert.equal(fetchMock.mock.callCount(), 1)
    assert.equal(result.ok, true)
  })

  it('propagates readCapability rejections when not aborted', async () => {
    const client = createLoopbackJudgmentClient({
      readCapability: async () => {
        throw new Error('keychain failed')
      },
    })
    await assert.rejects(() => client(makeRequest()), {
      message: 'keychain failed',
    })
  })

  it('handles abort during capability read across reason shapes', async () => {
    const controller = new AbortController()
    const syncAbortClient = createLoopbackJudgmentClient({
      readCapability: () => {
        controller.abort(new JudgmentError('aborted'))
        return new Promise<string | undefined>(() => {})
      },
    })
    await assert.rejects(
      () => syncAbortClient(makeRequest(), { signal: controller.signal }),
      error => error instanceof JudgmentError && error.code === 'aborted',
    )

    const asyncController = new AbortController()
    const asyncClient = createLoopbackJudgmentClient({
      readCapability: () =>
        new Promise<string | undefined>(() => {
          queueMicrotask(() => asyncController.abort(new Error('user cancel')))
        }),
    })
    await assert.rejects(
      () => asyncClient(makeRequest(), { signal: asyncController.signal }),
      error => error instanceof JudgmentError && error.code === 'aborted',
    )

    const listeners = new Set<() => void>()
    const syntheticSignal = {
      aborted: false,
      addEventListener(_type: string, listener: () => void) {
        listeners.add(listener)
      },
      reason: undefined,
      removeEventListener(_type: string, listener: () => void) {
        listeners.delete(listener)
      },
    } as unknown as AbortSignal

    const syntheticClient = createLoopbackJudgmentClient({
      readCapability: () =>
        new Promise<string | undefined>(() => {
          queueMicrotask(() => {
            for (const listener of listeners) {
              listener()
            }
          })
        }),
    })
    await assert.rejects(
      () => syntheticClient(makeRequest(), { signal: syntheticSignal }),
      error => error instanceof JudgmentError && error.code === 'aborted',
    )

    const nonJudgmentListeners = new Set<() => void>()
    const nonJudgmentSignal = {
      aborted: false,
      addEventListener(_type: string, listener: () => void) {
        nonJudgmentListeners.add(listener)
      },
      reason: 'plain-reason',
      removeEventListener(_type: string, listener: () => void) {
        nonJudgmentListeners.delete(listener)
      },
    } as unknown as AbortSignal

    const nonJudgmentClient = createLoopbackJudgmentClient({
      readCapability: () =>
        new Promise<string | undefined>(() => {
          queueMicrotask(() => {
            for (const listener of nonJudgmentListeners) {
              listener()
            }
          })
        }),
    })
    await assert.rejects(
      () => nonJudgmentClient(makeRequest(), { signal: nonJudgmentSignal }),
      error => error instanceof JudgmentError && error.code === 'timed_out',
    )
  })

  it('aborts with timed_out when profile deadline elapses', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const client = createLoopbackJudgmentClient({
      readCapability: () => new Promise<string | undefined>(() => {}),
    })
    const pending = client(makeRequest())
    t.mock.timers.tick(JUDGMENT_PROFILES['hook-v1'].deadlineMs)
    await assert.rejects(
      () => pending,
      error => error instanceof JudgmentError && error.code === 'timed_out',
    )
  })

  it('exposes evaluateJudgment using the default loopback client', async t => {
    const previousVitest = process.env['VITEST']
    process.env['VITEST'] = '1'
    t.after(() => {
      if (previousVitest === undefined) {
        delete process.env['VITEST']
      } else {
        process.env['VITEST'] = previousVitest
      }
    })

    const result = await evaluateJudgment(makeRequest())
    assert.deepEqual(result, {
      __proto__: null,
      code: 'unconfigured',
      ok: false,
      status: 'unconfigured',
    })
  })
})
