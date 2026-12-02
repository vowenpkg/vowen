import assert from 'node:assert/strict'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'

import {
  canWriteTypeSafeResponse,
  hasUnsafeTypeSafeBrowserHeaders,
  isExactTypeSafeHost,
  isLoopbackAddress,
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
  TYPESAFE_DEFAULT_MODEL,
  TYPESAFE_DEFAULT_TIMEOUT_MS,
  TYPESAFE_JUDGMENT_PREFIX,
  TYPESAFE_LOCAL_PREFIX,
  TYPESAFE_MODELS_PATH,
  TYPESAFE_PROVIDER,
  TYPESAFE_SYSTEM_ONE_PATH,
  TypeSafeInputError,
  TypeSafeTimeoutError,
  typeSafeUpstreamHeaders,
  typeSafeUpstreamPath,
  validateTypeSafeRequestBody,
  validateTypeSafeRequestBoundary,
} from '../../../../../../.vowen/scripts/ai/balancer/typesafe/protocol.mts'
import { JUDGMENT_MODEL } from '../../../../../../.vowen/scripts/ai/typed-judgment/policy.mts'

interface MockResponseState {
  body: string
  destroyed: boolean
  headers: Record<string, string>
  status: number | undefined
  writableEnded: boolean
  writeHeadCalls: number
}

function makeResponse(
  overrides?: Partial<Pick<MockResponseState, 'destroyed' | 'writableEnded'>>,
): { response: ServerResponse; state: MockResponseState } {
  const state: MockResponseState = {
    body: '',
    destroyed: overrides?.destroyed ?? false,
    headers: {},
    status: undefined,
    writableEnded: overrides?.writableEnded ?? false,
    writeHeadCalls: 0,
  }
  const response = {
    get destroyed() {
      return state.destroyed
    },
    get writableEnded() {
      return state.writableEnded
    },
    writeHead(status: number, headers: Record<string, string>) {
      state.writeHeadCalls += 1
      state.status = status
      state.headers = headers
      return this
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        state.body += chunk.toString()
      }
      state.writableEnded = true
      return this
    },
  } as unknown as ServerResponse
  return { response, state }
}

function makeRequest(options?: {
  aborted?: boolean
  chunks?: Array<Buffer | string>
  complete?: boolean
  destroyed?: boolean
  headers?: Record<string, string | string[] | undefined>
  localPort?: number | undefined
  method?: string | undefined
  remoteAddress?: string | undefined
}): IncomingMessage {
  const chunks = options?.chunks ?? []
  const req = Readable.from(chunks) as unknown as IncomingMessage & {
    aborted: boolean
    complete: boolean
    resumeCalls: number
  }
  req.headers = options?.headers ?? {}
  req.method = options?.method
  req.vowen = {
    localPort: options?.localPort,
    remoteAddress: options?.remoteAddress,
  }
  Object.defineProperty(req, 'aborted', {
    configurable: true,
    value: options?.aborted ?? false,
  })
  Object.defineProperty(req, 'complete', {
    configurable: true,
    value: options?.complete ?? true,
  })
  if (options?.destroyed !== undefined) {
    Object.defineProperty(req, 'destroyed', {
      configurable: true,
      value: options.destroyed,
    })
  }
  return req
}

describe('typesafe-protocol', () => {
  it('exposes expected constants and error classes', () => {
    assert.equal(TYPESAFE_PROVIDER, 'typesafe')
    assert.equal(TYPESAFE_API_ORIGIN, 'https://api.typesafe.ai')
    assert.equal(TYPESAFE_LOCAL_PREFIX, '/typesafe')
    assert.equal(TYPESAFE_SYSTEM_ONE_PATH, '/v1/systemone')
    assert.equal(TYPESAFE_MODELS_PATH, '/v1/models')
    assert.equal(TYPESAFE_JUDGMENT_PREFIX, '/v1/judgments')
    assert.equal(TYPESAFE_DEFAULT_MODEL, JUDGMENT_MODEL)
    assert.equal(TYPESAFE_DEFAULT_MAX_REQUEST_BYTES, 32 * 1024 * 1024)
    assert.equal(TYPESAFE_DEFAULT_MAX_RESPONSE_BYTES, 8 * 1024 * 1024)
    assert.equal(TYPESAFE_DEFAULT_TIMEOUT_MS, 10_000)
    assert.equal(TYPESAFE_DEFAULT_CREDENTIAL_TIMEOUT_MS, 5000)

    const inputErr = new TypeSafeInputError(422, 'bad input')
    assert.equal(inputErr.name, 'TypeSafeInputError')
    assert.equal(inputErr.status, 422)
    assert.equal(inputErr.message, 'bad input')

    const timeoutErr = new TypeSafeTimeoutError()
    assert.equal(timeoutErr.name, 'TypeSafeTimeoutError')
    assert.equal(timeoutErr.message, 'operation timed out')
  })

  it('tracks response writability, request disconnection, and sendTypeSafeError', () => {
    const active = makeResponse()
    assert.equal(canWriteTypeSafeResponse(active.response), true)
    sendTypeSafeError(active.response, 403, 'forbidden', { 'x-extra': '1' })
    assert.equal(active.state.status, 403)
    assert.deepEqual(active.state.headers, {
      'cache-control': 'no-store',
      'content-type': 'application/json',
      'x-extra': '1',
    })
    assert.deepEqual(JSON.parse(active.state.body), {
      error: { message: 'forbidden', type: 'typesafe_proxy_error' },
    })
    assert.equal(canWriteTypeSafeResponse(active.response), false)

    // Subsequent sendTypeSafeError is a no-op once writableEnded is true
    sendTypeSafeError(active.response, 500, 'ignored')
    assert.equal(active.state.writeHeadCalls, 1)

    const destroyed = makeResponse({ destroyed: true })
    assert.equal(canWriteTypeSafeResponse(destroyed.response), false)
    sendTypeSafeError(destroyed.response, 500, 'ignored')
    assert.equal(destroyed.state.writeHeadCalls, 0)

    const okRes = makeResponse().response
    assert.equal(
      isTypeSafeRequestDisconnected(makeRequest({ aborted: true }), okRes),
      true,
    )
    assert.equal(
      isTypeSafeRequestDisconnected(
        makeRequest({ destroyed: true, complete: false }),
        okRes,
      ),
      true,
    )
    assert.equal(
      isTypeSafeRequestDisconnected(
        makeRequest({ destroyed: true, complete: true }),
        okRes,
      ),
      false,
    )
    assert.equal(
      isTypeSafeRequestDisconnected(
        makeRequest(),
        makeResponse({ destroyed: true }).response,
      ),
      true,
    )
    assert.equal(
      isTypeSafeRequestDisconnected(
        makeRequest(),
        makeResponse({ writableEnded: true }).response,
      ),
      true,
    )
    assert.equal(isTypeSafeRequestDisconnected(makeRequest(), okRes), false)
  })

  it('maps typeSafeUpstreamPath for supported and unknown routes', () => {
    assert.equal(
      typeSafeUpstreamPath('/typesafe/v1/systemone'),
      '/v1/systemone',
    )
    assert.equal(typeSafeUpstreamPath('/typesafe/v1/models'), '/v1/models')
    assert.equal(
      typeSafeUpstreamPath('/typesafe/v1/judgments/hook-v1'),
      '/v1/systemone',
    )
    assert.equal(typeSafeUpstreamPath('/typesafe/v1/unknown'), undefined)
    assert.equal(typeSafeUpstreamPath('/v1/systemone'), undefined)
  })

  it('validates generic and typed-judgment request bodies', () => {
    assert.throws(
      () => validateTypeSafeRequestBody(null),
      (err: unknown) =>
        err instanceof TypeSafeInputError &&
        err.status === 422 &&
        err.message === 'request body is not a JSON object',
    )
    assert.throws(
      () => validateTypeSafeRequestBody([]),
      (err: unknown) => err instanceof TypeSafeInputError && err.status === 422,
    )
    assert.throws(
      () => validateTypeSafeRequestBody({ questions: { q1: {} } }),
      (err: unknown) =>
        err instanceof TypeSafeInputError &&
        err.message === 'request body has no state',
    )
    assert.throws(
      () => validateTypeSafeRequestBody({ state: {}, questions: {} }),
      (err: unknown) =>
        err instanceof TypeSafeInputError &&
        err.message === 'request body has no questions',
    )
    assert.throws(
      () => validateTypeSafeRequestBody({ state: {}, questions: [] }),
      (err: unknown) =>
        err instanceof TypeSafeInputError &&
        err.message === 'request body has no questions',
    )
    assert.throws(
      () =>
        validateTypeSafeRequestBody({
          state: {},
          questions: { q1: {} },
          model: '',
        }),
      (err: unknown) =>
        err instanceof TypeSafeInputError &&
        err.message === 'request model is invalid',
    )
    assert.throws(
      () =>
        validateTypeSafeRequestBody({
          state: {},
          questions: { q1: {} },
          model: 123,
        }),
      (err: unknown) =>
        err instanceof TypeSafeInputError &&
        err.message === 'request model is invalid',
    )

    assert.deepEqual(
      validateTypeSafeRequestBody({
        state: { ok: true },
        questions: { q1: {} },
      }),
      {
        state: { ok: true },
        questions: { q1: {} },
        model: TYPESAFE_DEFAULT_MODEL,
      },
    )
    assert.deepEqual(
      validateTypeSafeRequestBody({
        state: { ok: true },
        questions: { q1: {} },
        model: 'custom-model',
      }),
      {
        state: { ok: true },
        questions: { q1: {} },
        model: 'custom-model',
      },
    )

    const judgmentRoute = {
      judgmentProfile: 'hook-v1' as const,
      judgmentProvenance: 'hook' as const,
      method: 'POST' as const,
      upstreamPath: '/v1/systemone',
    }

    assert.throws(
      () =>
        validateTypeSafeRequestBody(
          {
            extra: 1,
            model: JUDGMENT_MODEL,
            questions: { q_one: { instructions: 'Check', type: 'noul' } },
            state: { ok: true },
          },
          { route: judgmentRoute },
        ),
      (err: unknown) =>
        err instanceof TypeSafeInputError &&
        err.status === 422 &&
        err.message === 'typed judgment envelope is invalid',
    )

    assert.throws(
      () =>
        validateTypeSafeRequestBody(
          {
            model: 'wrong-model',
            questions: { q_one: { instructions: 'Check', type: 'noul' } },
            state: { ok: true },
          },
          { route: judgmentRoute },
        ),
      (err: unknown) =>
        err instanceof TypeSafeInputError &&
        err.message === 'typed judgment envelope is invalid',
    )

    assert.throws(
      () =>
        validateTypeSafeRequestBody(
          {
            model: JUDGMENT_MODEL,
            questions: { BAD_ID: { instructions: 'Check', type: 'noul' } },
            state: { ok: true },
          },
          { route: judgmentRoute },
        ),
      (err: unknown) =>
        err instanceof TypeSafeInputError &&
        err.status === 422 &&
        err.message === 'typed judgment payload is invalid',
    )

    assert.throws(
      () =>
        validateTypeSafeRequestBody(
          {
            model: JUDGMENT_MODEL,
            questions: { q_one: { instructions: 'Check', type: 'noul' } },
            state: { big: 'x'.repeat(20 * 1024) },
          },
          { route: judgmentRoute },
        ),
      (err: unknown) =>
        err instanceof TypeSafeInputError &&
        err.status === 413 &&
        err.message === 'typed judgment state exceeds its profile',
    )

    const validJudgment = validateTypeSafeRequestBody(
      {
        questions: {
          q_one: {
            instructions: 'Is this safe?',
            type: 'noul',
          },
          q_two: {
            criteria: { no: 'Unsafe', yes: 'Safe' },
            instructions: 'Pick one',
            type: 'choice',
          },
        },
        state: { flag: true },
      },
      { route: judgmentRoute },
    )
    assert.equal(validJudgment['model'], JUDGMENT_MODEL)
    assert.deepEqual(validJudgment['state'], { flag: true })
  })

  it('reads request and response streams and enforces byte limits', async () => {
    const validReq = makeRequest({
      chunks: [Buffer.from('{"state":{"a":1},'), '"questions":{"q":{}}}'],
    })
    assert.deepEqual(await readTypeSafeRequest(validReq, 1024), {
      state: { a: 1 },
      questions: { q: {} },
      model: TYPESAFE_DEFAULT_MODEL,
    })

    const oversizedReq = makeRequest({
      chunks: [Buffer.from('123456')],
    })
    let resumed = false
    oversizedReq.resume = () => {
      resumed = true
      return oversizedReq
    }
    await assert.rejects(
      readTypeSafeRequest(oversizedReq, 5),
      (err: unknown) =>
        err instanceof TypeSafeInputError &&
        err.status === 413 &&
        err.message === 'request body exceeds the balancer limit',
    )
    assert.equal(resumed, true)

    const badJsonReq = makeRequest({ chunks: [Buffer.from('{not-json')] })
    await assert.rejects(
      readTypeSafeRequest(badJsonReq, 1024),
      (err: unknown) =>
        err instanceof TypeSafeInputError &&
        err.status === 400 &&
        err.message === 'request body is not valid JSON',
    )

    assert.deepEqual(
      await readTypeSafeResponse(new Response(null), 100),
      Buffer.alloc(0),
    )

    const okResponse = new Response('hello world')
    assert.equal(
      (await readTypeSafeResponse(okResponse, 100)).toString('utf8'),
      'hello world',
    )

    const bigResponse = new Response('0123456789')
    await assert.rejects(
      readTypeSafeResponse(bigResponse, 5),
      /upstream response exceeds the balancer limit/,
    )
  })

  it('validates loopback address, exact host, browser headers, and request boundary', () => {
    assert.equal(isLoopbackAddress('::1'), true)
    assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true)
    assert.equal(isLoopbackAddress('127.0.0.1'), true)
    assert.equal(isLoopbackAddress('192.168.1.1'), false)
    assert.equal(isLoopbackAddress(undefined), false)

    assert.equal(
      isExactTypeSafeHost(
        makeRequest({ headers: { host: '127.0.0.1:7778' }, localPort: 7778 }),
      ),
      true,
    )
    assert.equal(
      isExactTypeSafeHost(
        makeRequest({ headers: { host: 'localhost:7778' }, localPort: 7778 }),
      ),
      true,
    )
    assert.equal(
      isExactTypeSafeHost(
        makeRequest({
          headers: { host: 'localhost:7778' },
          localPort: undefined,
        }),
      ),
      false,
    )
    assert.equal(
      isExactTypeSafeHost(
        makeRequest({ headers: { host: 'evil.local:7778' }, localPort: 7778 }),
      ),
      false,
    )

    assert.equal(hasUnsafeTypeSafeBrowserHeaders(makeRequest()), false)
    for (const headerName of [
      'origin',
      'access-control-request-method',
      'access-control-request-headers',
      'forwarded',
      'x-forwarded-for',
      'x-forwarded-host',
      'x-forwarded-proto',
      'sec-fetch-site',
    ]) {
      assert.equal(
        hasUnsafeTypeSafeBrowserHeaders(
          makeRequest({ headers: { [headerName]: 'val' } }),
        ),
        true,
      )
    }

    const baseUrl = new URL('http://127.0.0.1:7778/typesafe/v1/systemone')

    const nonLoopbackRes = makeResponse()
    assert.equal(
      validateTypeSafeRequestBoundary(
        makeRequest({
          headers: { host: '127.0.0.1:7778' },
          localPort: 7778,
          remoteAddress: '10.0.0.5',
        }),
        nonLoopbackRes.response,
        baseUrl,
      ),
      false,
    )
    assert.equal(nonLoopbackRes.state.status, 403)

    const badHostRes = makeResponse()
    assert.equal(
      validateTypeSafeRequestBoundary(
        makeRequest({
          headers: { host: 'example.com:7778' },
          localPort: 7778,
          remoteAddress: '127.0.0.1',
        }),
        badHostRes.response,
        baseUrl,
      ),
      false,
    )
    assert.equal(badHostRes.state.status, 421)

    const queryRes = makeResponse()
    assert.equal(
      validateTypeSafeRequestBoundary(
        makeRequest({
          headers: { host: '127.0.0.1:7778' },
          localPort: 7778,
          remoteAddress: '127.0.0.1',
        }),
        queryRes.response,
        new URL('http://127.0.0.1:7778/typesafe/v1/systemone?foo=1'),
      ),
      false,
    )
    assert.equal(queryRes.state.status, 404)

    const hashRes = makeResponse()
    assert.equal(
      validateTypeSafeRequestBoundary(
        makeRequest({
          headers: { host: '127.0.0.1:7778' },
          localPort: 7778,
          remoteAddress: '127.0.0.1',
        }),
        hashRes.response,
        new URL('http://127.0.0.1:7778/typesafe/v1/systemone#frag'),
      ),
      false,
    )
    assert.equal(hashRes.state.status, 404)

    const browserRes = makeResponse()
    assert.equal(
      validateTypeSafeRequestBoundary(
        makeRequest({
          headers: { host: '127.0.0.1:7778', origin: 'https://evil.com' },
          localPort: 7778,
          remoteAddress: '127.0.0.1',
        }),
        browserRes.response,
        baseUrl,
      ),
      false,
    )
    assert.equal(browserRes.state.status, 403)

    const validRes = makeResponse()
    assert.equal(
      validateTypeSafeRequestBoundary(
        makeRequest({
          headers: { host: 'localhost:7778' },
          localPort: 7778,
          remoteAddress: '::1',
        }),
        validRes.response,
        baseUrl,
      ),
      true,
    )
    assert.equal(validRes.state.writeHeadCalls, 0)
  })

  it('resolves routes for standard and typed-judgment endpoints and rejects invalid requests', () => {
    const unknownRes = makeResponse()
    assert.equal(
      resolveTypeSafeRoute(
        makeRequest({ method: 'GET' }),
        unknownRes.response,
        '/typesafe/v1/nope',
      ),
      undefined,
    )
    assert.equal(unknownRes.state.status, 404)

    const badMethodRes = makeResponse()
    assert.equal(
      resolveTypeSafeRoute(
        makeRequest({ method: 'GET' }),
        badMethodRes.response,
        '/typesafe/v1/systemone',
      ),
      undefined,
    )
    assert.equal(badMethodRes.state.status, 405)
    assert.equal(badMethodRes.state.headers['allow'], 'POST')

    const noMethodRes = makeResponse()
    assert.equal(
      resolveTypeSafeRoute(
        makeRequest({ method: undefined }),
        noMethodRes.response,
        '/typesafe/v1/models',
      ),
      undefined,
    )
    assert.equal(noMethodRes.state.status, 405)
    assert.match(noMethodRes.state.body, /no method/)

    const compressedRes = makeResponse()
    assert.equal(
      resolveTypeSafeRoute(
        makeRequest({
          method: 'POST',
          headers: {
            'content-encoding': 'gzip',
            'content-type': 'application/json',
          },
        }),
        compressedRes.response,
        '/typesafe/v1/systemone',
      ),
      undefined,
    )
    assert.equal(compressedRes.state.status, 415)

    const badContentTypeRes = makeResponse()
    assert.equal(
      resolveTypeSafeRoute(
        makeRequest({
          method: 'POST',
          headers: {
            'content-encoding': 'identity',
            'content-type': 'text/plain',
          },
        }),
        badContentTypeRes.response,
        '/typesafe/v1/systemone',
      ),
      undefined,
    )
    assert.equal(badContentTypeRes.state.status, 415)

    const missingContentTypeRes = makeResponse()
    assert.equal(
      resolveTypeSafeRoute(
        makeRequest({ method: 'POST', headers: {} }),
        missingContentTypeRes.response,
        '/typesafe/v1/systemone',
      ),
      undefined,
    )
    assert.equal(missingContentTypeRes.state.status, 415)

    const modelsRoute = resolveTypeSafeRoute(
      makeRequest({ method: 'GET' }),
      makeResponse().response,
      '/typesafe/v1/models',
    )
    assert.deepEqual(modelsRoute, { method: 'GET', upstreamPath: '/v1/models' })

    const sysOneRoute = resolveTypeSafeRoute(
      makeRequest({
        method: 'POST',
        headers: { 'content-type': 'Application/JSON; charset=utf-8' },
      }),
      makeResponse().response,
      '/typesafe/v1/systemone',
    )
    assert.deepEqual(sysOneRoute, {
      method: 'POST',
      upstreamPath: '/v1/systemone',
    })

    const unknownProfileRes = makeResponse()
    assert.equal(
      resolveTypeSafeRoute(
        makeRequest({
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-vowen-judgment-provenance': 'hook',
            'x-vowen-judgment-revision': 'rev_1',
          },
        }),
        unknownProfileRes.response,
        '/typesafe/v1/judgments/unknown-v1',
      ),
      undefined,
    )
    assert.equal(unknownProfileRes.state.status, 422)

    const invalidMetaRes = makeResponse()
    assert.equal(
      resolveTypeSafeRoute(
        makeRequest({
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-vowen-judgment-provenance': 'invalid-prov',
            'x-vowen-judgment-revision': 'rev_1',
          },
        }),
        invalidMetaRes.response,
        '/typesafe/v1/judgments/hook-v1',
      ),
      undefined,
    )
    assert.equal(invalidMetaRes.state.status, 422)

    const mismatchRes = makeResponse()
    assert.equal(
      resolveTypeSafeRoute(
        makeRequest({
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-vowen-judgment-provenance': 'routing',
            'x-vowen-judgment-revision': 'rev_1',
          },
        }),
        mismatchRes.response,
        '/typesafe/v1/judgments/hook-v1',
      ),
      undefined,
    )
    assert.equal(mismatchRes.state.status, 422)

    const judgmentRoute = resolveTypeSafeRoute(
      makeRequest({
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-vowen-judgment-provenance': 'hook',
          'x-vowen-judgment-revision': 'rev_1',
        },
      }),
      makeResponse().response,
      '/typesafe/v1/judgments/hook-v1',
    )
    assert.deepEqual(judgmentRoute, {
      judgmentProfile: 'hook-v1',
      judgmentProvenance: 'hook',
      method: 'POST',
      upstreamPath: '/v1/systemone',
    })
  })

  it('validates API keys, builds upstream headers, checks JSON, extracts bearer, and compares capability', () => {
    assert.equal(isValidTypeSafeApiKey(undefined), false)
    assert.equal(isValidTypeSafeApiKey(''), false)
    assert.equal(isValidTypeSafeApiKey('a'.repeat(16_385)), false)
    assert.equal(isValidTypeSafeApiKey('abc\ndef'), false)
    assert.equal(isValidTypeSafeApiKey('abc\x7fdef'), false)
    assert.equal(isValidTypeSafeApiKey('ts-valid-key-123'), true)

    assert.deepEqual(typeSafeUpstreamHeaders('k1', undefined), {
      accept: 'application/json',
      authorization: 'Bearer k1',
    })
    assert.deepEqual(typeSafeUpstreamHeaders('k1', '{"x":"é"}'), {
      accept: 'application/json',
      authorization: 'Bearer k1',
      'content-length': '10',
      'content-type': 'application/json',
    })

    assert.equal(isTypeSafeJson(Buffer.from('{"a":1}')), true)
    assert.equal(isTypeSafeJson(Buffer.from('{bad')), false)

    assert.equal(requestTypeSafeBearer(makeRequest()), undefined)
    assert.equal(
      requestTypeSafeBearer(makeRequest({ headers: { authorization: ['a'] } })),
      undefined,
    )
    assert.equal(
      requestTypeSafeBearer(
        makeRequest({ headers: { authorization: 'Basic abc' } }),
      ),
      undefined,
    )
    assert.equal(
      requestTypeSafeBearer(
        makeRequest({ headers: { authorization: 'Bearer ' } }),
      ),
      undefined,
    )
    assert.equal(
      requestTypeSafeBearer(
        makeRequest({
          headers: { authorization: `Bearer ${'x'.repeat(257)}` },
        }),
      ),
      undefined,
    )
    assert.equal(
      requestTypeSafeBearer(
        makeRequest({ headers: { authorization: 'Bearer cap-123' } }),
      ),
      'cap-123',
    )

    assert.equal(matchesTypeSafeCapability(undefined, 'abc'), false)
    assert.equal(matchesTypeSafeCapability('abc', undefined), false)
    assert.equal(matchesTypeSafeCapability('abc', 'abd'), false)
    assert.equal(matchesTypeSafeCapability('abc', 'abc'), true)
  })
})
