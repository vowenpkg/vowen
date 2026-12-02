import { readCodexAccountUsage } from './codex-account.mts'
/**
 * @file The I/O half of the offload-spend module: reads each provider's usage
 *   from OpenCode's SQLite database and the providers' own surfaces. Split from
 *   `offload-spend.mts` so the pure constants, types, and tally functions there
 *   can be imported by a SQLite-free Node renderer without pulling
 *   `node:sqlite` or the credential-backed readers into it. `readOffloadSpend`
 *   stays the single orchestrator the statusline and the report both call.
 */

import process from 'node:process'

import {
  GAUGE_PROVIDERS,
  opencodeDbPath,
  PROVIDER_FIREWORKS,
  PROVIDER_OPENAI,
  sumProviderSpend,
} from './offload.mts'
import type { GaugeProvider, ProviderSpend, SpendWindows } from './offload.mts'
import { readCodexModel } from '../ai/codex-model.mts'
import { readCodexRateLimit, remainingFromRateLimit } from './codex-usage.mts'
import { readFireworksSpend } from './fireworks-usage.mts'
import {
  readSyntheticQuota,
  remainingFromQuota,
} from '../ai/synthetic-quota.mts'

/**
 * Every provider in {@link GAUGE_PROVIDERS} comes back, including one with no
 * rows: a gauge that disappears when a provider goes unused reads as a broken
 * statusline rather than as an idle provider.
 */
export async function readOffloadSpend(
  windows: SpendWindows,
  dbPath: string = opencodeDbPath(),
): Promise<ProviderSpend[]> {
  let totals = new Map<string, ProviderSpend>()
  try {
    // Reached through getBuiltinModule so a Node build without node:sqlite
    // degrades to empty gauges instead of failing the import and taking the
    // whole statusline with it.
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const rows = db
        .prepare('select time_created, data from message')
        .all() as unknown as Array<{ data: string; time_created: number }>
      totals = sumProviderSpend(rows, windows)
    } finally {
      db.close()
    }
  } catch {
    // No database, no read permission, or a schema OpenCode changed. Every one
    // of those is "nothing measured", never a thrown statusline.
  }
  // The seat's own numbers, where the provider publishes them - and ONLY when
  // the caller asks. Resolving a credential means reading the OS keychain,
  // which shows an auth prompt; the statusline re-runs on every render, so
  // doing this there asks for a password over and over. The render path takes
  // the local reading, and a report or CLI run - which happens when a human
  // asked for one - opts in.
  const { 0: authoritative, 1: fireworksUsd } = windows.authoritative
    ? await Promise.all([
        readAuthoritativeRemaining(),
        readFireworksSpend(windows.monthFromMs, windows.nowMs),
      ])
    : [{} as Partial<Record<GaugeProvider, number>>, undefined]
  const codexModel = readCodexModel()
  // The codex seat's rate window, from the seat's OWN rollout records - the
  // server's used_percent, not a locally-invented ceiling. This read is local
  // files only, so unlike the credential-backed reads it runs on EVERY render,
  // never behind the authoritative opt-in.
  const codexRateLimit = windows.authoritative
    ? undefined
    : readCodexRateLimit()
  const liveCodex = windows.authoritative
    ? await readCodexAccountUsage()
    : undefined
  const liveBucket = liveCodex?.buckets.find(
    bucket => bucket.limitId === 'codex',
  )
  const liveWindow = [liveBucket?.primary, liveBucket?.secondary]
    .filter(window => window != null)
    .toSorted((a, b) => b.usedPercent - a.usedPercent)[0]
  const codexDetails = {
    quotaSource: windows.authoritative
      ? ('codex-api' as const)
      : ('cached-rollout' as const),
    ...(liveWindow
      ? {
          authoritativeRemaining: liveBucket?.spendControlReached
            ? 0
            : 1 - liveWindow.usedPercent / 100,
          rateWindowMinutes: liveWindow.windowDurationMins,
        }
      : {}),
    ...(codexRateLimit
      ? {
          authoritativeRemaining: remainingFromRateLimit(codexRateLimit),
          rateWindowMinutes: codexRateLimit.windowMinutes,
        }
      : {}),
  }
  return GAUGE_PROVIDERS.map(provider => {
    const local = totals.get(provider) ?? {
      messages: 0,
      model: '',
      provider,
      usd: 0,
      windowRequests: 0,
    }
    const remaining = authoritative[provider]
    return {
      ...local,
      // Codex leaves no row in OpenCode's database, so its model comes from the
      // place that decides it rather than from what was observed running.
      ...(provider === PROVIDER_OPENAI && codexModel
        ? { model: codexModel }
        : {}),
      ...(remaining === undefined ? {} : { authoritativeRemaining: remaining }),
      ...(provider === PROVIDER_OPENAI ? codexDetails : {}),
      ...(provider === PROVIDER_FIREWORKS && fireworksUsd !== undefined
        ? { authoritativeUsd: fireworksUsd }
        : {}),
    }
  })
}

/**
 * Each provider's own headroom, for the providers that publish it.
 *
 * Only Synthetic does today. Fireworks meters dollars against an expectation
 * rather than an enforced limit, and Codex uses its signed-in API separately.
 * Fireworks keeps the local reading.
 */
export async function readAuthoritativeRemaining(): Promise<
  Partial<Record<GaugeProvider, number>>
> {
  const quota = await readSyntheticQuota()
  return quota === undefined ? {} : { synthetic: remainingFromQuota(quota) }
}
