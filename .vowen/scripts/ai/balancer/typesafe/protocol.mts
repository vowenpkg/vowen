import crypto from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { UsageEntry } from '../usage-ledger.mts'
import type { JudgmentBudget } from '../../typed-judgment/budget.mts'

import { assertJudgmentProvenance } from '../../typed-judgment/egress.mts'
import {
  JUDGMENT_MODEL,
  JUDGMENT_PROFILES,
} from '../../typed-judgment/policy.mts'
import {
  providerQuestionAsDomain,
  serializeJudgmentProviderRequest,
} from '../../typed-judgment/provider.mts'
import type {
  JudgmentProfileName,
  JudgmentProvenance,
} from '../../typed-judgment/types.mts'
import {
  assertJudgmentIdentifier,
  snapshotJudgmentQuestions,
  snapshotJudgmentState,
} from '../../typed-judgment/validation.mts'

export const TYPESAFE_PROVIDER = 'typesafe'
export const TYPESAFE_API_ORIGIN = 'https://api.typesafe.ai'
export const TYPESAFE_LOCAL_PREFIX = '/typesafe'
export const TYPESAFE_SYSTEM_ONE_PATH = '/v1/systemone'
export const TYPESAFE_MODELS_PATH = '/v1/models'
export const TYPESAFE_JUDGMENT_PREFIX = '/v1/judgments'
export const TYPESAFE_DEFAULT_MODEL = JUDGMENT_MODEL
export const TYPESAFE_DEFAULT_MAX_REQUEST_BYTES = 32 * 1024 * 1024
export const TYPESAFE_DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024
export const TYPESAFE_DEFAULT_TIMEOUT_MS = 10_000
export const TYPESAFE_DEFAULT_CREDENTIAL_TIMEOUT_MS = 5000

export interface TypeSafeDispatchOptions {
  readonly credentialTimeoutMs?: number | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly maxRequestBytes?: number | undefined
  readonly maxResponseBytes?: number | undefined
  readonly judgmentBudget?: JudgmentBudget | undefined
  readonly readApiKey?: (() => Promise<string | undefined>) | undefined
  readonly readClientCapability?:
    | (() => Promise<string | undefined>)
    | undefined
  readonly recordJudgmentUsage?: ((entry: UsageEntry) => void) | undefined
  readonly timeoutMs?: number | undefined
}

export interface TypeSafeRoute {
  readonly judgmentProfile?: JudgmentProfileName | undefined
  readonly judgmentProvenance?: JudgmentProvenance | undefined
  readonly method: 'GET' | 'POST'
  readonly upstreamPath: string
}

export class TypeSafeInputError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'TypeSafeInputError'
    this.status = status
  }
}

export class TypeSafeTimeoutError extends Error {
  constructor() {
    super('operation timed out')
    this.name = 'TypeSafeTimeoutError'
  }
}

export function canWriteTypeSafeResponse(response: ServerResponse): boolean {
  return !response.destroyed && !response.writableEnded
}

export function isTypeSafeRequestDisconnected(
  request: IncomingMessage,
  response: ServerResponse,
): boolean {
  return (
    request.aborted ||
    (request.destroyed && !request.complete) ||
    response.destroyed ||
    response.writableEnded
  )
}

export function sendTypeSafeError(
  response: ServerResponse,
  status: number,
  message: string,
  headers: Record<string, string> = {},
): void {
  if (!canWriteTypeSafeResponse(response)) {
    return
  }
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json',
    ...headers,
  })
  response.end(
    JSON.stringify({ error: { message, type: 'typesafe_proxy_error' } }),
  )
}

export function typeSafeUpstreamPath(pathname: string): string | undefined {
  if (pathname === `${TYPESAFE_LOCAL_PREFIX}${TYPESAFE_SYSTEM_ONE_PATH}`) {
    return TYPESAFE_SYSTEM_ONE_PATH
  }
  if (pathname === `${TYPESAFE_LOCAL_PREFIX}${TYPESAFE_MODELS_PATH}`) {
    return TYPESAFE_MODELS_PATH
  }
  if (
    pathname.startsWith(`${TYPESAFE_LOCAL_PREFIX}${TYPESAFE_JUDGMENT_PREFIX}/`)
  ) {
    return TYPESAFE_SYSTEM_ONE_PATH
  }
  return undefined
}

export function validateTypeSafeRequestBody(
  parsed: unknown,
  options?: { route?: TypeSafeRoute | undefined } | undefined,
): Record<string, unknown> {
  const configuration = { __proto__: null, ...options }
  const { route } = configuration

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new TypeSafeInputError(422, 'request body is not a JSON object')
  }
  const body = parsed as Record<string, unknown>
  if (!Object.hasOwn(body, 'state')) {
    throw new TypeSafeInputError(422, 'request body has no state')
  }
  const questions = body['questions']
  if (
    typeof questions !== 'object' ||
    questions === null ||
    Array.isArray(questions) ||
    Object.keys(questions).length === 0
  ) {
    throw new TypeSafeInputError(422, 'request body has no questions')
  }
  const model = body['model']
  if (
    model !== undefined &&
    (typeof model !== 'string' || model.length === 0)
  ) {
    throw new TypeSafeInputError(422, 'request model is invalid')
  }
  const normalized =
    model === undefined ? { ...body, model: TYPESAFE_DEFAULT_MODEL } : body
  if (route?.judgmentProfile === undefined) {
    return normalized
  }
  return validateTypedJudgmentBody(normalized, route.judgmentProfile)
}

function validateTypedJudgmentBody(
  normalized: Record<string, unknown>,
  profileName: JudgmentProfileName,
): Record<string, unknown> {
  const profile = JUDGMENT_PROFILES[profileName]
  const expected = ['model', 'questions', 'state']
  const actual = Object.keys(normalized).toSorted()
  if (
    actual.length !== expected.length ||
    actual.some((key, index) => key !== expected[index]) ||
    normalized['model'] !== JUDGMENT_MODEL
  ) {
    throw new TypeSafeInputError(422, 'typed judgment envelope is invalid')
  }
  try {
    const state = snapshotJudgmentState(normalized['state'])
    const wireQuestions = normalized['questions'] as Record<string, unknown>
    const questions = snapshotJudgmentQuestions(
      Object.fromEntries(
        Object.entries(wireQuestions).map(([key, question]) => {
          assertJudgmentIdentifier(key, 'question id')
          return [key, providerQuestionAsDomain(question)]
        }),
      ) as never,
      profile.maxQuestions,
    )
    normalized = JSON.parse(
      serializeJudgmentProviderRequest(state, questions),
    ) as Record<string, unknown>
  } catch {
    throw new TypeSafeInputError(422, 'typed judgment payload is invalid')
  }
  if (
    Buffer.byteLength(JSON.stringify(normalized['state'])) >
    profile.maxStateBytes
  ) {
    throw new TypeSafeInputError(
      413,
      'typed judgment state exceeds its profile',
    )
  }
  return normalized
}

function resolveJudgmentRoute(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  method: 'GET' | 'POST',
  upstreamPath: string,
): TypeSafeRoute | undefined {
  const profilePrefix = `${TYPESAFE_LOCAL_PREFIX}${TYPESAFE_JUDGMENT_PREFIX}/`
  if (!pathname.startsWith(profilePrefix)) {
    return { method, upstreamPath }
  }
  const profileName = pathname.slice(profilePrefix.length)
  const profile = JUDGMENT_PROFILES[profileName as JudgmentProfileName]
  const provenanceHeader = request.headers['x-vowen-judgment-provenance']
  const revisionHeader = request.headers['x-vowen-judgment-revision']
  if (
    profile === undefined ||
    typeof provenanceHeader !== 'string' ||
    typeof revisionHeader !== 'string'
  ) {
    sendTypeSafeError(
      response,
      422,
      'TypeSafe judgment rejected. Where: vowen judgment profile. Saw: missing or invalid metadata. Wanted: a versioned profile, provenance, and revision. Fix: use the vowen typed client.',
    )
    return undefined
  }
  try {
    assertJudgmentProvenance(provenanceHeader)
    assertJudgmentIdentifier(revisionHeader, 'revision')
  } catch {
    sendTypeSafeError(
      response,
      422,
      'TypeSafe judgment rejected. Where: vowen judgment metadata. Saw: unsupported data. Wanted: allowed provenance and revision. Fix: use the vowen typed client.',
    )
    return undefined
  }
  const expectedProvenance = profileName.slice(0, profileName.indexOf('-'))
  if (provenanceHeader !== expectedProvenance) {
    sendTypeSafeError(
      response,
      422,
      'TypeSafe judgment rejected. Where: vowen judgment provenance. Saw: a profile mismatch. Wanted: matching versioned provenance. Fix: use the matching profile.',
    )
    return undefined
  }
  return {
    judgmentProfile: profileName as JudgmentProfileName,
    judgmentProvenance: provenanceHeader,
    method,
    upstreamPath,
  }
}

export async function readTypeSafeRequest(
  request: IncomingMessage,
  maxBytes: number,
  options?: { route?: TypeSafeRoute | undefined } | undefined,
): Promise<Record<string, unknown>> {
  const configuration = { __proto__: null, ...options }
  const { route } = configuration

  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.length
    if (size > maxBytes) {
      request.resume()
      throw new TypeSafeInputError(
        413,
        'request body exceeds the balancer limit',
      )
    }
    chunks.push(bytes)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new TypeSafeInputError(400, 'request body is not valid JSON')
  }
  return validateTypeSafeRequestBody(parsed, { route: route })
}

export async function readTypeSafeResponse(
  response: Response,
  maxBytes: number,
): Promise<Buffer> {
  if (response.body === null) {
    return Buffer.alloc(0)
  }
  const chunks: Buffer[] = []
  let size = 0
  // A throw or break inside `for await` returns the iterator, which
  // cancels the stream — the reader.cancel() call it replaces.
  for await (const chunk of response.body) {
    const bytes = Buffer.from(chunk)
    size += bytes.length
    if (size > maxBytes) {
      throw new Error('upstream response exceeds the balancer limit')
    }
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

export function isLoopbackAddress(address: string | undefined): boolean {
  return (
    address === '::1' ||
    address === '::ffff:127.0.0.1' ||
    address === '127.0.0.1'
  )
}

export function isExactTypeSafeHost(request: IncomingMessage): boolean {
  const port = request.vowen.localPort
  const host = request.headers.host
  return (
    port !== undefined &&
    (host === `127.0.0.1:${port}` || host === `localhost:${port}`)
  )
}

export function hasUnsafeTypeSafeBrowserHeaders(
  request: IncomingMessage,
): boolean {
  return (
    request.headers.origin !== undefined ||
    request.headers['access-control-request-method'] !== undefined ||
    request.headers['access-control-request-headers'] !== undefined ||
    request.headers.forwarded !== undefined ||
    request.headers['x-forwarded-for'] !== undefined ||
    request.headers['x-forwarded-host'] !== undefined ||
    request.headers['x-forwarded-proto'] !== undefined ||
    request.headers['sec-fetch-site'] !== undefined
  )
}

export function validateTypeSafeRequestBoundary(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): boolean {
  if (!isLoopbackAddress(request.vowen.remoteAddress)) {
    sendTypeSafeError(
      response,
      403,
      'TypeSafe request rejected. Where: AI balancer listener. Saw: a non-loopback peer. Wanted: a local vowen client. Fix: use the loopback balancer endpoint.',
    )
    return false
  }
  if (!isExactTypeSafeHost(request)) {
    sendTypeSafeError(
      response,
      421,
      'TypeSafe request rejected. Where: Host header. Saw: an unexpected authority. Wanted: this loopback listener. Fix: use the balancer base URL without a proxy.',
    )
    return false
  }
  if (url.search.length > 0 || url.hash.length > 0) {
    sendTypeSafeError(
      response,
      404,
      'TypeSafe route not found. Where: AI balancer TypeSafe namespace. Saw: query or fragment data. Wanted: an exact documented path. Fix: remove URL parameters.',
    )
    return false
  }
  if (hasUnsafeTypeSafeBrowserHeaders(request)) {
    sendTypeSafeError(
      response,
      403,
      'TypeSafe request rejected. Where: request headers. Saw: browser or forwarding metadata. Wanted: a direct local SDK request. Fix: call the loopback endpoint from the vowen client.',
    )
    return false
  }
  return true
}

export function resolveTypeSafeRoute(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): TypeSafeRoute | undefined {
  const upstreamPath = typeSafeUpstreamPath(pathname)
  if (upstreamPath === undefined) {
    sendTypeSafeError(
      response,
      404,
      'TypeSafe route not found. Where: AI balancer TypeSafe namespace. Saw: an unknown path. Wanted: /typesafe/v1/systemone or /typesafe/v1/models. Fix: use the documented TypeSafe base URL.',
    )
    return undefined
  }
  const method = upstreamPath === TYPESAFE_SYSTEM_ONE_PATH ? 'POST' : 'GET'
  if (request.method !== method) {
    sendTypeSafeError(
      response,
      405,
      `TypeSafe method rejected. Where: ${pathname}. Saw: ${request.method ?? 'no method'}. Wanted: ${method}. Fix: use the official TypeSafe SDK or API method.`,
      { allow: method },
    )
    return undefined
  }
  if (
    request.headers['content-encoding'] !== undefined &&
    request.headers['content-encoding'] !== 'identity'
  ) {
    sendTypeSafeError(
      response,
      415,
      'TypeSafe encoding rejected. Where: request headers. Saw: a compressed body. Wanted: uncompressed JSON. Fix: remove Content-Encoding and retry.',
    )
    return undefined
  }
  if (
    method === 'POST' &&
    !String(request.headers['content-type'] ?? '')
      .toLowerCase()
      .startsWith('application/json')
  ) {
    sendTypeSafeError(
      response,
      415,
      'TypeSafe content type rejected. Where: request headers. Saw: a non-JSON request. Wanted: application/json. Fix: use the official TypeSafe SDK request format.',
    )
    return undefined
  }
  return resolveJudgmentRoute(request, response, pathname, method, upstreamPath)
}

export function isValidTypeSafeApiKey(
  apiKey: string | undefined,
): apiKey is string {
  if (apiKey === undefined || apiKey.length === 0 || apiKey.length > 16_384) {
    return false
  }
  for (const character of apiKey) {
    const codePoint = character.codePointAt(0) ?? 0
    if (codePoint <= 0x1f || codePoint === 0x7f) {
      return false
    }
  }
  return true
}

export function typeSafeUpstreamHeaders(
  apiKey: string,
  body: string | undefined,
): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/json',
    authorization: `Bearer ${apiKey}`,
  }
  if (body !== undefined) {
    headers['content-length'] = String(Buffer.byteLength(body))
    headers['content-type'] = 'application/json'
  }
  return headers
}

export function isTypeSafeJson(payload: Buffer): boolean {
  try {
    JSON.parse(payload.toString('utf8'))
    return true
  } catch {
    return false
  }
}

export function requestTypeSafeBearer(
  request: IncomingMessage,
): string | undefined {
  const authorization = request.headers.authorization
  if (
    authorization === undefined ||
    Array.isArray(authorization) ||
    !authorization.startsWith('Bearer ')
  ) {
    return undefined
  }
  const value = authorization.slice('Bearer '.length)
  return value.length > 0 && value.length <= 256 ? value : undefined
}

export function matchesTypeSafeCapability(
  received: string | undefined,
  expected: string | undefined,
): boolean {
  if (received === undefined || expected === undefined) {
    return false
  }
  const receivedDigest = Buffer.from(crypto.hash('sha256', received, 'hex'))
  const expectedDigest = Buffer.from(crypto.hash('sha256', expected, 'hex'))
  return crypto.timingSafeEqual(receivedDigest, expectedDigest)
}
