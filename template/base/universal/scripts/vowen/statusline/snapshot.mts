import { GAUGE_PROVIDERS } from '../spend/offload.mts'
import type { GaugeProvider, ProviderSpend } from '../spend/offload.mts'

export interface SpendSnapshot {
  measuredAtMs: number
  offload?: Readonly<Record<GaugeProvider, OffloadSpendFigure>> | undefined
  requests: number
  unpricedModelCount: number
  usd: number
  windowFromMs: number
}

/**
 * One provider's spend figures, as written into the snapshot for a SQLite-free
 * renderer. The local reading only: the credential-backed authoritative
 * figures that a human-initiated report opts into are not here, because the
 * snapshot is written on the statusline's cache-miss cadence and a keychain
 * prompt every few minutes is the prompt storm the statusline exists to avoid.
 */
export interface OffloadSpendFigure {
  quotaSource?: 'codex-api' | 'cached-rollout' | undefined
  authoritativeRemaining?: number | undefined
  authoritativeUsd?: number | undefined
  messages: number
  rateWindowMinutes?: number | undefined
  usd: number
  windowRequests: number
}

export function parseSpendSnapshot(raw: string): SpendSnapshot | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return undefined
  }
  const record = parsed as Record<string, unknown>
  const measuredAtMs = record['measuredAtMs']
  const usd = record['usd']
  const windowFromMs = record['windowFromMs']
  if (
    typeof measuredAtMs !== 'number' ||
    !Number.isFinite(measuredAtMs) ||
    typeof usd !== 'number' ||
    !Number.isFinite(usd) ||
    usd < 0 ||
    typeof windowFromMs !== 'number' ||
    !Number.isFinite(windowFromMs)
  ) {
    return undefined
  }
  const requests = record['requests']
  const unpricedModelCount = record['unpricedModelCount']
  const offload = parseOffloadFigures(record['offload'])
  return {
    measuredAtMs,
    ...(offload === undefined ? {} : { offload }),
    requests: typeof requests === 'number' ? requests : 0,
    unpricedModelCount:
      typeof unpricedModelCount === 'number' ? unpricedModelCount : 0,
    usd,
    windowFromMs,
  }
}

function parseOffloadFigures(value: unknown): SpendSnapshot['offload'] {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const result = {} as Record<GaugeProvider, OffloadSpendFigure>
  const record = value as Record<string, unknown>
  for (const provider of GAUGE_PROVIDERS) {
    const figure = record[provider]
    if (typeof figure !== 'object' || figure === null) {
      continue
    }
    const data = figure as Record<string, unknown>
    if (!hasProviderQuota(provider, data)) {
      continue
    }
    const remaining = nonnegativeFigure(data['authoritativeRemaining'])
    result[provider] = {
      messages: nonnegativeFigure(data['messages']) ?? 0,
      usd: nonnegativeFigure(data['usd']) ?? 0,
      windowRequests: nonnegativeFigure(data['windowRequests']) ?? 0,
      authoritativeRemaining:
        remaining !== undefined && remaining <= 1 ? remaining : undefined,
      authoritativeUsd: nonnegativeFigure(data['authoritativeUsd']),
      rateWindowMinutes: nonnegativeFigure(data['rateWindowMinutes']),
      quotaSource:
        data['quotaSource'] === 'cached-rollout' ||
        data['quotaSource'] === 'codex-api'
          ? data['quotaSource']
          : undefined,
    }
  }
  return result
}

function nonnegativeFigure(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined
}

function hasProviderQuota(
  provider: GaugeProvider,
  data: Record<string, unknown>,
): boolean {
  const remaining = nonnegativeFigure(data['authoritativeRemaining'])
  if (remaining !== undefined && remaining <= 1) {
    return true
  }
  if (provider === 'openai') {
    return true
  }
  return provider === 'fireworks-ai'
    ? nonnegativeFigure(data['usd']) !== undefined ||
        nonnegativeFigure(data['authoritativeUsd']) !== undefined
    : nonnegativeFigure(data['windowRequests']) !== undefined
}

export function snapshotProviderSpends(
  snapshot: SpendSnapshot,
): ProviderSpend[] {
  return GAUGE_PROVIDERS.flatMap(provider => {
    const figure = snapshot.offload?.[provider]
    return figure === undefined
      ? []
      : [{ __proto__: null, ...figure, model: '', provider }]
  })
}
