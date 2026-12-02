#!/usr/bin/env node
/**
 * @file Probe Socket PURL and Malware Filter API endpoints
 *   (`/v1/packages/malware/filter`, `/v1/packages/malware/checks`, `/batch`)
 *   using native `fetch` with structured `--json` output (zero raw `curl`).
 */

import process from 'node:process'

import { isMainModule, runMain } from '../../packages/check/codify/runtime.mts'
import type { ScriptMeta } from '../../packages/check/codify/runtime.mts'
import { createStateMachine } from '../../src/vowen/state-machine.mts'

export const DEFAULT_SOCKET_PURL_BASE = 'https://purl-api.socket.dev'
export const DEFAULT_SAMPLE_PURL = 'pkg:npm/lodash@4.17.21'
export const DEFAULT_PROBE_TIMEOUT_MS = 10_000

export const SOCKET_PROBE_STATES = Object.freeze({
  IDLE: 'idle',
  PROBING: 'probing',
  HEALTHY: 'healthy',
  DEGRADED: 'degraded',
  UNREACHABLE: 'unreachable',
} as const)

export type SocketProbeState =
  (typeof SOCKET_PROBE_STATES)[keyof typeof SOCKET_PROBE_STATES]

export const SOCKET_PROBE_TRANSITIONS: Readonly<
  Record<SocketProbeState, readonly SocketProbeState[]>
> = Object.freeze({
  idle: ['probing'],
  probing: ['healthy', 'degraded', 'unreachable'],
  healthy: [],
  degraded: [],
  unreachable: [],
})

export interface EndpointSpec {
  readonly id: 'malware-filter' | 'malware-checks' | 'batch'
  readonly path: string
  readonly method: 'GET' | 'POST'
  readonly body?: string
}

export interface EndpointProbeResult {
  readonly id: EndpointSpec['id']
  readonly url: string
  readonly method: 'GET' | 'POST'
  readonly ok: boolean
  readonly status: number | null
  readonly durationMs: number
  readonly contentType?: string
  readonly error?: string
}

export interface SocketApiProbeReport {
  readonly ok: boolean
  readonly state: SocketProbeState
  readonly baseUrl: string
  readonly samplePurl: string
  readonly endpoints: readonly EndpointProbeResult[]
}

export interface SocketProbeOptions {
  readonly baseUrl?: string
  readonly samplePurl?: string
  readonly timeoutMs?: number
  readonly fetchImpl?: typeof fetch
}

export function buildEndpointSpecs(
  samplePurl: string,
): readonly EndpointSpec[] {
  return [
    {
      id: 'malware-filter',
      path: '/v1/packages/malware/filter',
      method: 'GET',
    },
    {
      id: 'malware-checks',
      path: '/v1/packages/malware/checks',
      method: 'POST',
      body: JSON.stringify({ packages: [{ purl: samplePurl }] }),
    },
    {
      id: 'batch',
      path: '/batch?alerts=true&purlErrors=true',
      method: 'POST',
      body: JSON.stringify({ components: [{ purl: samplePurl }] }),
    },
  ]
}

async function probeEndpoint(
  baseUrl: string,
  spec: EndpointSpec,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<EndpointProbeResult> {
  const url = `${baseUrl.replace(/\/+$/u, '')}${spec.path}`
  const started = performance.now()
  try {
    const response = await fetchImpl(url, {
      method: spec.method,
      headers:
        spec.method === 'POST'
          ? {
              'content-type': 'application/json',
              accept: 'application/json',
            }
          : { accept: 'application/octet-stream, application/json' },
      ...(spec.body !== undefined ? { body: spec.body } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const durationMs = Math.round(performance.now() - started)
    const contentType = response.headers.get('content-type') ?? undefined
    void response.body?.cancel().catch(() => undefined)
    const ok = response.status >= 200 && response.status < 300
    return {
      id: spec.id,
      url,
      method: spec.method,
      ok,
      status: response.status,
      durationMs,
      ...(contentType ? { contentType } : {}),
      ...(ok ? {} : { error: `HTTP ${response.status}` }),
    }
  } catch (error) {
    const durationMs = Math.round(performance.now() - started)
    return {
      id: spec.id,
      url,
      method: spec.method,
      ok: false,
      status: null,
      durationMs,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export async function probeSocketApis(
  options: SocketProbeOptions = {},
): Promise<SocketApiProbeReport> {
  const baseUrl = options.baseUrl ?? DEFAULT_SOCKET_PURL_BASE
  const samplePurl = options.samplePurl ?? DEFAULT_SAMPLE_PURL
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  const fetchImpl = options.fetchImpl ?? fetch

  const fsm = createStateMachine(
    SOCKET_PROBE_STATES.IDLE,
    SOCKET_PROBE_TRANSITIONS,
  )
  fsm.transition(SOCKET_PROBE_STATES.PROBING)

  const specs = buildEndpointSpecs(samplePurl)
  const endpoints = await Promise.all(
    specs.map(spec => probeEndpoint(baseUrl, spec, timeoutMs, fetchImpl)),
  )

  const okCount = endpoints.filter(item => item.ok).length
  if (okCount === endpoints.length) {
    fsm.transition(SOCKET_PROBE_STATES.HEALTHY)
  } else if (okCount > 0) {
    fsm.transition(SOCKET_PROBE_STATES.DEGRADED)
  } else {
    fsm.transition(SOCKET_PROBE_STATES.UNREACHABLE)
  }

  return {
    ok: fsm.current() === SOCKET_PROBE_STATES.HEALTHY,
    state: fsm.current(),
    baseUrl,
    samplePurl,
    endpoints,
  }
}

function readFlag(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag)
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : undefined
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  fetchImpl?: typeof fetch,
): Promise<number> {
  const json = argv.includes('--json')
  const rawTimeout = readFlag(argv, '--timeout')
  const parsedTimeout = rawTimeout ? Number.parseInt(rawTimeout, 10) : undefined
  const timeoutMs =
    parsedTimeout !== undefined &&
    Number.isFinite(parsedTimeout) &&
    parsedTimeout > 0
      ? parsedTimeout
      : DEFAULT_PROBE_TIMEOUT_MS
  const baseUrl = readFlag(argv, '--base-url') ?? DEFAULT_SOCKET_PURL_BASE

  const report = await probeSocketApis({
    baseUrl,
    timeoutMs,
    ...(fetchImpl ? { fetchImpl } : {}),
  })
  if (json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(
      `[check-socket-apis] ${report.state} (${report.endpoints.filter(e => e.ok).length}/${report.endpoints.length} healthy)`,
    )
    for (const ep of report.endpoints) {
      const detail = ep.ok ? `HTTP ${ep.status}` : (ep.error ?? 'failed')
      console.log(
        `  ${ep.ok ? 'OK' : 'FAIL'} ${ep.id} (${ep.durationMs}ms): ${detail}`,
      )
    }
  }
  return report.ok ? 0 : 1
}

export const scriptMeta: ScriptMeta = {
  describe:
    'Probe Socket PURL and Malware Filter API endpoints (/v1/packages/malware/filter, /v1/packages/malware/checks, /batch)',
  help: 'Usage: node scripts/sec/check-socket-apis.mts [--json] [--timeout <ms>] [--base-url <url>]',
  json: 'native',
  intents: [
    'check socket malware api',
    'probe socket purl api',
    'test socket malware filter endpoint',
  ],
  replaces: ['curl https://purl-api.socket.dev/*'],
}

if (isMainModule(import.meta.url)) {
  runMain(main, scriptMeta)
}
