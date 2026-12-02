import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const CLIENT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'mcp/grafana/client.mts'),
).href
const MOCK_KEY = Symbol.for('vowen.test.mcpGrafanaClientMocks')

interface HttpCall {
  url: string
  options: Record<string, unknown>
}

interface MockHttpResponse {
  ok: boolean
  status: number
  headers: Record<string, string | undefined>
  rawResponse?:
    | {
        destroy: (error?: unknown) => void
        [Symbol.asyncIterator]: () => AsyncIterator<unknown>
      }
    | undefined
}

interface MockState {
  calls: HttpCall[]
  handler: (
    url: string,
    options: Record<string, unknown>,
  ) => Promise<MockHttpResponse>
}

const mockState: MockState = {
  calls: [],
  handler: async () => ({
    ok: true,
    status: 200,
    headers: {},
    rawResponse: createStream([Buffer.from('{}')]),
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function createStream(
  chunks: readonly unknown[],
  options: {
    onDestroy?: ((error?: unknown) => void) | undefined
    onChunk?: ((chunk: unknown, index: number) => void) | undefined
  } = {},
): NonNullable<MockHttpResponse['rawResponse']> {
  return {
    destroy(error?: unknown) {
      options.onDestroy?.(error)
    },
    async *[Symbol.asyncIterator]() {
      for (let i = 0; i < chunks.length; i += 1) {
        options.onChunk?.(chunks[i], i)
        yield chunks[i]
      }
    },
  }
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:grafana-client-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpGrafanaClientMocks')]
          export async function httpRequest(url, options = {}) {
            state.calls.push({ url, options })
            return await state.handler(url, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === CLIENT_URL &&
      specifier === '../../http-request.mts'
    ) {
      return { shortCircuit: true, url: 'mock:grafana-client-http' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  GRAFANA_MAX_RESPONSE_BYTES,
  callGrafanaTool,
  formatGrafanaData,
  validateGrafanaDatasource,
} = await import('../../../../../.vowen/scripts/mcp/grafana/client.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.calls = []
  mockState.handler = async () => ({
    ok: true,
    status: 200,
    headers: {},
    rawResponse: createStream([Buffer.from('{}')]),
  })
}

const BASE_ENV = {
  GRAFANA_URL: 'https://grafana.example.com',
  GRAFANA_TOKEN: 'glsa_secret',
  GRAFANA_ORG_ID: undefined,
}

test('validateGrafanaDatasource accepts matching datasource and rejects mismatches', () => {
  validateGrafanaDatasource(
    { uid: 'prom-1', type: 'prometheus' },
    {
      path: 'api/datasources/proxy/uid/prom-1/api/v1/query',
      params: {},
      datasourceUid: 'prom-1',
      datasourceType: 'prometheus',
    },
  )

  for (const invalid of [
    null,
    [],
    { uid: 'other', type: 'prometheus' },
    { uid: 'prom-1', type: 'tempo' },
  ]) {
    assert.throws(
      () =>
        validateGrafanaDatasource(invalid, {
          path: 'p',
          params: {},
          datasourceUid: 'prom-1',
          datasourceType: 'prometheus',
        }),
      {
        name: 'TypeError',
        message: /Grafana datasource does not match the required UID and type/,
      },
    )
  }
})

test('formatGrafanaData formats datasources, validates prometheus results, and passes through other payloads', () => {
  assert.deepEqual(
    formatGrafanaData('list_datasources', [
      {
        uid: 'u1',
        name: 'Prom',
        type: 'prometheus',
        isDefault: true,
        secret: 'ignored',
      },
    ]),
    [
      {
        __proto__: null,
        uid: 'u1',
        name: 'Prom',
        type: 'prometheus',
        isDefault: true,
      },
    ],
  )

  for (const badDatasources of [{}, ['not-an-object']]) {
    assert.throws(() => formatGrafanaData('list_datasources', badDatasources), {
      name: 'TypeError',
      message: /Grafana datasource response is invalid/,
    })
  }

  for (const promTool of ['query_prometheus', 'query_prometheus_range']) {
    assert.throws(() => formatGrafanaData(promTool, null), {
      message: /Grafana metrics query failed/,
    })
    assert.throws(() => formatGrafanaData(promTool, { status: 'error' }), {
      message: /Grafana metrics query failed/,
    })
    assert.throws(
      () =>
        formatGrafanaData(promTool, {
          status: 'success',
          data: { result: Array.from({ length: 101 }, () => ({})) },
        }),
      {
        name: 'RangeError',
        message: /Grafana metrics response exceeds 100 results/,
      },
    )
    const okPayload = { status: 'success', data: { result: [{ metric: {} }] } }
    assert.equal(formatGrafanaData(promTool, okPayload), okPayload)
  }

  const dashboard = { dashboard: { uid: 'd1' } }
  assert.equal(formatGrafanaData('get_dashboard', dashboard), dashboard)
})

test('callGrafanaTool performs requests with optional org header, datasource validation, and context signal', async () => {
  resetMocks()
  mockState.handler = async url => {
    if (url.includes('/api/datasources/uid/prom_1')) {
      return {
        ok: true,
        status: 200,
        headers: { 'content-encoding': 'identity' },
        rawResponse: createStream([
          Buffer.from(JSON.stringify({ uid: 'prom_1', type: 'prometheus' })),
        ]),
      }
    }
    return {
      ok: true,
      status: 200,
      headers: {},
      rawResponse: createStream([
        Buffer.from('{"status":"success",'),
        Buffer.from('"data":{"result":[]}}'),
      ]),
    }
  }

  const contextController = new AbortController()
  const promResult = await withEnv(
    { ...BASE_ENV, GRAFANA_ORG_ID: '7' },
    async () =>
      await callGrafanaTool(
        'query_prometheus',
        { datasourceUid: 'prom_1', query: 'up' },
        { context: { signal: contextController.signal } },
      ),
  )

  assert.equal(mockState.calls.length, 2)
  assert.equal(
    mockState.calls[0]?.url,
    'https://grafana.example.com/api/datasources/uid/prom_1',
  )
  const headers = mockState.calls[0]?.options['headers'] as Record<
    string,
    string
  >
  assert.equal(headers['Authorization'], 'Bearer glsa_secret')
  assert.equal(headers['X-Grafana-Org-Id'], '7')
  assert.match(
    mockState.calls[1]?.url ?? '',
    /^https:\/\/grafana\.example\.com\/api\/datasources\/proxy\/uid\/prom_1\/api\/v1\/query\?/,
  )
  assert.deepEqual(promResult, {
    __proto__: null,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ status: 'success', data: { result: [] } }),
      },
    ],
  })

  // Without context or orgId, and without datasourceUid (list_datasources)
  resetMocks()
  mockState.handler = async () => ({
    ok: true,
    status: 200,
    headers: {},
    rawResponse: createStream([
      Buffer.from(
        JSON.stringify([
          { uid: 'd1', name: 'Tempo', type: 'tempo', isDefault: false },
        ]),
      ),
    ]),
  })
  const dsResult = await withEnv(BASE_ENV, async () =>
    callGrafanaTool('list_datasources', {}),
  )
  assert.equal(mockState.calls.length, 1)
  const dsHeaders = mockState.calls[0]?.options['headers'] as Record<
    string,
    string
  >
  assert.equal(dsHeaders['X-Grafana-Org-Id'], undefined)
  assert.deepEqual(dsResult, {
    __proto__: null,
    content: [
      {
        type: 'text',
        text: JSON.stringify([
          { uid: 'd1', name: 'Tempo', type: 'tempo', isDefault: false },
        ]),
      },
    ],
  })
})

test('callGrafanaTool handles HTTP failures, bad status, unsupported encoding, and body validation errors', async () => {
  // Network/httpRequest rejection
  resetMocks()
  mockState.handler = async () => {
    throw new Error('ECONNREFUSED')
  }
  await withEnv(BASE_ENV, async () => {
    await assert.rejects(callGrafanaTool('list_datasources', {}), {
      message: /Grafana request failed or exceeded its time or size limit/,
    })
  })

  // Non-ok status destroys rawResponse (and handles missing rawResponse)
  resetMocks()
  let destroyedCount = 0
  mockState.handler = async () => ({
    ok: false,
    status: 403,
    headers: {},
    rawResponse: createStream([], {
      onDestroy: () => {
        destroyedCount += 1
      },
    }),
  })
  await withEnv(BASE_ENV, async () => {
    await assert.rejects(callGrafanaTool('list_datasources', {}), {
      message: /Grafana returned HTTP 403/,
    })
  })
  assert.equal(destroyedCount, 1)

  mockState.handler = async () => ({
    ok: false,
    status: 502,
    headers: {},
    rawResponse: undefined,
  })
  await withEnv(BASE_ENV, async () => {
    await assert.rejects(callGrafanaTool('list_datasources', {}), {
      message: /Grafana returned HTTP 502/,
    })
  })

  // Missing rawResponse or unsupported content-encoding
  resetMocks()
  mockState.handler = async () => ({
    ok: true,
    status: 200,
    headers: {},
    rawResponse: undefined,
  })
  await withEnv(BASE_ENV, async () => {
    await assert.rejects(callGrafanaTool('list_datasources', {}), {
      message: /Grafana returned an unsupported response encoding/,
    })
  })

  resetMocks()
  let gzipDestroyed = 0
  mockState.handler = async () => ({
    ok: true,
    status: 200,
    headers: { 'content-encoding': 'gzip' },
    rawResponse: createStream([], {
      onDestroy: () => {
        gzipDestroyed += 1
      },
    }),
  })
  await withEnv(BASE_ENV, async () => {
    await assert.rejects(callGrafanaTool('list_datasources', {}), {
      message: /Grafana returned an unsupported response encoding/,
    })
  })
  assert.equal(gzipDestroyed, 1)

  // Non-Buffer chunk
  resetMocks()
  mockState.handler = async () => ({
    ok: true,
    status: 200,
    headers: {},
    rawResponse: createStream(['not-a-buffer']),
  })
  await withEnv(BASE_ENV, async () => {
    await assert.rejects(callGrafanaTool('list_datasources', {}), {
      message:
        /Grafana response failed validation or exceeded its time or size limit/,
    })
  })

  // Oversized response
  resetMocks()
  mockState.handler = async () => ({
    ok: true,
    status: 200,
    headers: {},
    rawResponse: createStream([Buffer.alloc(GRAFANA_MAX_RESPONSE_BYTES + 1)]),
  })
  await withEnv(BASE_ENV, async () => {
    await assert.rejects(callGrafanaTool('list_datasources', {}), {
      message:
        /Grafana response failed validation or exceeded its time or size limit/,
    })
  })

  // Invalid JSON
  resetMocks()
  mockState.handler = async () => ({
    ok: true,
    status: 200,
    headers: {},
    rawResponse: createStream([Buffer.from('{invalid')]),
  })
  await withEnv(BASE_ENV, async () => {
    await assert.rejects(callGrafanaTool('list_datasources', {}), {
      message:
        /Grafana response failed validation or exceeded its time or size limit/,
    })
  })

  // Aborted mid-stream triggers abortBody and destroys PassThrough stream
  resetMocks()
  const abortController = new AbortController()
  const stream = new PassThrough()
  const destroyErrors: unknown[] = []
  const origDestroy = stream.destroy.bind(stream)
  stream.destroy = ((error?: Error) => {
    if (error !== undefined) {
      destroyErrors.push(error)
    }
    return origDestroy(error)
  }) as typeof stream.destroy
  mockState.handler = async () => {
    setImmediate(() => {
      stream.write(Buffer.from('['))
      abortController.abort()
    })
    return {
      ok: true,
      status: 200,
      headers: {},
      rawResponse: stream,
    }
  }
  await withEnv(BASE_ENV, async () => {
    await assert.rejects(
      callGrafanaTool(
        'list_datasources',
        {},
        { context: { signal: abortController.signal } },
      ),
      {
        message:
          /Grafana response failed validation or exceeded its time or size limit/,
      },
    )
  })
  assert.ok(
    destroyErrors.some(
      error =>
        error instanceof Error &&
        error.message === 'Grafana response was aborted.',
    ),
  )
})
