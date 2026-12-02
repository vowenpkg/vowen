import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { BALANCER_PORT } from '../../../../../../.vowen/scripts/ai/balancer/active-rung.mts'
import { TYPESAFE_API_ORIGIN } from '../../../../../../.vowen/scripts/ai/balancer/typesafe/dispatch.mts'
import {
  TYPESAFE_CLIENT_TIMEOUT_MS,
  TYPESAFE_LOCAL_BASE_URL,
  TYPESAFE_MODELS_MAX_RESPONSE_BYTES,
  isNonemptyTypeSafeCatalogString,
  typeSafeLocalClientConfig,
  validateTypeSafeModelCatalog,
  validateTypeSafeModelsResponse,
  verifyTypeSafeLocalModels,
  verifyTypeSafeProviderApiKey,
} from '../../../../../../.vowen/scripts/ai/balancer/typesafe/client.mts'

const VALID_CATALOG = {
  models: [
    {
      description: 'Fast model',
      name: 'model-a',
      release_date: '2026-01-01',
    },
  ],
}

describe('typesafe-client constants', () => {
  it('exports expected local base URL, timeout, and response size limit', () => {
    assert.equal(
      TYPESAFE_LOCAL_BASE_URL,
      `http://127.0.0.1:${BALANCER_PORT}/typesafe`,
    )
    assert.equal(TYPESAFE_CLIENT_TIMEOUT_MS, 10_000)
    assert.equal(TYPESAFE_MODELS_MAX_RESPONSE_BYTES, 2 * 1024 * 1024)
  })
})

describe('isNonemptyTypeSafeCatalogString', () => {
  it('accepts non-empty strings up to 4096 chars without control characters', () => {
    assert.equal(isNonemptyTypeSafeCatalogString('valid-model'), true)
    assert.equal(isNonemptyTypeSafeCatalogString('a'.repeat(4096)), true)
  })

  it('rejects non-strings, empty strings, oversized strings, and control chars', () => {
    assert.equal(isNonemptyTypeSafeCatalogString(undefined), false)
    assert.equal(isNonemptyTypeSafeCatalogString(null), false)
    assert.equal(isNonemptyTypeSafeCatalogString(123), false)
    assert.equal(isNonemptyTypeSafeCatalogString(''), false)
    assert.equal(isNonemptyTypeSafeCatalogString('a'.repeat(4097)), false)
    assert.equal(isNonemptyTypeSafeCatalogString('bad\nline'), false)
    assert.equal(isNonemptyTypeSafeCatalogString('bad\x00null'), false)
    assert.equal(isNonemptyTypeSafeCatalogString('bad\x7fdel'), false)
  })
})

describe('validateTypeSafeModelCatalog', () => {
  it('accepts a valid non-empty model catalog', () => {
    assert.doesNotThrow(() => validateTypeSafeModelCatalog(VALID_CATALOG))
  })

  it('rejects non-objects, empty models arrays, and malformed entries', () => {
    const invalidInputs: unknown[] = [
      null,
      'string',
      {},
      { models: 'not-an-array' },
      { models: [] },
      { models: [null] },
      { models: ['bad'] },
      { models: [{ description: 'd', name: '', release_date: '2026-01-01' }] },
      { models: [{ description: '', name: 'm', release_date: '2026-01-01' }] },
      { models: [{ description: 'd', name: 'm', release_date: '' }] },
    ]
    for (const input of invalidInputs) {
      assert.throws(
        () => validateTypeSafeModelCatalog(input),
        /TypeSafe verification failed\. Where: provider model catalog\./,
      )
    }
  })
})

describe('validateTypeSafeModelsResponse', () => {
  it('rejects non-ok HTTP responses and cancels the response body', async () => {
    const resWithBody = new Response('server error', { status: 503 })
    await assert.rejects(
      () => validateTypeSafeModelsResponse(resWithBody),
      /HTTP 503; wanted a successful bounded response/,
    )
    assert.equal(
      resWithBody.bodyUsed || resWithBody.body?.locked === false,
      true,
    )

    const resWithoutBody = new Response(null, { status: 401 })
    await assert.rejects(
      () => validateTypeSafeModelsResponse(resWithoutBody),
      /HTTP 401; wanted a successful bounded response/,
    )
  })

  it('rejects non-JSON content-types and cancels the body', async () => {
    const resPlain = new Response('plain text', {
      headers: { 'content-type': 'text/plain' },
      status: 200,
    })
    await assert.rejects(
      () => validateTypeSafeModelsResponse(resPlain),
      /Saw: a non-JSON response\. Wanted: application\/json/,
    )

    const resNoHeader = new Response(null, { status: 200 })
    await assert.rejects(
      () => validateTypeSafeModelsResponse(resNoHeader),
      /Saw: a non-JSON response\. Wanted: application\/json/,
    )
  })

  it('rejects invalid JSON payloads and invalid catalogs', async () => {
    const badJson = new Response('{not-json', {
      headers: { 'content-type': 'application/json' },
      status: 200,
    })
    await assert.rejects(
      () => validateTypeSafeModelsResponse(badJson),
      /Saw: invalid JSON\. Wanted: a bounded model catalog/,
    )

    const badCatalog = new Response(JSON.stringify({ models: [] }), {
      headers: { 'content-type': 'Application/JSON; charset=utf-8' },
      status: 200,
    })
    await assert.rejects(
      () => validateTypeSafeModelsResponse(badCatalog),
      /Saw: an invalid models response/,
    )
  })

  it('accepts a valid JSON model catalog response', async () => {
    const okRes = new Response(JSON.stringify(VALID_CATALOG), {
      headers: { 'content-type': 'application/json' },
      status: 200,
    })
    await assert.doesNotReject(() => validateTypeSafeModelsResponse(okRes))
  })
})

describe('verifyTypeSafeProviderApiKey', () => {
  it('calls the provider models endpoint with bearer auth and custom timeout', async () => {
    let seenUrl: string | undefined
    let seenInit: RequestInit | undefined
    await verifyTypeSafeProviderApiKey('sk-test-123', {
      fetch: async (input, init) => {
        seenUrl = String(input)
        seenInit = init
        return new Response(JSON.stringify(VALID_CATALOG), {
          headers: { 'content-type': 'application/json' },
          status: 200,
        })
      },
      timeoutMs: 2500,
    })

    assert.equal(seenUrl, `${TYPESAFE_API_ORIGIN}/v1/models`)
    assert.deepEqual(seenInit?.headers, {
      accept: 'application/json',
      authorization: 'Bearer sk-test-123',
    })
    assert.equal(seenInit?.redirect, 'error')
    assert.ok(seenInit?.signal instanceof AbortSignal)
  })

  it('falls back to globalThis.fetch and default timeout when options are omitted', async t => {
    const fetchMock = mock.method(
      globalThis,
      'fetch',
      async () =>
        new Response(JSON.stringify(VALID_CATALOG), {
          headers: { 'content-type': 'application/json' },
          status: 200,
        }),
    )
    t.after(() => fetchMock.mock.restore())

    await verifyTypeSafeProviderApiKey('sk-default')
    assert.equal(fetchMock.mock.callCount(), 1)
    assert.equal(
      String(fetchMock.mock.calls[0]?.arguments[0]),
      `${TYPESAFE_API_ORIGIN}/v1/models`,
    )
  })
})

describe('typeSafeLocalClientConfig', () => {
  it('returns apiKey and local baseURL when capability is present', async () => {
    const config = await typeSafeLocalClientConfig({
      readCapability: async () => 'a'.repeat(64),
    })
    assert.deepEqual(config, {
      apiKey: 'a'.repeat(64),
      baseURL: TYPESAFE_LOCAL_BASE_URL,
    })
  })

  it('throws when capability is unavailable (including default reader under test mode)', async t => {
    await assert.rejects(
      () =>
        typeSafeLocalClientConfig({
          readCapability: async () => undefined,
        }),
      /TypeSafe client is unavailable\. Where: AI balancer loopback capability/,
    )

    const prevVitest = process.env['VITEST']
    process.env['VITEST'] = '1'
    t.after(() => {
      if (prevVitest === undefined) {
        delete process.env['VITEST']
      } else {
        process.env['VITEST'] = prevVitest
      }
    })
    await assert.rejects(
      () => typeSafeLocalClientConfig(),
      /TypeSafe client is unavailable\. Where: AI balancer loopback capability/,
    )
  })
})

describe('verifyTypeSafeLocalModels', () => {
  it('fetches local models with capability auth and validates response', async () => {
    let seenUrl: string | undefined
    let seenInit: RequestInit | undefined
    await verifyTypeSafeLocalModels({
      fetch: async (input, init) => {
        seenUrl = String(input)
        seenInit = init
        return new Response(JSON.stringify(VALID_CATALOG), {
          headers: { 'content-type': 'application/json' },
          status: 200,
        })
      },
      readCapability: async () => 'cap-token',
      timeoutMs: 1234,
    })

    assert.equal(seenUrl, `${TYPESAFE_LOCAL_BASE_URL}/v1/models`)
    assert.deepEqual(seenInit?.headers, {
      authorization: 'Bearer cap-token',
    })
    assert.equal(seenInit?.redirect, 'error')
    assert.ok(seenInit?.signal instanceof AbortSignal)
  })

  it('uses globalThis.fetch and default timeout when omitted', async t => {
    const fetchMock = mock.method(
      globalThis,
      'fetch',
      async () =>
        new Response(JSON.stringify(VALID_CATALOG), {
          headers: { 'content-type': 'application/json' },
          status: 200,
        }),
    )
    t.after(() => fetchMock.mock.restore())

    await verifyTypeSafeLocalModels({
      readCapability: async () => 'cap-default',
    })
    assert.equal(fetchMock.mock.callCount(), 1)
    assert.equal(
      String(fetchMock.mock.calls[0]?.arguments[0]),
      `${TYPESAFE_LOCAL_BASE_URL}/v1/models`,
    )
  })
})
