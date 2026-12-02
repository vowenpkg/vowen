import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { HttpResponseError } from '../../../../.vowen/scripts/http-request.mts'

interface HttpJsonCall {
  url: string
  options: Record<string, unknown>
}

interface TwirpMockState {
  httpJsonCalls: HttpJsonCall[]
  httpJsonHandler: (
    url: string,
    options: Record<string, unknown>,
  ) => Promise<unknown>
  infoLogs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.twirpMocks')
const mockState: TwirpMockState = {
  httpJsonCalls: [],
  httpJsonHandler: async () => ({ ok: true }),
  infoLogs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const realHttpRequestUrl = new URL(
  '../../../../.vowen/scripts/http-request.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:twirp-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { HttpResponseError } from ${JSON.stringify(realHttpRequestUrl)}
          const state = globalThis[Symbol.for('vowen.test.twirpMocks')]
          export function httpJson(url, options = {}) {
            state.httpJsonCalls.push({ url, options })
            return state.httpJsonHandler(url, options)
          }
        `,
      }
    }
    if (url === 'mock:twirp-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.twirpMocks')]
          export function getDefaultLogger() {
            return {
              info: message => state.infoLogs.push(message),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL ===
      `file://${fileURLToPath(new URL('../../../../.vowen/scripts/cache/twirp.mts', import.meta.url))}`
    ) {
      if (specifier === '../http-request.mts') {
        return { shortCircuit: true, url: 'mock:twirp-http-request' }
      }
      if (specifier === '../logger/default.mts') {
        return { shortCircuit: true, url: 'mock:twirp-logger' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CACHE_TWIRP_RETRIES,
  CACHE_TWIRP_RETRY_DELAY_MS,
  CACHE_TWIRP_SERVICE,
  asTwirpResponseRecord,
  buildCreateCacheEntryRequest,
  buildFinalizeCacheEntryUploadRequest,
  buildGetCacheEntryDownloadUrlRequest,
  cacheTwirpPost,
  cacheTwirpUrl,
  isCacheMissResponse,
  isCacheReservationConflictCode,
  isNonRetryableTwirpError,
  readCacheEntryId,
  readCacheServiceConfig,
  readCreateCacheEntryResponse,
  readFinalizeCacheEntryUploadResponse,
  readGetCacheEntryDownloadUrlResponse,
  readTwirpStringField,
} = await import('../../../../.vowen/scripts/cache/twirp.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function responseError(status: number, body: unknown = {}) {
  const bytes = Buffer.from(JSON.stringify(body))
  return new HttpResponseError({
    arrayBuffer: () => Uint8Array.from(bytes).buffer,
    body: bytes,
    headers: {},
    json: <T,>() => JSON.parse(bytes.toString('utf8')) as T,
    ok: false,
    status,
    statusText: `HTTP ${status}`,
    text: () => bytes.toString('utf8'),
  })
}

async function withEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => T | Promise<T>,
): Promise<T> {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  try {
    return await fn()
  } finally {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

test('readCacheServiceConfig reads ACTIONS_RESULTS_URL and ACTIONS_RUNTIME_TOKEN', async () => {
  assert.deepEqual(
    readCacheServiceConfig({
      ACTIONS_RESULTS_URL: 'https://results.example.test',
      ACTIONS_RUNTIME_TOKEN: 'secret-token',
    }),
    {
      baseUrl: 'https://results.example.test',
      token: 'secret-token',
    },
  )
  assert.throws(() => readCacheServiceConfig({}), /ACTIONS_RESULTS_URL/)
  assert.throws(
    () =>
      readCacheServiceConfig({
        ACTIONS_RESULTS_URL: 'https://results.example.test',
      }),
    /ACTIONS_RUNTIME_TOKEN/,
  )

  await withEnv(
    {
      ACTIONS_RESULTS_URL: 'https://process.results.test',
      ACTIONS_RUNTIME_TOKEN: 'process-token',
    },
    () => {
      assert.deepEqual(readCacheServiceConfig(), {
        baseUrl: 'https://process.results.test',
        token: 'process-token',
      })
    },
  )
})

test('cacheTwirpUrl and request builders format proto payloads accurately', () => {
  assert.equal(
    cacheTwirpUrl('https://results.example.test', 'CreateCacheEntry'),
    `https://results.example.test/twirp/${CACHE_TWIRP_SERVICE}/CreateCacheEntry`,
  )
  assert.equal(
    cacheTwirpUrl('https://results.example.test/', 'GetCacheEntryDownloadURL'),
    `https://results.example.test/twirp/${CACHE_TWIRP_SERVICE}/GetCacheEntryDownloadURL`,
  )

  assert.deepEqual(buildGetCacheEntryDownloadUrlRequest('primary', [], 'v1'), {
    key: 'primary',
    version: 'v1',
  })
  const restoreKeys = ['fallback-1', 'fallback-2']
  const req = buildGetCacheEntryDownloadUrlRequest('primary', restoreKeys, 'v1')
  assert.deepEqual(req, {
    key: 'primary',
    restore_keys: ['fallback-1', 'fallback-2'],
    version: 'v1',
  })
  assert.notEqual(req.restore_keys, restoreKeys)

  assert.deepEqual(buildCreateCacheEntryRequest('primary', 'v1'), {
    key: 'primary',
    version: 'v1',
  })
  assert.deepEqual(
    buildFinalizeCacheEntryUploadRequest('primary', 'v1', 123_456),
    {
      key: 'primary',
      size_bytes: '123456',
      version: 'v1',
    },
  )
})

test('asTwirpResponseRecord, readTwirpStringField, and download response parser handle valid and invalid inputs', () => {
  for (const invalid of [null, undefined, 'str', 42, true, ['a']]) {
    assert.throws(
      () => asTwirpResponseRecord(invalid, 'GetCacheEntryDownloadURL'),
      /non-object body.*GetCacheEntryDownloadURL/,
    )
  }
  const obj = { ok: true }
  assert.equal(asTwirpResponseRecord(obj, 'CreateCacheEntry'), obj)

  assert.equal(
    readTwirpStringField(
      { matchedKey: 'camel', matched_key: 'snake' },
      'matched_key',
      'matchedKey',
    ),
    'camel',
  )
  assert.equal(
    readTwirpStringField({ matched_key: 'snake' }, 'matched_key', 'matchedKey'),
    'snake',
  )
  assert.equal(
    readTwirpStringField({ matchedKey: 123 }, 'matched_key', 'matchedKey'),
    undefined,
  )

  assert.deepEqual(
    readGetCacheEntryDownloadUrlResponse({
      ok: true,
      matched_key: 'k1',
      signed_download_url: 'https://dl.test/1',
    }),
    {
      matchedKey: 'k1',
      ok: true,
      signedDownloadUrl: 'https://dl.test/1',
    },
  )
  assert.deepEqual(
    readGetCacheEntryDownloadUrlResponse({
      ok: false,
      matchedKey: 'k2',
      signedDownloadUrl: 'https://dl.test/2',
    }),
    {
      matchedKey: 'k2',
      ok: false,
      signedDownloadUrl: 'https://dl.test/2',
    },
  )
})

test('cache entry IDs accept only positive safe decimal integers', () => {
  assert.equal(readCacheEntryId(42), 42)
  assert.equal(readCacheEntryId('42'), 42)
  assert.equal(readCacheEntryId('00042'), 42)
  for (const value of [
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    '',
    '0',
    '-1',
    '+1',
    '1.5',
    '1e3',
    '42suffix',
    ' 42',
    '42 ',
    '9007199254740992',
    null,
    {},
  ]) {
    assert.equal(readCacheEntryId(value), undefined, String(value))
  }
})

test('finalize response reads proto and JSON field names but rejects partial IDs', () => {
  assert.deepEqual(
    readFinalizeCacheEntryUploadResponse({ ok: true, entry_id: '123' }),
    { entryId: 123, message: undefined, ok: true },
  )
  assert.deepEqual(
    readFinalizeCacheEntryUploadResponse({ ok: true, entryId: '123suffix' }),
    { entryId: undefined, message: undefined, ok: true },
  )
  assert.deepEqual(
    readFinalizeCacheEntryUploadResponse({ ok: true, entry_id: 2 ** 60 }),
    { entryId: undefined, message: undefined, ok: true },
  )
})

test('cache reservation conflict codes are explicit protocol values', () => {
  assert.equal(isCacheReservationConflictCode('aborted'), true)
  assert.equal(isCacheReservationConflictCode('already_exists'), true)
  assert.equal(isCacheReservationConflictCode('permission_denied'), false)
  assert.equal(isCacheReservationConflictCode(undefined), false)
})

test('create response reads an optional structured error code', () => {
  assert.deepEqual(
    readCreateCacheEntryResponse({
      ok: false,
      code: 'already_exists',
      message: 'entry exists',
    }),
    {
      code: 'already_exists',
      message: 'entry exists',
      ok: false,
      signedUploadUrl: undefined,
    },
  )
})

test('twirp error classifiers distinguish 4xx, 404, 5xx, and non-HTTP errors', () => {
  assert.equal(isNonRetryableTwirpError(responseError(400)), true)
  assert.equal(isNonRetryableTwirpError(responseError(404)), true)
  assert.equal(isNonRetryableTwirpError(responseError(500)), false)
  assert.equal(isNonRetryableTwirpError(new Error('network')), false)

  assert.equal(isCacheMissResponse(responseError(404)), true)
  assert.equal(isCacheMissResponse(responseError(400)), false)
  assert.equal(isCacheMissResponse(responseError(500)), false)
  assert.equal(isCacheMissResponse(new Error('network')), false)
})

test('cacheTwirpPost posts JSON with auth headers and enforces 5xx-only retry policy', async () => {
  mockState.httpJsonCalls.length = 0
  mockState.infoLogs.length = 0
  mockState.httpJsonHandler = async (_url, options) => {
    const onRetry = options['onRetry'] as (
      attempt: number,
      thrown: unknown,
      delay: number,
    ) => boolean | undefined

    assert.equal(onRetry(1, responseError(400), 3000), false)
    assert.equal(mockState.infoLogs.length, 0)

    assert.equal(onRetry(1, responseError(503), 3000), undefined)
    assert.equal(onRetry(2, new Error('socket hang up'), 6000), undefined)
    return { ok: true, signed_upload_url: 'https://upload.test' }
  }

  const result = await cacheTwirpPost(
    { baseUrl: 'https://results.example.test', token: 'tok-123' },
    'CreateCacheEntry',
    { key: 'k', version: 'v' },
  )
  assert.deepEqual(result, {
    ok: true,
    signed_upload_url: 'https://upload.test',
  })
  assert.equal(mockState.httpJsonCalls.length, 1)
  const call = mockState.httpJsonCalls[0]!
  assert.equal(
    call.url,
    `https://results.example.test/twirp/${CACHE_TWIRP_SERVICE}/CreateCacheEntry`,
  )
  assert.equal(call.options['method'], 'POST')
  assert.equal(call.options['body'], '{"key":"k","version":"v"}')
  assert.deepEqual(call.options['headers'], {
    Authorization: 'Bearer tok-123',
    'Content-Type': 'application/json',
  })
  assert.equal(call.options['retries'], CACHE_TWIRP_RETRIES)
  assert.equal(call.options['retryDelay'], CACHE_TWIRP_RETRY_DELAY_MS)
  assert.equal(call.options['throwOnError'], true)
  assert.equal(mockState.infoLogs.length, 2)
  assert.match(
    mockState.infoLogs[0]!,
    /Cache-service CreateCacheEntry attempt 1 failed:.*Retrying in 3000 ms\./,
  )
  assert.match(
    mockState.infoLogs[1]!,
    /Cache-service CreateCacheEntry attempt 2 failed: socket hang up\. Retrying in 6000 ms\./,
  )
})
