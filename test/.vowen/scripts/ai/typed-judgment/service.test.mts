import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, it } from 'node:test'

import {
  clearPath,
  setPath,
} from '../../../../../.vowen/scripts/paths/runtime.mts'
import { closeVowenState } from '../../../../../.vowen/scripts/state/db.mts'
import { initializeVowenStateSchema } from '../../../../../.vowen/scripts/state/schema.mts'
import {
  createJudgmentBudget,
  type JudgmentBudget,
  type JudgmentBudgetLease,
} from '../../../../../.vowen/scripts/ai/typed-judgment/budget.mts'
import { JudgmentError } from '../../../../../.vowen/scripts/ai/typed-judgment/errors.mts'
import {
  JUDGMENT_DEFAULT_COOLDOWN_MS,
  JUDGMENT_MODEL,
  JUDGMENT_PROFILES,
  JUDGMENT_RESPONSE_LIMIT_BYTES,
} from '../../../../../.vowen/scripts/ai/typed-judgment/policy.mts'
import { createNoulQuestion } from '../../../../../.vowen/scripts/ai/typed-judgment/questions.mts'
import {
  admitJudgmentProviderBody,
  applyJudgmentProviderCooldown,
  createJudgmentService,
} from '../../../../../.vowen/scripts/ai/typed-judgment/service.mts'
import type {
  JudgmentProfileName,
  JudgmentProviderResponse,
  JudgmentQuestionKey,
  JudgmentQuestions,
  JudgmentRequest,
  JudgmentTransport,
} from '../../../../../.vowen/scripts/ai/typed-judgment/types.mts'

function createMemoryBudget(nowMs = 1_700_000_000_000) {
  const db = new DatabaseSync(':memory:')
  initializeVowenStateSchema(db)
  let currentNow = nowMs
  const budget = createJudgmentBudget({
    database: () => db,
    now: () => currentNow,
  })
  return {
    budget,
    close: () => db.close(),
    setNow: (next: number) => {
      currentNow = next
    },
  }
}

function createSampleRequest(
  overrides: Partial<JudgmentRequest<JudgmentQuestions>> = {},
) {
  const questions = {
    ['should_run' as JudgmentQuestionKey]: createNoulQuestion(
      'Determine whether the task should run.',
      { statePaths: ['ready'] },
    ),
  } as const satisfies JudgmentQuestions

  return {
    profile: 'hook-v1' as const,
    provenance: 'hook' as const,
    questions,
    revision: 'rev_1',
    state: { ready: true },
    ...overrides,
  }
}

function jsonResponse(
  payload: unknown,
  init: { headers?: Record<string, string>; status?: number } = {},
): JudgmentProviderResponse {
  return {
    body: new TextEncoder().encode(JSON.stringify(payload)),
    headers: new Headers(init.headers),
    status: init.status ?? 200,
  }
}

function validSuccessPayload(
  overrides: {
    inputTokens?: number
    outputTokens?: number
    requestId?: string
  } = {},
) {
  return {
    answers: {
      should_run: { noul: 0.9, type: 'noul' },
    },
    model: JUDGMENT_MODEL,
    ...(overrides.requestId === undefined
      ? {}
      : { request_id: overrides.requestId }),
    usage: {
      input_tokens: overrides.inputTokens ?? 20,
      output_tokens: overrides.outputTokens ?? 5,
    },
  }
}

function assertUnavailable(actual: unknown, expected: Record<string, unknown>) {
  assert.equal(
    Object.getPrototypeOf(actual),
    Object.getPrototypeOf({ __proto__: null }),
  )
  assert.deepEqual({ ...(actual as Record<string, unknown>) }, expected)
}

describe('typed-judgment/service', () => {
  it('admits valid bodies and enforces cooldown and egress checks', t => {
    const mem = createMemoryBudget()
    t.after(mem.close)

    const body = JSON.stringify({ ok: true, text: 'hello' })
    const admission = admitJudgmentProviderBody(body, mem.budget)
    assert.equal(admission.estimate, Math.ceil(Buffer.byteLength(body) / 4))
    admission.lease.release()

    assert.throws(
      () => admitJudgmentProviderBody('not-json', mem.budget),
      error =>
        error instanceof JudgmentError && error.code === 'invalid_request',
    )

    mem.budget.startCooldown(5000)
    assert.throws(
      () => admitJudgmentProviderBody(body, mem.budget),
      error =>
        error instanceof JudgmentError &&
        error.code === 'provider_unavailable' &&
        error.retryAfterMs === 5000,
    )
  })

  it('applies provider cooldown only on 429 and 529 statuses', t => {
    const mem = createMemoryBudget()
    t.after(mem.close)

    assert.equal(applyJudgmentProviderCooldown(mem.budget, 500, 1200), 1200)
    assert.equal(mem.budget.remainingCooldownMs(), undefined)

    assert.equal(
      applyJudgmentProviderCooldown(false, 429, undefined),
      JUDGMENT_DEFAULT_COOLDOWN_MS,
    )
    assert.equal(applyJudgmentProviderCooldown(false, 529, 4500), 4500)

    assert.equal(
      applyJudgmentProviderCooldown(mem.budget, 429, undefined),
      JUDGMENT_DEFAULT_COOLDOWN_MS,
    )
    assert.equal(mem.budget.remainingCooldownMs(), JUDGMENT_DEFAULT_COOLDOWN_MS)

    mem.setNow(1_700_000_000_000 + JUDGMENT_DEFAULT_COOLDOWN_MS + 1)
    assert.equal(applyJudgmentProviderCooldown(mem.budget, 529, 7500), 7500)
    assert.equal(mem.budget.remainingCooldownMs(), 7500)
  })

  it('returns disabled or unconfigured results before dispatching', async () => {
    const request = createSampleRequest()

    const disabledService = createJudgmentService({
      budget: false,
      enabled: false,
    })
    assertUnavailable(await disabledService(request), {
      code: 'disabled',
      ok: false,
      status: 'disabled',
    })

    const unconfiguredService = createJudgmentService({ budget: false })
    assertUnavailable(await unconfiguredService(request), {
      code: 'unconfigured',
      ok: false,
      status: 'unconfigured',
    })
  })

  it('uses default state budget when budget option is omitted', async t => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-judgment-svc-'))
    closeVowenState()
    setPath('socket-state-dir', tempDir)
    t.after(() => {
      closeVowenState()
      clearPath('socket-state-dir')
      rmSync(tempDir, { recursive: true, force: true })
    })

    const evaluate = createJudgmentService({
      transport: async () => jsonResponse(validSuccessPayload()),
    })
    const result = await evaluate(createSampleRequest())
    assert.equal(result.ok, true)
  })

  it('rejects aborted signals and invalid requests before transport', async () => {
    let called = false
    const evaluate = createJudgmentService({
      budget: false,
      transport: async () => {
        called = true
        return jsonResponse(validSuccessPayload())
      },
    })

    await assert.rejects(
      evaluate(createSampleRequest(), { signal: AbortSignal.abort() }),
      error => error instanceof JudgmentError && error.code === 'aborted',
    )

    await assert.rejects(
      evaluate(
        createSampleRequest({
          profile: 'unknown-v1' as JudgmentProfileName,
        }),
      ),
      error =>
        error instanceof JudgmentError && error.code === 'invalid_request',
    )

    const oversizedState = {
      ready: 'a'.repeat(JUDGMENT_PROFILES['hook-v1'].maxStateBytes),
    }
    await assert.rejects(
      evaluate(createSampleRequest({ state: oversizedState })),
      error =>
        error instanceof JudgmentError && error.code === 'invalid_request',
    )

    const secretLike = ['sktsec_', 'xy9z', 'w2k8', 'm4p1', 'q7v3', 'n6r5'].join(
      '',
    )
    await assert.rejects(
      evaluate(createSampleRequest({ state: { ready: secretLike } })),
      error =>
        error instanceof JudgmentError && error.code === 'invalid_request',
    )

    assert.equal(called, false)
  })

  it('returns cooldown without calling transport and rethrows non-cooldown budget errors', async () => {
    let transportCalls = 0
    const mem = createMemoryBudget()
    try {
      mem.budget.startCooldown(9000)
      const evaluate = createJudgmentService({
        budget: mem.budget,
        transport: async () => {
          transportCalls += 1
          return jsonResponse(validSuccessPayload())
        },
      })
      const cooldownResult = await evaluate(createSampleRequest())
      assertUnavailable(cooldownResult, {
        code: 'provider_unavailable',
        ok: false,
        retryAfterMs: 9000,
        status: 'cooldown',
      })
      assert.equal(transportCalls, 0)
    } finally {
      mem.close()
    }

    const exhaustedBudget: JudgmentBudget = {
      remainingCooldownMs: () => undefined,
      reserve: () => {
        throw new JudgmentError('budget_exhausted')
      },
      startCooldown: duration => duration,
    }
    const exhaustedService = createJudgmentService({
      budget: exhaustedBudget,
      transport: async () => jsonResponse(validSuccessPayload()),
    })
    await assert.rejects(
      exhaustedService(createSampleRequest()),
      error =>
        error instanceof JudgmentError && error.code === 'budget_exhausted',
    )
  })

  it('dispatches valid requests, reconciles token usage, and handles budget: false', async t => {
    const mem = createMemoryBudget()
    t.after(mem.close)

    let seenRequestMetadata:
      | {
          body: string
          profile: string
          provenance: string
          revision: string
          aborted: boolean
        }
      | undefined
    const evaluate = createJudgmentService({
      budget: mem.budget,
      transport: async req => {
        seenRequestMetadata = {
          aborted: req.signal.aborted,
          body: req.body,
          profile: req.profile,
          provenance: req.provenance,
          revision: req.revision,
        }
        return jsonResponse(validSuccessPayload(), {
          headers: { 'x-request-id': 'hdr-req-1' },
        })
      },
    })

    const result = await evaluate(createSampleRequest())
    assert.equal(result.ok, true)
    assert.equal(
      result.answers['should_run' as JudgmentQuestionKey].probability,
      0.9,
    )
    assert.equal(result.receipt.usageStatus, 'reconciled')
    assert.equal(result.receipt.providerRequestId, 'hdr-req-1')
    assert.equal(result.receipt.usage.inputTokens, 20)
    assert.equal(result.receipt.usage.outputTokens, 5)
    assert.equal(seenRequestMetadata?.profile, 'hook-v1')
    assert.equal(seenRequestMetadata?.provenance, 'hook')
    assert.equal(seenRequestMetadata?.revision, 'rev_1')
    assert.equal(seenRequestMetadata?.aborted, false)

    const noBudgetService = createJudgmentService({
      budget: false,
      transport: async () => jsonResponse(validSuccessPayload()),
    })
    const noBudgetResult = await noBudgetService(createSampleRequest())
    assert.equal(noBudgetResult.ok, true)
  })

  it('maps non-2xx responses and records cooldown when 429/529', async t => {
    const mem = createMemoryBudget()
    t.after(mem.close)

    const committed: number[] = []
    const trackingBudget: JudgmentBudget = {
      remainingCooldownMs: () => mem.budget.remainingCooldownMs(),
      reserve: estimate => {
        const lease = mem.budget.reserve(estimate)
        return {
          commit: tokens => {
            committed.push(tokens)
            lease.commit(tokens)
          },
          release: () => lease.release(),
        }
      },
      startCooldown: duration => mem.budget.startCooldown(duration),
    }

    let nextResponse: JudgmentProviderResponse = jsonResponse(
      {},
      { headers: { 'x-request-id': 'req-401' }, status: 401 },
    )
    const evaluate = createJudgmentService({
      budget: trackingBudget,
      transport: async () => nextResponse,
    })

    assertUnavailable(await evaluate(createSampleRequest()), {
      code: 'unconfigured',
      ok: false,
      requestId: 'req-401',
      status: 'unconfigured',
    })

    nextResponse = jsonResponse(
      {},
      {
        headers: { 'retry-after': '3', 'x-request-id': 'req-403' },
        status: 403,
      },
    )
    assertUnavailable(await evaluate(createSampleRequest()), {
      code: 'refused',
      ok: false,
      requestId: 'req-403',
      retryAfterMs: 3000,
      status: 'refused',
    })

    nextResponse = jsonResponse({}, { status: 199 })
    assertUnavailable(await evaluate(createSampleRequest()), {
      code: 'provider_unavailable',
      ok: false,
      requestId: undefined,
      retryAfterMs: undefined,
      status: 'unavailable',
    })

    nextResponse = jsonResponse(
      {},
      { headers: { 'x-request-id': 'req-503' }, status: 503 },
    )
    assertUnavailable(await evaluate(createSampleRequest()), {
      code: 'provider_unavailable',
      ok: false,
      requestId: 'req-503',
      retryAfterMs: undefined,
      status: 'unavailable',
    })

    nextResponse = jsonResponse(
      {},
      {
        headers: { 'retry-after': '4', 'x-request-id': 'req-429' },
        status: 429,
      },
    )
    assertUnavailable(await evaluate(createSampleRequest()), {
      code: 'provider_unavailable',
      ok: false,
      requestId: 'req-429',
      retryAfterMs: 4000,
      status: 'cooldown',
    })
    assert.equal(mem.budget.remainingCooldownMs(), 4000)

    mem.setNow(1_700_000_010_000)
    nextResponse = jsonResponse({}, { status: 529 })
    assertUnavailable(await evaluate(createSampleRequest()), {
      code: 'provider_unavailable',
      ok: false,
      requestId: undefined,
      retryAfterMs: JUDGMENT_DEFAULT_COOLDOWN_MS,
      status: 'cooldown',
    })
    assert.equal(committed.length, 6)
  })

  it('rejects oversized, invalid-json, and overflowing-token provider responses', async () => {
    const oversizedResponse: JudgmentProviderResponse = {
      body: new Uint8Array(JUDGMENT_RESPONSE_LIMIT_BYTES + 1),
      headers: new Headers({ 'x-request-id': 'req-big' }),
      status: 200,
    }
    const oversizedService = createJudgmentService({
      budget: false,
      transport: async () => oversizedResponse,
    })
    await assert.rejects(
      oversizedService(createSampleRequest()),
      error =>
        error instanceof JudgmentError &&
        error.code === 'invalid_response' &&
        error.requestId === 'req-big',
    )

    const badJsonService = createJudgmentService({
      budget: false,
      transport: async () => ({
        body: new TextEncoder().encode('{bad json'),
        headers: new Headers(),
        status: 200,
      }),
    })
    await assert.rejects(
      badJsonService(createSampleRequest()),
      error =>
        error instanceof JudgmentError &&
        error.code === 'invalid_response' &&
        error.requestId === undefined,
    )

    const overflowService = createJudgmentService({
      budget: false,
      transport: async () =>
        jsonResponse(
          validSuccessPayload({
            inputTokens: Number.MAX_SAFE_INTEGER,
            outputTokens: 1,
          }),
        ),
    })
    await assert.rejects(
      overflowService(createSampleRequest()),
      error =>
        error instanceof JudgmentError && error.code === 'invalid_response',
    )
  })

  it('settles failed leases properly and maps transport errors', async () => {
    let releasedCount = 0
    let committedCount = 0
    const leaseStub: JudgmentBudgetLease = {
      commit: () => {
        committedCount += 1
      },
      release: () => {
        releasedCount += 1
      },
    }
    const stubBudget: JudgmentBudget = {
      remainingCooldownMs: () => undefined,
      reserve: () => leaseStub,
      startCooldown: duration => duration,
    }

    let transportImpl: JudgmentTransport = async () => {
      throw new JudgmentError('unconfigured', { dispatchStarted: false })
    }
    const evaluate = createJudgmentService({
      budget: stubBudget,
      transport: req => transportImpl(req),
    })

    assertUnavailable(await evaluate(createSampleRequest()), {
      code: 'unconfigured',
      ok: false,
      status: 'unconfigured',
    })
    assert.equal(releasedCount, 1)
    assert.equal(committedCount, 0)

    transportImpl = async () => {
      throw new JudgmentError('unconfigured', { dispatchStarted: true })
    }
    assertUnavailable(await evaluate(createSampleRequest()), {
      code: 'unconfigured',
      ok: false,
      status: 'unconfigured',
    })
    assert.equal(releasedCount, 1)
    assert.equal(committedCount, 1)

    transportImpl = async () => {
      throw new JudgmentError('invalid_response')
    }
    await assert.rejects(
      evaluate(createSampleRequest()),
      error =>
        error instanceof JudgmentError && error.code === 'invalid_response',
    )
    assert.equal(committedCount, 2)

    transportImpl = async () => {
      throw new Error('socket hangup')
    }
    assertUnavailable(await evaluate(createSampleRequest()), {
      code: 'provider_unavailable',
      ok: false,
      status: 'unavailable',
    })
    assert.equal(committedCount, 3)

    const noBudgetUnconfigured = createJudgmentService({
      budget: false,
      transport: async () => {
        throw new JudgmentError('unconfigured', { dispatchStarted: false })
      },
    })
    assertUnavailable(await noBudgetUnconfigured(createSampleRequest()), {
      code: 'unconfigured',
      ok: false,
      status: 'unconfigured',
    })
  })

  it('handles in-flight external aborts, synchronous aborts, and deadline timeouts', async t => {
    const controllerA = new AbortController()
    const evaluateA = createJudgmentService({
      budget: false,
      transport: () =>
        new Promise(() => {
          queueMicrotask(() => controllerA.abort(new Error('caller canceled')))
        }),
    })
    await assert.rejects(
      evaluateA(createSampleRequest(), { signal: controllerA.signal }),
      error => error instanceof JudgmentError && error.code === 'aborted',
    )

    const controllerB = new AbortController()
    const customAbortError = new JudgmentError('aborted')
    const evaluateB = createJudgmentService({
      budget: false,
      transport: () =>
        new Promise(() => {
          queueMicrotask(() => controllerB.abort(customAbortError))
        }),
    })
    await assert.rejects(
      evaluateB(createSampleRequest(), { signal: controllerB.signal }),
      error => error === customAbortError,
    )

    const controllerSync = new AbortController()
    const evaluateSync = createJudgmentService({
      budget: false,
      transport: () => {
        controllerSync.abort(new Error('aborted before await'))
        return new Promise(() => {})
      },
    })
    await assert.rejects(
      evaluateSync(createSampleRequest(), { signal: controllerSync.signal }),
      error => error instanceof JudgmentError && error.code === 'aborted',
    )

    t.mock.timers.enable({ apis: ['setTimeout'] })
    const evaluateTimeout = createJudgmentService({
      budget: false,
      transport: () => new Promise(() => {}),
    })
    const pendingTimeout = evaluateTimeout(createSampleRequest())
    t.mock.timers.tick(JUDGMENT_PROFILES['hook-v1'].deadlineMs)
    await assert.rejects(
      pendingTimeout,
      error => error instanceof JudgmentError && error.code === 'timed_out',
    )
  })
})
