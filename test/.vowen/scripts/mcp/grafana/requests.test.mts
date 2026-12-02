import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildGrafanaRequest,
  parseGrafanaConfig,
} from '../../../../../.vowen/scripts/mcp/grafana/requests.mts'
import {
  GRAFANA_MAX_METRIC_RESULTS,
  GRAFANA_MAX_RANGE_SECONDS,
  GRAFANA_METRICS_TIMEOUT,
} from '../../../../../.vowen/scripts/mcp/grafana/tools.mts'

test('parseGrafanaConfig accepts valid HTTPS and loopback HTTP configs and strips trailing slash', () => {
  assert.deepEqual(
    parseGrafanaConfig({
      GRAFANA_URL: 'https://grafana.example.com/',
      GRAFANA_TOKEN: 'glsa_token_123',
    }),
    {
      __proto__: null,
      baseUrl: 'https://grafana.example.com',
      token: 'glsa_token_123',
      orgId: undefined,
    },
  )

  for (const loopbackUrl of [
    'http://localhost:3000/',
    'http://127.0.0.1:3000',
    'http://[::1]:3000/',
  ]) {
    const config = parseGrafanaConfig({
      GRAFANA_URL: loopbackUrl,
      GRAFANA_TOKEN: 'tok',
      GRAFANA_ORG_ID: '42',
    })
    assert.equal(config.orgId, '42')
    assert.ok(!config.baseUrl.endsWith('/'))
  }
})

test('parseGrafanaConfig rejects invalid URLs, credentials, query/hash, tokens, and org IDs', () => {
  for (const badUrl of [undefined, '', 'not-a-url']) {
    assert.throws(
      () => parseGrafanaConfig({ GRAFANA_URL: badUrl, GRAFANA_TOKEN: 'tok' }),
      {
        name: 'TypeError',
        message: /Set GRAFANA_URL to the Grafana HTTPS base URL/,
      },
    )
  }

  for (const unsafeUrl of [
    'http://grafana.example.com',
    'ftp://localhost:3000',
    'https://user@grafana.example.com',
    'https://user:pass@grafana.example.com',
    'https://grafana.example.com?foo=bar',
    'https://grafana.example.com#section',
  ]) {
    assert.throws(
      () =>
        parseGrafanaConfig({ GRAFANA_URL: unsafeUrl, GRAFANA_TOKEN: 'tok' }),
      {
        name: 'TypeError',
        message: /Use HTTPS without URL credentials/,
      },
    )
  }

  for (const badToken of [
    undefined,
    '',
    'tok en',
    'tok\ten',
    'a'.repeat(16_385),
  ]) {
    assert.throws(
      () =>
        parseGrafanaConfig({
          GRAFANA_URL: 'https://grafana.example.com',
          GRAFANA_TOKEN: badToken,
        }),
      {
        name: 'TypeError',
        message: /Grafana authentication is missing or invalid/,
      },
    )
  }

  for (const badOrgId of ['', '0', '-1', 'abc', '12345678901']) {
    assert.throws(
      () =>
        parseGrafanaConfig({
          GRAFANA_URL: 'https://grafana.example.com',
          GRAFANA_TOKEN: 'tok',
          GRAFANA_ORG_ID: badOrgId,
        }),
      {
        name: 'TypeError',
        message: /Grafana organization is invalid/,
      },
    )
  }
})

test('buildGrafanaRequest builds requests for all supported tools', () => {
  assert.deepEqual(buildGrafanaRequest('search_dashboards', {}), {
    __proto__: null,
    path: 'api/search',
    params: {
      query: '',
      type: 'dash-db',
      limit: '50',
      page: '1',
    },
  })

  assert.deepEqual(
    buildGrafanaRequest('search_dashboards', {
      query: 'latency',
      limit: 10,
      page: 3,
    }),
    {
      __proto__: null,
      path: 'api/search',
      params: {
        query: 'latency',
        type: 'dash-db',
        limit: '10',
        page: '3',
      },
    },
  )

  assert.deepEqual(buildGrafanaRequest('get_dashboard', { uid: 'dash-1' }), {
    __proto__: null,
    path: 'api/dashboards/uid/dash-1',
    params: {},
  })

  assert.deepEqual(buildGrafanaRequest('list_datasources', {}), {
    __proto__: null,
    path: 'api/datasources',
    params: {},
  })

  assert.deepEqual(
    buildGrafanaRequest('query_prometheus', {
      datasourceUid: 'prom_1',
      query: 'up',
    }),
    {
      __proto__: null,
      path: 'api/datasources/proxy/uid/prom_1/api/v1/query',
      params: {
        query: 'up',
        timeout: GRAFANA_METRICS_TIMEOUT,
        limit: String(GRAFANA_MAX_METRIC_RESULTS),
      },
      datasourceUid: 'prom_1',
      datasourceType: 'prometheus',
    },
  )

  assert.deepEqual(
    buildGrafanaRequest('query_prometheus', {
      datasourceUid: 'prom_1',
      query: 'up',
      time: 1_700_000_000,
    }),
    {
      __proto__: null,
      path: 'api/datasources/proxy/uid/prom_1/api/v1/query',
      params: {
        query: 'up',
        timeout: GRAFANA_METRICS_TIMEOUT,
        limit: String(GRAFANA_MAX_METRIC_RESULTS),
        time: '1700000000',
      },
      datasourceUid: 'prom_1',
      datasourceType: 'prometheus',
    },
  )

  assert.deepEqual(
    buildGrafanaRequest('query_prometheus_range', {
      datasourceUid: 'prom_1',
      query: 'up',
      start: 100,
      end: 200,
      step: 10,
    }),
    {
      __proto__: null,
      path: 'api/datasources/proxy/uid/prom_1/api/v1/query_range',
      params: {
        query: 'up',
        start: '100',
        end: '200',
        step: '10',
        timeout: GRAFANA_METRICS_TIMEOUT,
        limit: String(GRAFANA_MAX_METRIC_RESULTS),
      },
      datasourceUid: 'prom_1',
      datasourceType: 'prometheus',
    },
  )

  assert.deepEqual(
    buildGrafanaRequest('search_traces', {
      datasourceUid: 'tempo_1',
      query: '{status=error}',
      start: 1000,
      end: 2000,
    }),
    {
      __proto__: null,
      path: 'api/datasources/proxy/uid/tempo_1/api/search',
      params: {
        q: '{status=error}',
        start: '1000',
        end: '2000',
        limit: '20',
      },
      datasourceUid: 'tempo_1',
      datasourceType: 'tempo',
    },
  )

  assert.deepEqual(
    buildGrafanaRequest('search_traces', {
      datasourceUid: 'tempo_1',
      query: '{status=error}',
      start: 1000,
      end: 2000,
      limit: 5,
    }),
    {
      __proto__: null,
      path: 'api/datasources/proxy/uid/tempo_1/api/search',
      params: {
        q: '{status=error}',
        start: '1000',
        end: '2000',
        limit: '5',
      },
      datasourceUid: 'tempo_1',
      datasourceType: 'tempo',
    },
  )

  const traceId = '0123456789abcdef0123456789abcdef'
  assert.deepEqual(
    buildGrafanaRequest('get_trace', { datasourceUid: 'tempo_1', traceId }),
    {
      __proto__: null,
      path: `api/datasources/proxy/uid/tempo_1/api/traces/${traceId}`,
      params: {},
      datasourceUid: 'tempo_1',
      datasourceType: 'tempo',
    },
  )
})

test('buildGrafanaRequest rejects unknown tools, invalid schemas, and invalid time windows', () => {
  assert.throws(() => buildGrafanaRequest('unknown_tool', {}), {
    name: 'TypeError',
    message: /Unknown Grafana tool/,
  })

  assert.throws(
    () => buildGrafanaRequest('list_datasources', { extra: true }),
    {
      name: 'TypeError',
      message: /Grafana tool arguments are invalid/,
    },
  )

  assert.throws(
    () =>
      buildGrafanaRequest('query_prometheus_range', {
        datasourceUid: 'prom_1',
        query: 'up',
        start: 200,
        end: 100,
        step: 10,
      }),
    {
      name: 'RangeError',
      message: /Grafana query window is invalid/,
    },
  )

  assert.throws(
    () =>
      buildGrafanaRequest('query_prometheus_range', {
        datasourceUid: 'prom_1',
        query: 'up',
        start: 0,
        end: GRAFANA_MAX_RANGE_SECONDS + 1,
        step: 60,
      }),
    {
      name: 'RangeError',
      message: /Grafana query window is invalid/,
    },
  )

  assert.throws(
    () =>
      buildGrafanaRequest('query_prometheus_range', {
        datasourceUid: 'prom_1',
        query: 'up',
        start: 0,
        end: 10_001,
        step: 1,
      }),
    {
      name: 'RangeError',
      message: /Grafana range exceeds 10001 samples per series/,
    },
  )

  assert.throws(
    () =>
      buildGrafanaRequest('search_traces', {
        datasourceUid: 'tempo_1',
        query: '{status=error}',
        start: 0,
        end: 86_401,
      }),
    {
      name: 'RangeError',
      message: /Grafana query window is invalid/,
    },
  )
})
