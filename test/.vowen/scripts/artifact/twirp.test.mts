import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

import type {
  HttpRequestOptions,
  HttpResponse,
} from '../../../../.vowen/scripts/http-request.mts'
import { HttpResponseError } from '../../../../.vowen/scripts/http-request.mts'
import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'

interface HttpJsonCall {
  options: HttpRequestOptions | undefined
  url: string
}

interface HttpJsonMockState {
  calls: HttpJsonCall[]
  impl: (
    url: string,
    options?: HttpRequestOptions | undefined,
  ) => Promise<unknown>
}

const TWIRP_URL = new URL(
  '../../../../.vowen/scripts/artifact/twirp.mts',
  import.meta.url,
).href

const HTTP_REQUEST_URL = new URL(
  '../../../../.vowen/scripts/http-request.mts',
  import.meta.url,
).href

const RESPONSE_TYPES_URL = new URL(
  '../../../../.vowen/scripts/http-request/response-types.mts',
  import.meta.url,
).href

const MOCK_HTTP_URL = `${HTTP_REQUEST_URL}?vowen-artifact-twirp-http-mock`
const MOCK_KEY = Symbol.for('vowen.artifact.twirp.test.httpMock')

const httpMock: HttpJsonMockState = {
  calls: [],
  impl: async () => ({ ok: true }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = httpMock

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === TWIRP_URL &&
      specifier === '../http-request.mts'
    ) {
      return {
        shortCircuit: true,
        url: MOCK_HTTP_URL,
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_HTTP_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
export { HttpResponseError } from ${JSON.stringify(RESPONSE_TYPES_URL)}
const state = globalThis[Symbol.for('vowen.artifact.twirp.test.httpMock')]
export async function httpJson(url, options) {
  state.calls.push({ url, options })
  return await state.impl(url, options)
}
`,
      }
    }
    return nextLoad(url, context)
  },
})

const twirp = await import('../../../../.vowen/scripts/artifact/twirp.mts')

function makeJwt(payload: unknown): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString(
    'base64url',
  )
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

function makeResponse(overrides: Partial<HttpResponse> = {}): HttpResponse {
  const body = overrides.body ?? Buffer.from('', 'utf8')
  return {
    arrayBuffer: () =>
      body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    body,
    headers: {},
    json<T = unknown>(): T {
      return JSON.parse(body.toString('utf8')) as T
    },
    ok: false,
    status: 500,
    statusText: 'Internal Server Error',
    text: () => body.toString('utf8'),
    ...overrides,
  }
}

function resetHttpMock(
  impl: HttpJsonMockState['impl'] = async () => ({ ok: true }),
): void {
  httpMock.calls.length = 0
  httpMock.impl = impl
}

test('readArtifactServiceConfig reads env overrides and process.env, throwing when missing', t => {
  const config = twirp.readArtifactServiceConfig({
    ACTIONS_RESULTS_URL: 'https://results.example.test',
    ACTIONS_RUNTIME_TOKEN: 'token-123',
  })
  assert.deepEqual(config, {
    baseUrl: 'https://results.example.test',
    token: 'token-123',
  })

  assert.throws(
    () =>
      twirp.readArtifactServiceConfig({
        ACTIONS_RUNTIME_TOKEN: 'token-123',
      }),
    /ACTIONS_RESULTS_URL/,
  )
  assert.throws(
    () =>
      twirp.readArtifactServiceConfig({
        ACTIONS_RESULTS_URL: 'https://results.example.test',
      }),
    /ACTIONS_RUNTIME_TOKEN/,
  )

  const prevUrl = process.env['ACTIONS_RESULTS_URL']
  const prevToken = process.env['ACTIONS_RUNTIME_TOKEN']
  t.after(() => {
    if (prevUrl === undefined) {
      delete process.env['ACTIONS_RESULTS_URL']
    } else {
      process.env['ACTIONS_RESULTS_URL'] = prevUrl
    }
    if (prevToken === undefined) {
      delete process.env['ACTIONS_RUNTIME_TOKEN']
    } else {
      process.env['ACTIONS_RUNTIME_TOKEN'] = prevToken
    }
  })
  process.env['ACTIONS_RESULTS_URL'] = 'https://env.example.test'
  process.env['ACTIONS_RUNTIME_TOKEN'] = 'env-token'
  assert.deepEqual(twirp.readArtifactServiceConfig(), {
    baseUrl: 'https://env.example.test',
    token: 'env-token',
  })
})

test('artifactTwirpUrl builds the twirp endpoint URL', () => {
  assert.equal(
    twirp.artifactTwirpUrl('https://results.example.test', 'CreateArtifact'),
    `https://results.example.test/twirp/${twirp.ARTIFACT_TWIRP_SERVICE}/CreateArtifact`,
  )
  assert.equal(
    twirp.artifactTwirpUrl('https://results.example.test/', 'ListArtifacts'),
    `https://results.example.test/twirp/${twirp.ARTIFACT_TWIRP_SERVICE}/ListArtifacts`,
  )
})

test('getBackendIdsFromToken extracts run and job backend ids and rejects invalid tokens', () => {
  const token = makeJwt({
    scp: 'Actions.GenericRead Actions.Results:run-111:job-222',
  })
  assert.deepEqual(twirp.getBackendIdsFromToken(token), {
    workflowRunBackendId: 'run-111',
    workflowJobRunBackendId: 'job-222',
  })

  for (const badToken of [
    'not-a-jwt',
    'hdr.not-valid-base64-json!.sig',
    makeJwt({}),
    makeJwt({ scp: 123 }),
    makeJwt({ scp: 'Actions.GenericRead Actions.Cache:1:2' }),
    makeJwt({ scp: 'Actions.Results:missing-job' }),
    makeJwt({ scp: 'Actions.Results:a:b:extra' }),
  ]) {
    assert.throws(
      () => twirp.getBackendIdsFromToken(badToken),
      /Failed to get backend IDs/,
    )
  }
})

test('request builders emit canonical proto fields and optional attributes', t => {
  const ids = {
    workflowRunBackendId: 'run-1',
    workflowJobRunBackendId: 'job-2',
  }

  const prevRetention = process.env['GITHUB_RETENTION_DAYS']
  t.after(() => {
    if (prevRetention === undefined) {
      delete process.env['GITHUB_RETENTION_DAYS']
    } else {
      process.env['GITHUB_RETENTION_DAYS'] = prevRetention
    }
  })
  delete process.env['GITHUB_RETENTION_DAYS']

  const createDefault = twirp.buildCreateArtifactRequest(ids, 'dist-bundle')
  assert.deepEqual(createDefault, {
    workflow_run_backend_id: 'run-1',
    workflow_job_run_backend_id: 'job-2',
    name: 'dist-bundle',
    version: twirp.ARTIFACT_VERSION,
    mime_type: twirp.ARTIFACT_ZIP_MIME_TYPE,
  })
  assert.equal('expires_at' in createDefault, false)

  const createWithRetention = twirp.buildCreateArtifactRequest(
    ids,
    'dist-bundle',
    { retentionDays: 5 },
  )
  assert.equal(typeof createWithRetention.expires_at, 'string')
  assert.ok(!Number.isNaN(Date.parse(createWithRetention.expires_at!)))

  assert.deepEqual(
    twirp.buildFinalizeArtifactRequest(ids, 'dist-bundle', 4096, 'deadbeef'),
    {
      workflow_run_backend_id: 'run-1',
      workflow_job_run_backend_id: 'job-2',
      name: 'dist-bundle',
      size: '4096',
      hash: 'sha256:deadbeef',
    },
  )

  assert.deepEqual(twirp.buildGetSignedArtifactUrlRequest(ids, 'dist-bundle'), {
    workflow_run_backend_id: 'run-1',
    workflow_job_run_backend_id: 'job-2',
    name: 'dist-bundle',
  })

  assert.deepEqual(twirp.buildListArtifactsRequest(ids), {
    workflow_run_backend_id: 'run-1',
    workflow_job_run_backend_id: 'job-2',
  })
  assert.deepEqual(
    twirp.buildListArtifactsRequest(ids, { nameFilter: 'dist' }),
    {
      workflow_run_backend_id: 'run-1',
      workflow_job_run_backend_id: 'job-2',
      name_filter: 'dist',
    },
  )
})

test('response readers validate objects, accept camelCase/snake_case, and handle edge values', () => {
  for (const invalid of [null, 'text', 42, []]) {
    assert.throws(
      () => twirp.asArtifactResponseRecord(invalid, 'CreateArtifact'),
      /non-object body/,
    )
  }

  assert.equal(
    twirp.readArtifactStringField(
      { signedUploadUrl: 'https://camel', signed_upload_url: 'https://snake' },
      'signed_upload_url',
      'signedUploadUrl',
    ),
    'https://camel',
  )
  assert.equal(
    twirp.readArtifactStringField(
      { signed_upload_url: 'https://snake' },
      'signed_upload_url',
      'signedUploadUrl',
    ),
    'https://snake',
  )
  assert.equal(
    twirp.readArtifactStringField(
      { signedUploadUrl: 123 },
      'signed_upload_url',
      'signedUploadUrl',
    ),
    undefined,
  )

  assert.deepEqual(
    twirp.readCreateArtifactResponse({
      ok: true,
      signedUploadUrl: 'https://upload.test/1',
    }),
    { ok: true, signedUploadUrl: 'https://upload.test/1' },
  )
  assert.deepEqual(
    twirp.readCreateArtifactResponse({
      ok: 'true',
      signed_upload_url: 'https://upload.test/2',
    }),
    { ok: false, signedUploadUrl: 'https://upload.test/2' },
  )

  assert.deepEqual(
    twirp.readFinalizeArtifactResponse({ ok: true, artifactId: 99 }),
    { ok: true, artifactId: 99 },
  )
  assert.deepEqual(
    twirp.readFinalizeArtifactResponse({ ok: true, artifact_id: '123' }),
    { ok: true, artifactId: 123 },
  )
  assert.deepEqual(
    twirp.readFinalizeArtifactResponse({ ok: false, artifactId: 'not-a-num' }),
    { ok: false, artifactId: undefined },
  )
  assert.deepEqual(
    twirp.readFinalizeArtifactResponse({ ok: true, artifactId: '' }),
    { ok: true, artifactId: undefined },
  )
  assert.deepEqual(
    twirp.readFinalizeArtifactResponse({ ok: true, artifactId: null }),
    { ok: true, artifactId: undefined },
  )

  assert.deepEqual(
    twirp.readGetSignedArtifactUrlResponse({
      signed_url: 'https://download.test/zip',
    }),
    { signedUrl: 'https://download.test/zip' },
  )
  assert.deepEqual(twirp.readGetSignedArtifactUrlResponse({}), {
    signedUrl: undefined,
  })

  assert.deepEqual(twirp.readListArtifactsResponse({}), { artifacts: [] })
  assert.deepEqual(twirp.readListArtifactsResponse({ artifacts: 'invalid' }), {
    artifacts: [],
  })
  assert.deepEqual(
    twirp.readListArtifactsResponse({
      artifacts: [
        null,
        'bad',
        [],
        { databaseId: '1' },
        {
          databaseId: '10',
          name: 'camel',
          size: '512',
          workflowJobRunBackendId: 'job-c',
          workflowRunBackendId: 'run-c',
        },
        {
          database_id: '20',
          name: 'snake',
          size: '1024',
          workflow_job_run_backend_id: 'job-s',
          workflow_run_backend_id: 'run-s',
        },
      ],
    }),
    {
      artifacts: [
        {
          databaseId: '10',
          name: 'camel',
          size: '512',
          workflowJobRunBackendId: 'job-c',
          workflowRunBackendId: 'run-c',
        },
        {
          databaseId: '20',
          name: 'snake',
          size: '1024',
          workflowJobRunBackendId: 'job-s',
          workflowRunBackendId: 'run-s',
        },
      ],
    },
  )
})

test('error classification, detail parsing, fix hints, and failure formatting', () => {
  assert.equal(
    twirp.isNonRetryableArtifactError(
      new HttpResponseError(makeResponse({ status: 400 })),
    ),
    true,
  )
  assert.equal(
    twirp.isNonRetryableArtifactError(
      new HttpResponseError(makeResponse({ status: 409 })),
    ),
    true,
  )
  assert.equal(
    twirp.isNonRetryableArtifactError(
      new HttpResponseError(makeResponse({ status: 500 })),
    ),
    false,
  )
  assert.equal(
    twirp.isNonRetryableArtifactError(new Error('network reset')),
    false,
  )

  assert.equal(
    twirp.readTwirpErrorDetail(
      makeResponse({
        text: () => {
          throw new Error('stream consumed')
        },
      }),
    ),
    '<body unreadable>',
  )
  assert.equal(
    twirp.readTwirpErrorDetail(makeResponse({ body: Buffer.from('') })),
    '<empty body>',
  )
  assert.equal(
    twirp.readTwirpErrorDetail(
      makeResponse({
        body: Buffer.from(
          JSON.stringify({ code: 'invalid_argument', msg: 'bad name' }),
        ),
      }),
    ),
    'invalid_argument: bad name',
  )
  assert.equal(
    twirp.readTwirpErrorDetail(
      makeResponse({
        body: Buffer.from(JSON.stringify({ msg: 'only message' })),
      }),
    ),
    'only message',
  )
  assert.equal(
    twirp.readTwirpErrorDetail(
      makeResponse({
        body: Buffer.from(JSON.stringify({ code: 42, extra: true })),
      }),
    ),
    '{"code":42,"extra":true}',
  )
  assert.equal(
    twirp.readTwirpErrorDetail(
      makeResponse({ body: Buffer.from('plain error text') }),
    ),
    'plain error text',
  )
  const longText = 'x'.repeat(twirp.ARTIFACT_ERROR_BODY_MAX_CHARS + 25)
  assert.equal(
    twirp.readTwirpErrorDetail(makeResponse({ body: Buffer.from(longText) })),
    `${'x'.repeat(twirp.ARTIFACT_ERROR_BODY_MAX_CHARS)}…`,
  )

  assert.match(twirp.artifactTwirpFixHint(400), /scp claim/)
  assert.match(twirp.artifactTwirpFixHint(401), /expose-actions-runtime/)
  assert.match(twirp.artifactTwirpFixHint(403), /expose-actions-runtime/)
  assert.match(twirp.artifactTwirpFixHint(404), /ACTIONS_RESULTS_URL/)
  assert.match(twirp.artifactTwirpFixHint(409), /already exists/)
  assert.match(twirp.artifactTwirpFixHint(502), /re-run the job/)

  assert.equal(
    twirp.describeArtifactTwirpFailure(
      'CreateArtifact',
      'https://results.example.test/twirp/...',
      new Error('boom'),
    ),
    undefined,
  )

  const describedWithText = twirp.describeArtifactTwirpFailure(
    'CreateArtifact',
    'https://results.example.test/twirp/CreateArtifact',
    new HttpResponseError(
      makeResponse({
        body: Buffer.from(
          JSON.stringify({ code: 'already_exists', msg: 'duplicate' }),
        ),
        status: 409,
        statusText: 'Conflict',
      }),
    ),
  )
  assert.ok(describedWithText)
  assert.match(describedWithText, /CreateArtifact/)
  assert.match(
    describedWithText,
    /HTTP 409 Conflict - already_exists: duplicate/,
  )
  assert.match(describedWithText, /already exists in the run/)

  const describedNoStatusText = twirp.describeArtifactTwirpFailure(
    'FinalizeArtifact',
    'https://results.example.test/twirp/FinalizeArtifact',
    new HttpResponseError(
      makeResponse({
        body: Buffer.from(''),
        status: 503,
        statusText: '',
      }),
    ),
  )
  assert.ok(describedNoStatusText)
  assert.match(
    describedNoStatusText,
    /HTTP 503 no status message - <empty body>/,
  )
})

test('artifactTwirpPost sends twirp requests, handles onRetry, and shapes HTTP errors', async t => {
  const logger = getDefaultLogger()
  const logged: string[] = []
  t.mock.method(logger, 'info', (...args: unknown[]) => {
    logged.push(args.map(String).join(' '))
    return logger
  })

  resetHttpMock(async () => ({ ok: true, artifactId: 7 }))
  const config = {
    baseUrl: 'https://results.example.test',
    token: 'secret-token',
  }
  const res = await twirp.artifactTwirpPost(config, 'FinalizeArtifact', {
    name: 'bundle',
  })
  assert.deepEqual(res, { ok: true, artifactId: 7 })
  assert.equal(httpMock.calls.length, 1)

  const call = httpMock.calls[0]!
  assert.equal(
    call.url,
    `https://results.example.test/twirp/${twirp.ARTIFACT_TWIRP_SERVICE}/FinalizeArtifact`,
  )
  assert.equal(call.options?.method, 'POST')
  assert.deepEqual(call.options?.headers, {
    Authorization: 'Bearer secret-token',
    'Content-Type': 'application/json',
  })
  assert.equal(call.options?.body, '{"name":"bundle"}')
  assert.equal(call.options?.retries, twirp.ARTIFACT_TWIRP_RETRIES)
  assert.equal(call.options?.retryDelay, twirp.ARTIFACT_TWIRP_RETRY_DELAY_MS)
  assert.equal(call.options?.throwOnError, true)

  const onRetry = call.options?.onRetry
  assert.equal(typeof onRetry, 'function')
  assert.equal(
    onRetry!(1, new HttpResponseError(makeResponse({ status: 400 })), 3000),
    false,
  )
  assert.equal(logged.length, 0)
  assert.equal(
    onRetry!(1, new HttpResponseError(makeResponse({ status: 503 })), 3000),
    undefined,
  )
  assert.equal(logged.length, 1)
  assert.match(
    logged[0]!,
    /FinalizeArtifact attempt 1 failed.*Retrying in 3000 ms/,
  )

  const httpFailure = new HttpResponseError(
    makeResponse({
      body: Buffer.from(
        JSON.stringify({ code: 'unauthenticated', msg: 'bad token' }),
      ),
      status: 401,
      statusText: 'Unauthorized',
    }),
  )
  resetHttpMock(async () => {
    throw httpFailure
  })
  await assert.rejects(
    () => twirp.artifactTwirpPost(config, 'CreateArtifact', {}),
    (err: unknown) => {
      assert.ok(err instanceof Error)
      assert.match(err.message, /The artifact service rejected CreateArtifact/)
      assert.match(err.message, /unauthenticated: bad token/)
      assert.equal(err.cause, httpFailure)
      return true
    },
  )

  const networkError = new Error('ECONNREFUSED')
  resetHttpMock(async () => {
    throw networkError
  })
  await assert.rejects(
    () => twirp.artifactTwirpPost(config, 'CreateArtifact', {}),
    (err: unknown) => {
      assert.equal(err, networkError)
      return true
    },
  )
})
