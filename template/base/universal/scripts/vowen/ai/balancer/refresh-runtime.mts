import process from 'node:process'
import type { ServerResponse } from 'node:http'
import {
  balancerSourceFingerprint,
  validateBalancerSource,
} from './refresh-source.mts'
import type {
  BalancerSourceCache,
  BalancerUpdatePolicy,
} from './refresh-source.mts'
import {
  clearBalancerRefreshRequest,
  hasBalancerRefreshRequest,
} from './refresh-state.mts'
import type { BalancerRefreshHealth } from './refresh-state.mts'

export interface BalancerRefreshController {
  isDraining: () => boolean
  health: () => BalancerRefreshHealth
  shutdown: () => void
  start: () => void
  stop: () => void
  tick: () => Promise<void>
  track: (response: ServerResponse) => void
}

export async function createBalancerRefresh(config: {
  onDrain?: (() => void) | undefined
  onIdle: () => void
  policy: BalancerUpdatePolicy
  supervised: boolean
  fingerprint?: (() => Promise<string>) | undefined
  request?: ((health: BalancerRefreshHealth) => Promise<boolean>) | undefined
  clear?: ((instance: string) => Promise<void>) | undefined
  notify?: ((message: string) => void) | undefined
  intervalMs?: number | undefined
  validate?: (() => Promise<boolean>) | undefined
}): Promise<BalancerRefreshController> {
  const cache: BalancerSourceCache = new Map()
  const fingerprint =
    config.fingerprint ?? (() => balancerSourceFingerprint({ cache }))
  const readRequest = config.request ?? hasBalancerRefreshRequest
  const instance = process.getBuiltinModule('node:crypto').randomUUID()
  const initial = await fingerprint()
  let active = 0
  let pending = false
  let stopping = false
  let candidate = initial
  let stable = 0
  let notified: string | undefined
  let validated: string | undefined
  let source: BalancerRefreshHealth['source'] = 'current'
  let timer: ReturnType<typeof setInterval> | undefined
  let checking = false
  let shutdownRequested = false
  let explicitRequested = false
  function health(): BalancerRefreshHealth {
    return {
      activeRequests: active,
      fingerprint: initial,
      instance,
      pending,
      pid: process.pid,
      policy: config.policy,
      source,
      supervised: config.supervised,
    }
  }
  function idle(): void {
    if (!pending || active !== 0 || stopping) {
      return
    }
    if (!shutdownRequested && (stable < 2 || validated !== candidate)) {
      return
    }
    stopping = true
    void (async () => {
      if (!shutdownRequested) {
        const final = await fingerprint()
        if (final !== candidate) {
          candidate = final
          stable = 1
          stopping = false
          return
        }
      }
      if (active !== 0) {
        stopping = false
        return
      }
      await (config.clear ?? clearBalancerRefreshRequest)(instance)
      if (active !== 0) {
        stopping = false
        return
      }
      stop()
      config.onIdle()
    })().catch(() => {
      source = 'unavailable'
      stable = 0
      stopping = false
    })
  }
  function shutdown(): void {
    if (!shutdownRequested) {
      shutdownRequested = true
      config.onDrain?.()
    }
    pending = true
    idle()
  }
  function track(response: ServerResponse): void {
    active += 1
    let finished = false
    function finish(): void {
      if (finished) {
        return
      }
      finished = true
      active -= 1
      idle()
    }
    response.once('finish', finish)
    response.once('close', finish)
  }
  async function considerRefresh(
    next: string,
    options: { requested?: boolean | undefined } = {},
  ): Promise<void> {
    const safeOptions = { __proto__: null, ...options }
    const { requested } = safeOptions
    if (config.supervised && (requested || config.policy === 'auto')) {
      if (validated !== next) {
        if (!(await (config.validate ?? validateBalancerSource)())) {
          source = 'unavailable'
          return
        }
        if ((await fingerprint()) !== next) {
          stable = 0
          source = 'unavailable'
          return
        }
        validated = next
      }
      pending = true
      idle()
    } else if (notified !== next) {
      notified = next
      config.notify?.(
        config.supervised
          ? 'AI balancer source changed; run pnpm run ai-balancer:refresh to load it after active requests finish.'
          : 'AI balancer source changed; install its service before refreshing so a supervisor starts the replacement.',
      )
    }
  }
  async function tick(): Promise<void> {
    if (checking || stopping) {
      return
    }
    checking = true
    try {
      const requested = explicitRequested || (await readRequest(health()))
      explicitRequested = requested
      if (config.policy === 'disable' && !requested) {
        return
      }
      const next = await fingerprint()
      stable = next === candidate ? stable + 1 : 1
      candidate = next
      source = next === initial ? 'current' : 'available'
      if (next === initial && !requested && !shutdownRequested) {
        pending = false
      }
      if (stable < 2) {
        return
      }
      if (!requested && next === initial) {
        return
      }
      await considerRefresh(next, { requested })
    } catch {
      stable = 0
      source = 'unavailable'
    } finally {
      checking = false
    }
  }
  function start(): void {
    if (timer) {
      return
    }
    timer = setInterval(() => {
      void tick()
    }, config.intervalMs ?? 30_000)
    timer.unref()
  }
  function stop(): void {
    if (timer) {
      clearInterval(timer)
    }
    timer = undefined
  }
  return {
    health,
    isDraining: () => shutdownRequested,
    shutdown,
    start,
    stop,
    tick,
    track,
  }
}
