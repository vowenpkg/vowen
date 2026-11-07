import { Buffer } from 'node:buffer'

import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { httpRequest } from '@fleet/lib-stable/http-request'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { GRAFANA_MAX_METRIC_RESULTS } from './tools.mts'
import { buildGrafanaRequest, parseGrafanaConfig } from './requests.mts'

import type { HttpResponse } from '@fleet/lib-stable/http-request'
import type { GrafanaConfig, GrafanaRequest } from './requests.mts'
import type { McpRequestContext, McpToolResult } from '../protocol.mts'

export const GRAFANA_MAX_RESPONSE_BYTES = 4 * 1024 * 1024
export const GRAFANA_REQUEST_TIMEOUT_MS = 20_000

async function readGrafanaJson(
  config: GrafanaConfig,
  request: GrafanaRequest,
  signal: AbortSignal,
): Promise<unknown> {
  const url = new URL(`${config.baseUrl}/${request.path}`)
  url.search = new URLSearchParams(request.params).toString()
  const requestSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(GRAFANA_REQUEST_TIMEOUT_MS),
  ])
  let response: HttpResponse
  try {
    response = await httpRequest(url.href, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Accept-Encoding': 'identity',
        Authorization: `Bearer ${config.token}`,
        ...(config.orgId ? { 'X-Grafana-Org-Id': config.orgId } : {}),
      },
      followRedirects: false,
      retries: 0,
      stream: true,
      timeout: GRAFANA_REQUEST_TIMEOUT_MS,
      signal: requestSignal,
    })
  } catch {
    throw new Error(
      'Grafana request failed or exceeded its time or size limit. Check connectivity and use a narrower query.',
    )
  }
  const body = response.rawResponse
  if (!response.ok) {
    body?.destroy()
    throw new Error(
      `Grafana returned HTTP ${response.status}. Check the configured URL, bearer token and read permissions. Redirects are not followed.`,
    )
  }
  const encoding = response.headers['content-encoding']
  if (!body || (encoding !== undefined && encoding !== 'identity')) {
    body?.destroy()
    throw new Error(
      'Grafana returned an unsupported response encoding. Configure the gateway to honor Accept-Encoding: identity.',
    )
  }
  const abortBody = (): void => {
    body.destroy(new Error('Grafana response was aborted.'))
  }
  requestSignal.addEventListener('abort', abortBody, { once: true })
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    requestSignal.throwIfAborted()
    for await (const chunk of body) {
      if (!Buffer.isBuffer(chunk)) {
        throw new TypeError('Invalid response chunk.')
      }
      bytes += chunk.length
      if (bytes > GRAFANA_MAX_RESPONSE_BYTES) {
        throw new RangeError('Response size exceeded.')
      }
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'))
  } catch {
    body.destroy()
    throw new Error(
      'Grafana response failed validation or exceeded its time or size limit. Check the endpoint and narrow the query.',
    )
  } finally {
    requestSignal.removeEventListener('abort', abortBody)
  }
}

export function validateGrafanaDatasource(
  value: unknown,
  request: GrafanaRequest,
): void {
  if (
    !isPlainObject(value) ||
    value['uid'] !== request.datasourceUid ||
    value['type'] !== request.datasourceType
  ) {
    throw new TypeError(
      'Grafana datasource does not match the required UID and type. Choose a datasource returned by list_datasources.',
    )
  }
}

export function formatGrafanaData(name: string, value: unknown): unknown {
  if (name === 'list_datasources') {
    if (!Array.isArray(value) || !value.every(isPlainObject)) {
      throw new TypeError(
        'Grafana datasource response is invalid. Retry datasource discovery.',
      )
    }
    return value.map(item => ({
      __proto__: null,
      uid: item['uid'],
      name: item['name'],
      type: item['type'],
      isDefault: item['isDefault'],
    }))
  }
  if (name === 'query_prometheus' || name === 'query_prometheus_range') {
    if (!isPlainObject(value) || value['status'] !== 'success') {
      throw new Error(
        'Grafana metrics query failed. Check PromQL syntax, datasource permissions and query limits.',
      )
    }
    const data = value['data']
    if (
      isPlainObject(data) &&
      Array.isArray(data['result']) &&
      data['result'].length > GRAFANA_MAX_METRIC_RESULTS
    ) {
      throw new RangeError(
        `Grafana metrics response exceeds ${GRAFANA_MAX_METRIC_RESULTS} results. Narrow the PromQL selector or aggregate its results.`,
      )
    }
  }
  return value
}

export async function callGrafanaTool(
  name: string,
  args: Record<string, unknown>,
  options: { readonly context?: McpRequestContext | undefined } = {},
): Promise<McpToolResult> {
  const request = buildGrafanaRequest(name, args)
  const config = parseGrafanaConfig({
    GRAFANA_URL: getEnvValue('GRAFANA_URL'),
    GRAFANA_TOKEN: getEnvValue('GRAFANA_TOKEN'),
    GRAFANA_ORG_ID: getEnvValue('GRAFANA_ORG_ID'),
  })
  const deadline = AbortSignal.timeout(30_000)
  const signal = options.context
    ? AbortSignal.any([options.context.signal, deadline])
    : deadline
  if (request.datasourceUid) {
    const datasource = await readGrafanaJson(
      config,
      {
        path: `api/datasources/uid/${request.datasourceUid}`,
        params: {},
      },
      signal,
    )
    validateGrafanaDatasource(datasource, request)
  }
  const data = formatGrafanaData(
    name,
    await readGrafanaJson(config, request, signal),
  )
  const content: McpToolResult['content'] = [
    { type: 'text', text: JSON.stringify(data) },
  ]
  const result = { __proto__: null, content }
  return result
}
