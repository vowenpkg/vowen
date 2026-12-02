import { Value } from '@sinclair/typebox/value'

import {
  GRAFANA_MAX_METRIC_RESULTS,
  GRAFANA_MAX_RANGE_SECONDS,
  GRAFANA_METRICS_TIMEOUT,
  GrafanaDashboardSchema,
  GrafanaDatasourcesSchema,
  GrafanaPrometheusSchema,
  GrafanaRangeSchema,
  GrafanaSearchSchema,
  GrafanaTraceSchema,
  GrafanaTraceSearchSchema,
} from './tools.mts'

import type { Static, TSchema } from '@sinclair/typebox'

export interface GrafanaRequest {
  readonly path: string
  readonly params: Record<string, string>
  readonly datasourceUid?: string | undefined
  readonly datasourceType?: 'prometheus' | 'tempo' | undefined
}

export interface GrafanaConfig {
  readonly baseUrl: string
  readonly token: string
  readonly orgId?: string | undefined
}

export function parseGrafanaConfig(
  env: Readonly<Record<string, string | undefined>>,
): GrafanaConfig {
  let url: URL
  try {
    url = new URL(env['GRAFANA_URL'] ?? '')
  } catch {
    throw new TypeError(
      'Grafana configuration is invalid. Set GRAFANA_URL to the Grafana HTTPS base URL.',
    )
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new TypeError(
      'Grafana configuration is invalid. Use HTTPS without URL credentials, query parameters or fragments; HTTP is allowed on loopback only.',
    )
  }
  const token = env['GRAFANA_TOKEN']
  if (!token || token.length > 16_384 || /\s/.test(token)) {
    throw new TypeError(
      'Grafana authentication is missing or invalid. Set GRAFANA_TOKEN to a bearer token without whitespace.',
    )
  }
  const orgId = env['GRAFANA_ORG_ID']
  if (orgId !== undefined && !/^[1-9][0-9]{0,9}$/.test(orgId)) {
    throw new TypeError(
      'Grafana organization is invalid. Set GRAFANA_ORG_ID to a positive integer or leave it unset.',
    )
  }
  const config = {
    __proto__: null,
    baseUrl: url.href.replace(/\/$/, ''),
    token,
    orgId,
  }
  return config
}

function grafanaArguments<T extends TSchema>(
  schema: T,
  args: Record<string, unknown>,
): Static<T> {
  if (!Value.Check(schema, args)) {
    throw new TypeError(
      'Grafana tool arguments are invalid. Follow the tool input schema; additional arguments are not accepted.',
    )
  }
  return args
}

function assertGrafanaWindow(
  start: number,
  end: number,
  maximum: number,
): void {
  if (end < start || end - start > maximum) {
    throw new RangeError(
      'Grafana query window is invalid. End must follow start within the tool time limit.',
    )
  }
}

function grafanaProxyRequest(
  uid: string,
  type: 'prometheus' | 'tempo',
  suffix: string,
  params: Record<string, string>,
): GrafanaRequest {
  const request = {
    __proto__: null,
    path: `api/datasources/proxy/uid/${uid}/${suffix}`,
    params,
    datasourceUid: uid,
    datasourceType: type,
  }
  return request
}

export function buildGrafanaRequest(
  name: string,
  args: Record<string, unknown>,
): GrafanaRequest {
  switch (name) {
    case 'search_dashboards': {
      const input = grafanaArguments(GrafanaSearchSchema, args)
      const request = {
        __proto__: null,
        path: 'api/search',
        params: {
          query: input.query ?? '',
          type: 'dash-db',
          limit: String(input.limit ?? 50),
          page: String(input.page ?? 1),
        },
      }
      return request
    }
    case 'get_dashboard': {
      const input = grafanaArguments(GrafanaDashboardSchema, args)
      const request = {
        __proto__: null,
        path: `api/dashboards/uid/${input.uid}`,
        params: {},
      }
      return request
    }
    case 'list_datasources': {
      grafanaArguments(GrafanaDatasourcesSchema, args)
      const request = { __proto__: null, path: 'api/datasources', params: {} }
      return request
    }
    case 'query_prometheus': {
      const input = grafanaArguments(GrafanaPrometheusSchema, args)
      return grafanaProxyRequest(
        input.datasourceUid,
        'prometheus',
        'api/v1/query',
        {
          query: input.query,
          timeout: GRAFANA_METRICS_TIMEOUT,
          limit: String(GRAFANA_MAX_METRIC_RESULTS),
          ...(input.time === undefined ? {} : { time: String(input.time) }),
        },
      )
    }
    case 'query_prometheus_range': {
      const input = grafanaArguments(GrafanaRangeSchema, args)
      assertGrafanaWindow(input.start, input.end, GRAFANA_MAX_RANGE_SECONDS)
      if (Math.floor((input.end - input.start) / input.step) + 1 > 10_001) {
        throw new RangeError(
          'Grafana range exceeds 10001 samples per series. Increase step or narrow the query window.',
        )
      }
      return grafanaProxyRequest(
        input.datasourceUid,
        'prometheus',
        'api/v1/query_range',
        {
          query: input.query,
          start: String(input.start),
          end: String(input.end),
          step: String(input.step),
          timeout: GRAFANA_METRICS_TIMEOUT,
          limit: String(GRAFANA_MAX_METRIC_RESULTS),
        },
      )
    }
    case 'search_traces': {
      const input = grafanaArguments(GrafanaTraceSearchSchema, args)
      assertGrafanaWindow(input.start, input.end, 86_400)
      return grafanaProxyRequest(input.datasourceUid, 'tempo', 'api/search', {
        q: input.query,
        start: String(input.start),
        end: String(input.end),
        limit: String(input.limit ?? 20),
      })
    }
    case 'get_trace': {
      const input = grafanaArguments(GrafanaTraceSchema, args)
      return grafanaProxyRequest(
        input.datasourceUid,
        'tempo',
        `api/traces/${input.traceId}`,
        {},
      )
    }
    default: {
      throw new TypeError(
        'Unknown Grafana tool. Select a named tool from tools/list.',
      )
    }
  }
}
