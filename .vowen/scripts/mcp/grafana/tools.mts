import { Type } from '@sinclair/typebox'

import type { McpToolDefinition } from '../protocol.mts'

export const GRAFANA_MAX_METRIC_RESULTS = 100
export const GRAFANA_METRICS_TIMEOUT = '15s'
export const GRAFANA_MAX_RANGE_SECONDS = 604_800

const uid = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: '^[A-Za-z0-9_-]+$',
})
const query = Type.String({ minLength: 1, maxLength: 4096 })
const timestamp = Type.Number({ minimum: 0, maximum: 253_402_300_799 })
const traceTimestamp = Type.Integer({ minimum: 0, maximum: 253_402_300_799 })
const limit = Type.Optional(Type.Integer({ minimum: 1, maximum: 100 }))
const annotations = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
  readOnlyHint: true,
}

export const GrafanaSearchSchema = Type.Object(
  {
    query: Type.Optional(Type.String({ maxLength: 256 })),
    limit,
    page: Type.Optional(Type.Integer({ minimum: 1, maximum: 10_000 })),
  },
  { additionalProperties: false },
)

export const GrafanaDashboardSchema = Type.Object(
  { uid },
  { additionalProperties: false },
)
export const GrafanaDatasourcesSchema = Type.Object(
  {},
  { additionalProperties: false },
)
export const GrafanaPrometheusSchema = Type.Object(
  {
    datasourceUid: uid,
    query,
    time: Type.Optional(timestamp),
  },
  { additionalProperties: false },
)
export const GrafanaRangeSchema = Type.Object(
  {
    datasourceUid: uid,
    query,
    start: timestamp,
    end: timestamp,
    step: Type.Number({ minimum: 1, maximum: GRAFANA_MAX_RANGE_SECONDS }),
  },
  { additionalProperties: false },
)
export const GrafanaTraceSearchSchema = Type.Object(
  {
    datasourceUid: uid,
    query,
    start: traceTimestamp,
    end: traceTimestamp,
    limit,
  },
  { additionalProperties: false },
)
export const GrafanaTraceSchema = Type.Object(
  {
    datasourceUid: uid,
    traceId: Type.String({ pattern: '^[a-fA-F0-9]{32}$' }),
  },
  { additionalProperties: false },
)

export const GRAFANA_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'search_dashboards',
    description:
      'Find Grafana dashboards by title. Returns at most 100 results per page; defaults to page 1 and 50 results.',
    inputSchema: GrafanaSearchSchema,
    annotations,
  },
  {
    name: 'get_dashboard',
    description:
      'Read a Grafana dashboard by UID, including panel expressions and variables.',
    inputSchema: GrafanaDashboardSchema,
    annotations,
  },
  {
    name: 'list_datasources',
    description:
      'List Grafana datasource UIDs, names and types for metrics and trace queries.',
    inputSchema: GrafanaDatasourcesSchema,
    annotations,
  },
  {
    name: 'query_prometheus',
    description: `Run an instant PromQL query through a Prometheus or Mimir datasource. Optional time is Unix seconds. Returns at most ${GRAFANA_MAX_METRIC_RESULTS} series.`,
    inputSchema: GrafanaPrometheusSchema,
    annotations,
  },
  {
    name: 'query_prometheus_range',
    description: `Run a PromQL range query. Start, end and step use seconds. Maximum range is 7 days, 10001 samples per series and ${GRAFANA_MAX_METRIC_RESULTS} series.`,
    inputSchema: GrafanaRangeSchema,
    annotations,
  },
  {
    name: 'search_traces',
    description:
      'Search a Tempo datasource with TraceQL. Start and end are Unix seconds within a 24-hour window. Returns at most 100 traces.',
    inputSchema: GrafanaTraceSearchSchema,
    annotations,
  },
  {
    name: 'get_trace',
    description: 'Read a Tempo trace by its 32-character hexadecimal trace ID.',
    inputSchema: GrafanaTraceSchema,
    annotations,
  },
]
