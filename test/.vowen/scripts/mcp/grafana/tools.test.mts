import assert from 'node:assert/strict'
import test from 'node:test'

import { Value } from '@sinclair/typebox/value'

import {
  GRAFANA_MAX_METRIC_RESULTS,
  GRAFANA_MAX_RANGE_SECONDS,
  GRAFANA_METRICS_TIMEOUT,
  GRAFANA_TOOLS,
  GrafanaDashboardSchema,
  GrafanaDatasourcesSchema,
  GrafanaPrometheusSchema,
  GrafanaRangeSchema,
  GrafanaSearchSchema,
  GrafanaTraceSchema,
  GrafanaTraceSearchSchema,
} from '../../../../../.vowen/scripts/mcp/grafana/tools.mts'

test('exports Grafana constants and read-only tool definitions', () => {
  assert.equal(GRAFANA_MAX_METRIC_RESULTS, 100)
  assert.equal(GRAFANA_METRICS_TIMEOUT, '15s')
  assert.equal(GRAFANA_MAX_RANGE_SECONDS, 604_800)

  assert.deepEqual(
    GRAFANA_TOOLS.map(tool => tool.name),
    [
      'search_dashboards',
      'get_dashboard',
      'list_datasources',
      'query_prometheus',
      'query_prometheus_range',
      'search_traces',
      'get_trace',
    ],
  )

  for (const tool of GRAFANA_TOOLS) {
    assert.ok(tool.description.length > 0)
    assert.deepEqual(tool.annotations, {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: true,
    })
  }
})

test('validates Grafana search, dashboard, and datasource schemas', () => {
  assert.equal(Value.Check(GrafanaSearchSchema, {}), true)
  assert.equal(
    Value.Check(GrafanaSearchSchema, { query: 'latency', limit: 50, page: 2 }),
    true,
  )
  assert.equal(Value.Check(GrafanaSearchSchema, { limit: 0 }), false)
  assert.equal(Value.Check(GrafanaSearchSchema, { page: 0 }), false)
  assert.equal(Value.Check(GrafanaSearchSchema, { extra: true }), false)

  assert.equal(Value.Check(GrafanaDashboardSchema, { uid: 'dash_1-a' }), true)
  assert.equal(Value.Check(GrafanaDashboardSchema, { uid: '' }), false)
  assert.equal(Value.Check(GrafanaDashboardSchema, { uid: 'bad uid!' }), false)
  assert.equal(
    Value.Check(GrafanaDashboardSchema, { uid: 'ok', extra: 1 }),
    false,
  )

  assert.equal(Value.Check(GrafanaDatasourcesSchema, {}), true)
  assert.equal(Value.Check(GrafanaDatasourcesSchema, { extra: 1 }), false)
})

test('validates Grafana Prometheus and Tempo schemas', () => {
  assert.equal(
    Value.Check(GrafanaPrometheusSchema, {
      datasourceUid: 'prom-1',
      query: 'up',
    }),
    true,
  )
  assert.equal(
    Value.Check(GrafanaPrometheusSchema, {
      datasourceUid: 'prom-1',
      query: 'up',
      time: 1_700_000_000.5,
    }),
    true,
  )
  assert.equal(
    Value.Check(GrafanaPrometheusSchema, {
      datasourceUid: 'prom-1',
      query: '',
    }),
    false,
  )
  assert.equal(
    Value.Check(GrafanaPrometheusSchema, {
      datasourceUid: 'prom-1',
      query: 'up',
      time: -1,
    }),
    false,
  )

  assert.equal(
    Value.Check(GrafanaRangeSchema, {
      datasourceUid: 'prom-1',
      query: 'rate(http_requests_total[5m])',
      start: 100,
      end: 200,
      step: 15,
    }),
    true,
  )
  assert.equal(
    Value.Check(GrafanaRangeSchema, {
      datasourceUid: 'prom-1',
      query: 'up',
      start: 100,
      end: 200,
      step: 0,
    }),
    false,
  )
  assert.equal(
    Value.Check(GrafanaRangeSchema, {
      datasourceUid: 'prom-1',
      query: 'up',
      start: 100,
      end: 200,
      step: GRAFANA_MAX_RANGE_SECONDS + 1,
    }),
    false,
  )

  assert.equal(
    Value.Check(GrafanaTraceSearchSchema, {
      datasourceUid: 'tempo_1',
      query: '{ resource.service.name = "api" }',
      start: 1000,
      end: 2000,
      limit: 10,
    }),
    true,
  )
  assert.equal(
    Value.Check(GrafanaTraceSearchSchema, {
      datasourceUid: 'tempo_1',
      query: '{}',
      start: 1000.5,
      end: 2000,
    }),
    false,
  )

  assert.equal(
    Value.Check(GrafanaTraceSchema, {
      datasourceUid: 'tempo_1',
      traceId: '0123456789abcdefABCDEF0123456789',
    }),
    true,
  )
  assert.equal(
    Value.Check(GrafanaTraceSchema, {
      datasourceUid: 'tempo_1',
      traceId: 'short',
    }),
    false,
  )
})
