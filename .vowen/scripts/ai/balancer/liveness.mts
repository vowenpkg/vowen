import { getBuiltin } from '../../../../packages/ai/catalog/hooks/vowen/_shared/builtin-module.mts'
import {
  readLatencyStore,
  recordServeSample,
  writeLatencyStore,
} from '../../balancer/latency.mts'
import { judgeLiveness, SERVE_BUDGET_MS } from '../../balancer/liveness.mts'
import type { BalancerLiveness } from '../../balancer/liveness.mts'
import { readBalancerRefreshHealth } from './refresh/state.mts'

// oxlint-disable-next-line typescript/consistent-type-imports -- module type
type NodeHttp = typeof import('node:http')

export const BALANCER_PORT = 7778
const HEALTH_URL = `http://localhost:${BALANCER_PORT}/health`
const MODELS_URL = `http://localhost:${BALANCER_PORT}/v1/models`
const ANTHROPIC_VERSION = '2023-06-01'
const PROBE_TIMEOUT_MS = 250

export interface ServeProbe {
  readonly served: boolean
  readonly serveMs?: number | undefined
}

export async function probeHealth(): Promise<boolean> {
  const http = getBuiltin<NodeHttp>('node:http')
  return new Promise<boolean>(resolve => {
    const req = http.get(HEALTH_URL, { timeout: PROBE_TIMEOUT_MS }, res => {
      res.resume()
      resolve((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
  })
}

/**
 * GET /v1/models performs no inference; any HTTP response proves serving.
 */
export async function probeServes(): Promise<ServeProbe> {
  const http = getBuiltin<NodeHttp>('node:http')
  const startedAt = Date.now()
  return new Promise<ServeProbe>(resolve => {
    const req = http.get(
      MODELS_URL,
      {
        headers: { 'anthropic-version': ANTHROPIC_VERSION },
        timeout: SERVE_BUDGET_MS,
      },
      res => {
        res.resume()
        resolve({ served: true, serveMs: Date.now() - startedAt })
      },
    )
    req.on('error', () => resolve({ served: false }))
    req.on('timeout', () => {
      req.destroy()
      resolve({ served: false })
    })
  })
}

export async function observeLiveness(
  options: { healthOk?: boolean | undefined } = {},
): Promise<BalancerLiveness> {
  const healthOk = options.healthOk ?? (await probeHealth())
  const probe: ServeProbe = healthOk ? await probeServes() : { served: false }
  if (!probe.served || typeof probe.serveMs !== 'number') {
    return judgeLiveness({ healthOk, served: probe.served })
  }
  const folded = recordServeSample(readLatencyStore(), probe.serveMs)
  writeLatencyStore(folded.store)
  return judgeLiveness({
    baselineMs: folded.baselineMs,
    breachStreak: folded.streak,
    healthOk,
    served: true,
    serveMs: probe.serveMs,
  })
}

export async function observeBalancerReadiness(): Promise<
  BalancerLiveness | 'refreshing'
> {
  const refresh = await readBalancerRefreshHealth()
  if (refresh?.pending) {
    return 'refreshing'
  }
  return observeLiveness({
    healthOk: refresh === undefined ? undefined : true,
  })
}
