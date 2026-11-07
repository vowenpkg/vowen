import type { IncomingMessage, ServerResponse } from 'node:http'

import { readCredential } from '../provider-credentials.mts'
import { createJudgmentBudget } from '../typed-judgment/budget.mts'
import type { JudgmentBudget } from '../typed-judgment/budget.mts'
import {
  JudgmentError,
  sanitizeJudgmentRequestId,
} from '../typed-judgment/errors.mts'
import {
  JUDGMENT_MODEL,
  JUDGMENT_RESPONSE_LIMIT_BYTES,
} from '../typed-judgment/policy.mts'
import { parseJudgmentRetryAfter } from '../typed-judgment/retry-policy.mts'
import type { JudgmentTransport } from '../typed-judgment/types.mts'
import {
  admitJudgmentProviderBody,
  applyJudgmentProviderCooldown,
} from '../typed-judgment/service.mts'
import type { JudgmentAdmission } from '../typed-judgment/service.mts'
import { readTypeSafeLoopbackCapability } from './loopback-auth.mts'
import { recordUsage } from './usage-ledger.mts'
import {
  canWriteTypeSafeResponse,
  isTypeSafeJson,
  isTypeSafeRequestDisconnected,
  isValidTypeSafeApiKey,
  matchesTypeSafeCapability,
  readTypeSafeRequest,
  readTypeSafeResponse,
  requestTypeSafeBearer,
  resolveTypeSafeRoute,
  sendTypeSafeError,
  TYPESAFE_API_ORIGIN,
  TYPESAFE_DEFAULT_CREDENTIAL_TIMEOUT_MS,
  TYPESAFE_DEFAULT_MAX_REQUEST_BYTES,
  TYPESAFE_DEFAULT_MAX_RESPONSE_BYTES,
  TYPESAFE_DEFAULT_TIMEOUT_MS,
  TYPESAFE_LOCAL_PREFIX,
  TypeSafeInputError,
  TypeSafeTimeoutError,
  typeSafeUpstreamHeaders,
  validateTypeSafeRequestBoundary,
} from './typesafe-protocol.mts'
import type {
  TypeSafeDispatchOptions,
  TypeSafeRoute,
} from './typesafe-protocol.mts'
export * from './typesafe-protocol.mts'

export function createTypeSafeJudgmentTransport(
  options: Pick<
    TypeSafeDispatchOptions,
    'credentialTimeoutMs' | 'fetch' | 'readApiKey' | 'recordJudgmentUsage'
  > = {},
): JudgmentTransport {
  return async request => {
    const apiKey = await withTypeSafeDeadline(
      (options.readApiKey ?? (() => readCredential('typesafeApiKey')))(),
      options.credentialTimeoutMs ?? TYPESAFE_DEFAULT_CREDENTIAL_TIMEOUT_MS,
      request.signal,
    )
    if (!isValidTypeSafeApiKey(apiKey)) {
      throw new JudgmentError('unconfigured', { dispatchStarted: false })
    }
    const response = await (options.fetch ?? globalThis.fetch)(
      `${TYPESAFE_API_ORIGIN}/v1/systemone`,
      {
        body: request.body,
        cache: 'no-store',
        headers: typeSafeUpstreamHeaders(apiKey, request.body),
        method: 'POST',
        redirect: 'error',
        signal: request.signal,
      },
    )
    const body = response.ok
      ? await readTypeSafeResponse(response, JUDGMENT_RESPONSE_LIMIT_BYTES)
      : await cancelTypeSafeErrorBody(response)
    recordTypeSafeJudgmentUsage(body, options.recordJudgmentUsage)
    return {
      __proto__: null,
      body,
      headers: response.headers,
      status: response.status,
    }
  }
}

async function cancelTypeSafeErrorBody(response: Response): Promise<Buffer> {
  await response.body?.cancel()
  return Buffer.alloc(0)
}

function recordTypeSafeJudgmentUsage(
  payload: Uint8Array,
  recorder: TypeSafeDispatchOptions['recordJudgmentUsage'],
): void {
  let parsed: Record<string, unknown> | undefined
  try {
    const value: unknown = JSON.parse(Buffer.from(payload).toString('utf8'))
    parsed =
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined
  } catch {
    return
  }
  if (parsed === undefined || strictTypeSafeUsageTokens(parsed) === undefined) {
    return
  }
  const usage = parsed['usage'] as Record<string, number>
  const record = recorder ?? recordUsage
  record({
    at: new Date().toISOString(),
    attribution: 'typed-judgment-v1',
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    credential: 'keel',
    inputTokens: usage['input_tokens']!,
    outputTokens: usage['output_tokens']!,
    provider: 'typesafe',
    wireModel: JUDGMENT_MODEL,
  })
}

export async function withTypeSafeDeadline<T>(
  operation: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal | undefined,
): Promise<T> {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('aborted', 'AbortError')
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false
    function finish(callback: () => void) {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
      callback()
    }
    function abort() {
      finish(() =>
        reject(signal?.reason ?? new DOMException('aborted', 'AbortError')),
      )
    }
    const timeout = setTimeout(
      () => finish(() => reject(new TypeSafeTimeoutError())),
      timeoutMs,
    )
    timeout.unref?.()
    signal?.addEventListener('abort', abort, { once: true })
    operation.then(
      value => finish(() => resolve(value)),
      error => finish(() => reject(error)),
    )
  })
}

export async function authenticateTypeSafeRequest(
  request: IncomingMessage,
  response: ServerResponse,
  signal: AbortSignal,
  config: TypeSafeDispatchOptions,
): Promise<boolean> {
  const readClientCapability =
    config.readClientCapability ?? readTypeSafeLoopbackCapability
  let expected: string | undefined
  try {
    expected = await withTypeSafeDeadline(
      readClientCapability(),
      config.credentialTimeoutMs ?? TYPESAFE_DEFAULT_CREDENTIAL_TIMEOUT_MS,
      signal,
    )
  } catch (error) {
    if (!signal.aborted) {
      sendTypeSafeError(
        response,
        error instanceof TypeSafeTimeoutError ? 504 : 503,
        'TypeSafe request authentication failed. Where: AI balancer loopback capability. Saw: an unavailable local credential. Wanted: a bounded credential read. Fix: rerun TypeSafe login and refresh the balancer.',
      )
    }
    return false
  }
  if (!matchesTypeSafeCapability(requestTypeSafeBearer(request), expected)) {
    sendTypeSafeError(
      response,
      401,
      'TypeSafe request rejected. Where: AI balancer loopback authentication. Saw: a missing or invalid capability. Wanted: the current keel-issued capability. Fix: launch the client through the keel script.',
      { 'www-authenticate': 'Bearer' },
    )
    return false
  }
  return true
}

export async function serializeTypeSafeBody(
  request: IncomingMessage,
  response: ServerResponse,
  route: TypeSafeRoute,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (route.method !== 'POST') {
    return undefined
  }
  try {
    return JSON.stringify(
      await readTypeSafeRequest(request, maxBytes, { route: route }),
    )
  } catch (error) {
    if (signal.aborted) {
      return undefined
    }
    const status = error instanceof TypeSafeInputError ? error.status : 400
    const detail =
      error instanceof TypeSafeInputError
        ? error.message
        : 'request body failed'
    sendTypeSafeError(
      response,
      status,
      `TypeSafe request rejected. Where: request body. Saw: ${detail}. Wanted: valid System One state and questions. Fix: follow the TypeSafe v1 request schema.`,
    )
    return undefined
  }
}

export async function relayTypeSafeRequest(
  response: ServerResponse,
  route: TypeSafeRoute,
  body: string | undefined,
  apiKey: string,
  controller: AbortController,
  config: TypeSafeDispatchOptions & {
    admission?: JudgmentAdmission | undefined
  },
): Promise<void> {
  const configuration = { __proto__: null, ...config }
  const { admission } = configuration

  let upstream: Response
  let payload: Buffer
  let retryAfterMs: number | undefined
  try {
    const fetchImpl = config.fetch ?? globalThis.fetch
    const result = await withTypeSafeDeadline(
      (async () => {
        const next = await fetchImpl(
          `${TYPESAFE_API_ORIGIN}${route.upstreamPath}`,
          {
            cache: 'no-store',
            ...(body === undefined ? {} : { body }),
            headers: typeSafeUpstreamHeaders(apiKey, body),
            method: route.method,
            redirect: 'error',
            signal: controller.signal,
          },
        )
        const nextRetryAfterMs = applyJudgmentProviderCooldown(
          config.judgmentBudget ?? createJudgmentBudget(),
          next.status,
          parseJudgmentRetryAfter(next.headers.get('retry-after')),
        )
        if (!next.ok) {
          await next.body?.cancel()
          return {
            __proto__: null,
            bytes: Buffer.alloc(0),
            next,
            retryAfterMs: nextRetryAfterMs,
          }
        }
        return {
          __proto__: null,
          bytes: await readTypeSafeResponse(
            next,
            config.maxResponseBytes ?? TYPESAFE_DEFAULT_MAX_RESPONSE_BYTES,
          ),
          next,
          retryAfterMs: nextRetryAfterMs,
        }
      })(),
      config.timeoutMs ?? TYPESAFE_DEFAULT_TIMEOUT_MS,
      controller.signal,
    )
    upstream = result.next
    payload = result.bytes
    retryAfterMs = result.retryAfterMs
  } catch (error) {
    commitTypeSafeAdmissionEstimate(admission)
    if (!controller.signal.aborted) {
      sendTypeSafeError(
        response,
        error instanceof TypeSafeTimeoutError ? 504 : 502,
        'TypeSafe request failed. Where: api.typesafe.ai. Saw: an unavailable or invalid upstream response. Wanted: a bounded JSON response. Fix: check provider availability and retry.',
      )
    }
    if (error instanceof TypeSafeTimeoutError) {
      controller.abort(error)
    }
    return
  }
  settleTypeSafeAdmission(admission, payload)
  if (!upstream.ok) {
    sendTypeSafeError(
      response,
      upstream.status,
      'TypeSafe provider rejected the request. Where: api.typesafe.ai. Saw: a redacted upstream error. Wanted: an accepted bounded request. Fix: check provider status and credentials, then retry.',
      typeSafeRetryHeaders(retryAfterMs),
    )
    return
  }
  const contentType = upstream.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('application/json')) {
    sendTypeSafeError(
      response,
      502,
      'TypeSafe response rejected. Where: api.typesafe.ai. Saw: a non-JSON response. Wanted: application/json. Fix: retry after the provider recovers.',
    )
    return
  }
  if (!isTypeSafeJson(payload)) {
    sendTypeSafeError(
      response,
      502,
      'TypeSafe response rejected. Where: api.typesafe.ai. Saw: invalid JSON. Wanted: a valid JSON response. Fix: retry after the provider recovers.',
    )
    return
  }
  if (!canWriteTypeSafeResponse(response)) {
    return
  }
  if (route.judgmentProfile !== undefined) {
    recordTypeSafeJudgmentUsage(payload, config.recordJudgmentUsage)
  }
  response.writeHead(upstream.status, {
    'cache-control': 'no-store',
    'content-length': String(payload.length),
    'content-type': 'application/json',
    ...(sanitizeJudgmentRequestId(upstream.headers.get('x-request-id')) ===
    undefined
      ? {}
      : {
          'x-request-id': sanitizeJudgmentRequestId(
            upstream.headers.get('x-request-id'),
          )!,
        }),
  })
  response.end(payload)
}

function commitTypeSafeAdmissionEstimate(
  admission: JudgmentAdmission | undefined,
): void {
  if (admission !== undefined) {
    admission.lease.commit(admission.estimate)
  }
}

function typeSafeRetryHeaders(
  retryAfterMs: number | undefined,
): Record<string, string> {
  return retryAfterMs === undefined
    ? {}
    : { 'retry-after': String(Math.ceil(retryAfterMs / 1000)) }
}

function settleTypeSafeAdmission(
  admission: JudgmentAdmission | undefined,
  payload: Uint8Array,
): void {
  if (admission === undefined) {
    return
  }
  let actualTokens: number | undefined
  try {
    const parsed = JSON.parse(Buffer.from(payload).toString('utf8')) as Record<
      string,
      unknown
    >
    actualTokens = strictTypeSafeUsageTokens(parsed)
  } catch {}
  admission.lease.commit(actualTokens ?? admission.estimate)
}

function strictTypeSafeUsageTokens(
  parsed: Record<string, unknown>,
): number | undefined {
  const usage = parsed['usage']
  if (usage === null || typeof usage !== 'object' || Array.isArray(usage)) {
    return undefined
  }
  const inputTokens = (usage as Record<string, unknown>)['input_tokens']
  const outputTokens = (usage as Record<string, unknown>)['output_tokens']
  if (
    typeof inputTokens !== 'number' ||
    !Number.isSafeInteger(inputTokens) ||
    inputTokens < 0 ||
    typeof outputTokens !== 'number' ||
    !Number.isSafeInteger(outputTokens) ||
    outputTokens < 0 ||
    !Number.isSafeInteger(inputTokens + outputTokens)
  ) {
    return undefined
  }
  return inputTokens + outputTokens
}

function admitTypeSafeJudgment(
  response: ServerResponse,
  route: TypeSafeRoute,
  body: string | undefined,
  budget: JudgmentBudget,
): JudgmentAdmission | undefined | false {
  if (route.judgmentProfile === undefined || body === undefined) {
    return undefined
  }
  try {
    return admitJudgmentProviderBody(body, budget)
  } catch (error) {
    if (!(error instanceof JudgmentError)) {
      throw error
    }
    const cooldown =
      error.code === 'provider_unavailable' && error.retryAfterMs !== undefined
    sendTypeSafeError(
      response,
      cooldown || error.code === 'budget_exhausted' ? 429 : 422,
      'TypeSafe judgment rejected. Where: typed admission. Saw: an unsafe or unavailable request. Wanted: scanned payload and available shared budget. Fix: revise the payload or retry after admission recovers.',
      cooldown
        ? { 'retry-after': String(Math.ceil(error.retryAfterMs! / 1000)) }
        : {},
    )
    return false
  }
}

function typeSafeJudgmentBudget(
  config: TypeSafeDispatchOptions,
): JudgmentBudget {
  return config.judgmentBudget ?? createJudgmentBudget()
}

function stopAfterTypeSafeAdmission(
  admission: JudgmentAdmission | undefined,
  request: IncomingMessage,
  response: ServerResponse,
  controller: AbortController,
): boolean {
  if (!shouldStopTypeSafeRequest(request, response, controller)) {
    return false
  }
  admission?.lease.release()
  return true
}

function readyTypeSafeCredential(
  apiKey: string | undefined,
  admission: JudgmentAdmission | undefined,
  request: IncomingMessage,
  response: ServerResponse,
  controller: AbortController,
): string | undefined {
  if (
    apiKey !== undefined &&
    !shouldStopTypeSafeRequest(request, response, controller)
  ) {
    return apiKey
  }
  admission?.lease.release()
  return undefined
}

export async function readTypeSafeApiKey(
  response: ServerResponse,
  signal: AbortSignal,
  config: TypeSafeDispatchOptions,
): Promise<string | undefined> {
  const readApiKey =
    config.readApiKey ?? (() => readCredential('typesafeApiKey'))
  let apiKey: string | undefined
  try {
    apiKey = await withTypeSafeDeadline(
      readApiKey(),
      config.credentialTimeoutMs ?? TYPESAFE_DEFAULT_CREDENTIAL_TIMEOUT_MS,
      signal,
    )
  } catch (error) {
    if (!signal.aborted) {
      sendTypeSafeError(
        response,
        error instanceof TypeSafeTimeoutError ? 504 : 502,
        'TypeSafe credential failed. Where: AI balancer credential store. Saw: an unavailable bounded read. Wanted: a readable TypeSafe API key. Fix: run pnpm run ai-balancer:auth typesafe.',
      )
    }
    return undefined
  }
  if (!isValidTypeSafeApiKey(apiKey)) {
    sendTypeSafeError(
      response,
      401,
      'TypeSafe credential rejected. Where: AI balancer credential store. Saw: no valid TypeSafe API key. Wanted: TYPESAFE_API_KEY or its keychain slot. Fix: run pnpm run ai-balancer:auth typesafe.',
    )
    return undefined
  }
  return apiKey
}

export async function dispatchTypeSafeRequest(
  request: IncomingMessage,
  response: ServerResponse,
  options: TypeSafeDispatchOptions = {},
): Promise<boolean> {
  const config = { __proto__: null, ...options }
  const url = new URL(request.url ?? '/', 'http://localhost')
  if (
    url.pathname !== TYPESAFE_LOCAL_PREFIX &&
    !url.pathname.startsWith(`${TYPESAFE_LOCAL_PREFIX}/`)
  ) {
    return false
  }
  const controller = new AbortController()
  const abortUpstream = () => controller.abort()
  request.once('aborted', abortUpstream)
  response.once('close', abortUpstream)
  try {
    if (isTypeSafeRequestDisconnected(request, response)) {
      controller.abort()
      return true
    }
    if (!validateTypeSafeRequestBoundary(request, response, url)) {
      return true
    }
    if (
      !(await authenticateTypeSafeRequest(
        request,
        response,
        controller.signal,
        config,
      ))
    ) {
      return true
    }
    const route = resolveTypeSafeRoute(request, response, url.pathname)
    if (
      route === undefined ||
      shouldStopTypeSafeRequest(request, response, controller)
    ) {
      return true
    }
    const body = await serializeTypeSafeBody(
      request,
      response,
      route,
      config.maxRequestBytes ?? TYPESAFE_DEFAULT_MAX_REQUEST_BYTES,
      controller.signal,
    )
    if (shouldStopTypeSafeRequest(request, response, controller)) {
      return true
    }
    const judgmentBudget = typeSafeJudgmentBudget(config)
    const admission = admitTypeSafeJudgment(
      response,
      route,
      body,
      judgmentBudget,
    )
    if (admission === false) {
      return true
    }
    if (stopAfterTypeSafeAdmission(admission, request, response, controller)) {
      return true
    }
    const apiKey = await readTypeSafeApiKey(response, controller.signal, config)
    const readyApiKey = readyTypeSafeCredential(
      apiKey,
      admission,
      request,
      response,
      controller,
    )
    if (readyApiKey === undefined) {
      return true
    }
    await relayTypeSafeRequest(response, route, body, readyApiKey, controller, {
      ...config,
      admission: admission,
    })
    return true
  } finally {
    request.off('aborted', abortUpstream)
    response.off('close', abortUpstream)
  }
}

export function shouldStopTypeSafeRequest(
  request: IncomingMessage,
  response: ServerResponse,
  controller: AbortController,
): boolean {
  return (
    controller.signal.aborted ||
    isTypeSafeRequestDisconnected(request, response)
  )
}
