import { parseJudgmentResponse } from './answers.mts'
import { createJudgmentBudget } from './budget.mts'
import type { JudgmentBudget, JudgmentBudgetLease } from './budget.mts'
import { assertJudgmentEgress, assertJudgmentProvenance } from './egress.mts'
import { JudgmentError, sanitizeJudgmentRequestId } from './errors.mts'
import {
  JUDGMENT_DEFAULT_COOLDOWN_MS,
  JUDGMENT_PROFILES,
  JUDGMENT_RESPONSE_LIMIT_BYTES,
} from './policy.mts'
import { serializeJudgmentProviderRequest } from './provider.mts'
import { parseJudgmentRetryAfter } from './retry-policy.mts'
import type {
  JudgmentEvaluationOptions,
  JudgmentProfileName,
  JudgmentProviderResponse,
  JudgmentQuestions,
  JudgmentRequest,
  JudgmentResult,
  JudgmentTransport,
  JudgmentUnavailable,
} from './types.mts'
import {
  assertJudgmentIdentifier,
  snapshotJudgmentQuestions,
  snapshotJudgmentState,
} from './validation.mts'

export interface JudgmentServiceOptions {
  readonly budget?: JudgmentBudget | false | undefined
  readonly enabled?: boolean | undefined
  readonly transport?: JudgmentTransport | undefined
}

export interface JudgmentAdmission {
  readonly estimate: number
  readonly lease: JudgmentBudgetLease
}

function estimatedTokens(body: string): number {
  return Math.ceil(Buffer.byteLength(body) / 4)
}

export function admitJudgmentProviderBody(
  body: string,
  budget: JudgmentBudget,
): JudgmentAdmission {
  assertJudgmentEgress(body)
  const retryAfterMs = budget.remainingCooldownMs()
  if (retryAfterMs !== undefined) {
    throw new JudgmentError('provider_unavailable', { retryAfterMs })
  }
  const estimate = estimatedTokens(body)
  return {
    __proto__: null,
    estimate,
    lease: budget.reserve(estimate),
  } as unknown as JudgmentAdmission
}

export function applyJudgmentProviderCooldown(
  budget: JudgmentBudget | false,
  status: number,
  retryAfterMs: number | undefined,
): number | undefined {
  if (status !== 429 && status !== 529) {
    return retryAfterMs
  }
  const duration = retryAfterMs ?? JUDGMENT_DEFAULT_COOLDOWN_MS
  return budget === false ? duration : budget.startCooldown(duration)
}

function abortError(
  signal: AbortSignal,
  code: 'aborted' | 'timed_out',
): JudgmentError {
  const reason = signal.reason
  if (reason instanceof JudgmentError) {
    return reason
  }
  return new JudgmentError(code)
}

function withAbortSignal<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason)
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    operation.then(
      value => {
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
  })
}

function profileFor(value: string): {
  readonly deadlineMs: number
  readonly maxQuestions: number
  readonly maxStateBytes: number
} {
  const profile = JUDGMENT_PROFILES[value as JudgmentProfileName]
  if (profile === undefined) {
    throw new JudgmentError('invalid_request')
  }
  return profile
}

function unavailableResult(
  status: number,
  requestId: string | undefined,
  retryAfterMs: number | undefined,
) {
  if (status === 429 || status === 529) {
    return {
      __proto__: null,
      code: 'provider_unavailable' as const,
      ok: false as const,
      requestId,
      retryAfterMs,
      status: 'cooldown' as const,
    }
  }
  if (status === 401) {
    return {
      __proto__: null,
      code: 'unconfigured' as const,
      ok: false as const,
      requestId,
      status: 'unconfigured' as const,
    }
  }
  if (status >= 400 && status < 500) {
    return {
      __proto__: null,
      code: 'refused' as const,
      ok: false as const,
      requestId,
      retryAfterMs,
      status: 'refused' as const,
    }
  }
  return {
    __proto__: null,
    code: 'provider_unavailable' as const,
    ok: false as const,
    requestId,
    retryAfterMs,
    status: 'unavailable' as const,
  }
}

function invalidResponse(requestId: string | undefined): JudgmentError {
  return new JudgmentError(
    'invalid_response',
    requestId === undefined ? {} : { requestId },
  )
}

function prepareJudgment<Questions extends JudgmentQuestions>(
  request: JudgmentRequest<Questions>,
) {
  const profile = profileFor(request.profile)
  assertJudgmentProvenance(request.provenance)
  assertJudgmentIdentifier(request.revision, 'revision')
  const questions = snapshotJudgmentQuestions(
    request.questions,
    profile.maxQuestions,
  )
  const state = snapshotJudgmentState(request.state)
  if (Buffer.byteLength(JSON.stringify(state)) > profile.maxStateBytes) {
    throw new JudgmentError('invalid_request')
  }
  const body = serializeJudgmentProviderRequest(state, questions)
  assertJudgmentEgress(body)
  return {
    __proto__: null,
    body,
    profile,
    questions,
  }
}

function parseProviderSuccess<Questions extends JudgmentQuestions>(
  response: JudgmentProviderResponse,
  questions: Questions,
  requestId: string | undefined,
) {
  if (response.body.byteLength > JUDGMENT_RESPONSE_LIMIT_BYTES) {
    throw invalidResponse(requestId)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(response.body).toString('utf8'))
  } catch {
    throw invalidResponse(requestId)
  }
  return parseJudgmentResponse(parsed, questions, requestId)
}

async function dispatchJudgment<Questions extends JudgmentQuestions>(
  budget: JudgmentBudget | false,
  transport: JudgmentTransport,
  request: JudgmentRequest<Questions>,
  body: string,
  questions: Questions,
  lease: JudgmentBudgetLease,
  estimate: number,
  signal: AbortSignal,
): Promise<JudgmentResult<Questions>> {
  const response = await withAbortSignal(
    transport({
      body,
      profile: request.profile,
      provenance: request.provenance,
      revision: request.revision,
      signal,
    }),
    signal,
  )
  const requestId = sanitizeJudgmentRequestId(
    response.headers.get('x-request-id'),
  )
  if (response.status < 200 || response.status >= 300) {
    lease.commit(estimate)
    const retryAfterMs = parseJudgmentRetryAfter(
      response.headers.get('retry-after'),
    )
    const cooldownMs = applyJudgmentProviderCooldown(
      budget,
      response.status,
      retryAfterMs,
    )
    return unavailableResult(response.status, requestId, cooldownMs)
  }
  const result = parseProviderSuccess(response, questions, requestId)
  const actualTokens =
    result.receipt.usage.inputTokens + result.receipt.usage.outputTokens
  if (!Number.isSafeInteger(actualTokens)) {
    throw new JudgmentError('invalid_response')
  }
  lease.commit(actualTokens)
  return {
    __proto__: null,
    ...result,
    ok: true,
    receipt: Object.freeze({
      __proto__: null,
      ...result.receipt,
      usageStatus: 'reconciled' as const,
    }),
  } as unknown as JudgmentResult<Questions>
}

function settleFailedLease(
  lease: JudgmentBudgetLease,
  estimate: number,
  error: unknown,
): void {
  if (
    error instanceof JudgmentError &&
    error.code === 'unconfigured' &&
    error.dispatchStarted === false
  ) {
    lease.release()
  } else {
    lease.commit(estimate)
  }
}

function prepareJudgmentAdmission(
  body: string,
  budget: JudgmentBudget | false,
): JudgmentAdmission | JudgmentUnavailable {
  if (budget === false) {
    return {
      __proto__: null,
      estimate: estimatedTokens(body),
      lease: {
        __proto__: null,
        commit() {},
        release() {},
      } as unknown as JudgmentBudgetLease,
    } as unknown as JudgmentAdmission
  }
  try {
    return admitJudgmentProviderBody(body, budget)
  } catch (error) {
    if (
      error instanceof JudgmentError &&
      error.code === 'provider_unavailable' &&
      error.retryAfterMs !== undefined
    ) {
      return {
        __proto__: null,
        code: 'provider_unavailable',
        ok: false,
        retryAfterMs: error.retryAfterMs,
        status: 'cooldown',
      } as JudgmentUnavailable
    }
    throw error
  }
}

export function createJudgmentService(options: JudgmentServiceOptions = {}) {
  const config = { __proto__: null, ...options }
  const budget = config.budget ?? createJudgmentBudget()
  return async function evaluateJudgment<Questions extends JudgmentQuestions>(
    request: JudgmentRequest<Questions>,
    evaluation: JudgmentEvaluationOptions = {},
  ): Promise<JudgmentResult<Questions>> {
    if (config.enabled === false) {
      return {
        __proto__: null,
        code: 'disabled',
        ok: false,
        status: 'disabled',
      } as JudgmentResult<Questions>
    }
    if (config.transport === undefined) {
      return {
        __proto__: null,
        code: 'unconfigured',
        ok: false,
        status: 'unconfigured',
      } as JudgmentResult<Questions>
    }
    if (evaluation.signal?.aborted) {
      throw new JudgmentError('aborted')
    }
    const { body, profile, questions } = prepareJudgment(request)
    const admission = prepareJudgmentAdmission(body, budget)
    if (!('lease' in admission)) {
      return admission as JudgmentResult<Questions>
    }
    const { estimate, lease } = admission
    const controller = new AbortController()
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort(new JudgmentError('timed_out'))
    }, profile.deadlineMs)
    timeout.unref?.()
    const abort = () =>
      controller.abort(
        evaluation.signal?.reason ?? new JudgmentError('aborted'),
      )
    evaluation.signal?.addEventListener('abort', abort, { once: true })
    try {
      return await dispatchJudgment(
        budget,
        config.transport,
        request,
        body,
        questions,
        lease,
        estimate,
        controller.signal,
      )
    } catch (error) {
      settleFailedLease(lease, estimate, error)
      if (controller.signal.aborted) {
        throw abortError(controller.signal, timedOut ? 'timed_out' : 'aborted')
      }
      if (error instanceof JudgmentError) {
        if (error.code === 'unconfigured') {
          return {
            __proto__: null,
            code: 'unconfigured',
            ok: false,
            status: 'unconfigured',
          } as JudgmentResult<Questions>
        }
        throw error
      }
      return {
        __proto__: null,
        code: 'provider_unavailable',
        ok: false,
        status: 'unavailable',
      } as JudgmentResult<Questions>
    } finally {
      clearTimeout(timeout)
      evaluation.signal?.removeEventListener('abort', abort)
    }
  }
}

export type EvaluateJudgment = ReturnType<typeof createJudgmentService>
