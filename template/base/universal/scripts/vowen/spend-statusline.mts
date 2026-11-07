#!/usr/bin/env node

import { readFileSync } from 'node:fs'
import {
  access,
  mkdir,
  readdir,
  readFile,
  rename,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import { writeStatusline } from './statusline/output.mts'

import { claudeSettingsPath } from './ai/claude-model.mts'
import { loadPricing, modelDisplayName } from './estimate-ai-cost.mts'
import { KEEL_CACHE_DIR } from './paths.mts'
import {
  anthropicBilledScan,
  readBudgetConfig,
  scanUsage,
} from './spend/claude-usage.mts'
import { readOffloadSpend } from './spend/offload-read.mts'
import { readAvailabilityTable } from './ai/provider-availability.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import { spendReportPath } from './spend/report/path.mts'
import {
  claudeSeatIsParked,
  formatSpendStatusline,
} from './spend/statusline-render.mts'
import { shortModelName } from './spend/offload.mts'
import type { GaugeProvider } from './spend/offload.mts'
import type { ScriptMeta } from './process/main/run.mts'
export {
  GAUGE_WIDTH,
  claudeSeatIsParked,
  collidingGaugeNames,
  formatOffloadGauge,
  formatOffloadGauges,
  formatSpendStatusline,
  gaugeModelName,
  isProviderActive,
  NEXT_MODEL_CARET,
  neutralSpendLine,
  nextModelCaret,
  rateWindowLabel,
  remainingForBudget,
} from './spend/statusline-render.mts'
import {
  monthToDateWindow,
  summarizeSpend,
  unpricedModels,
} from './report-claude-usage.mts'
import type { SpendWindow } from './report-claude-usage.mts'

import { readStatuslinePayload } from './statusline/payload.mts'
import {
  parseStatuslineSession,
  statuslineTerminal,
} from './statusline/session.mts'
import {
  parseSpendSnapshot,
  snapshotProviderSpends,
} from './statusline/snapshot.mts'
import type {
  OffloadSpendFigure,
  SpendSnapshot,
} from './statusline/snapshot.mts'

export const SPEND_CACHE_DIR = path.join(KEEL_CACHE_DIR, 'socket-model-cost')

export const STATUSLINE_SNAPSHOT_NAME = 'statusline.json'

export const SPEND_CACHE_TTL_MS = 300_000

export {
  STDIN_TIMEOUT_MS,
  readStatuslinePayload,
} from './statusline/payload.mts'
export type {
  PayloadStream,
  ReadPayloadOptions,
} from './statusline/payload.mts'
export { parseSpendSnapshot } from './statusline/snapshot.mts'
export type {
  SpendSnapshot,
  OffloadSpendFigure,
} from './statusline/snapshot.mts'

export interface MeasureSpendConfig {
  nowMs: number
  window: SpendWindow
}

export interface ReadSnapshotConfig {
  cacheDir: string
  nowMs: number
  ttlMs: number
  windowFromMs: number
  allowStale?: boolean | undefined
}

export interface ResolveSpendConfig {
  cacheDir: string
  measure: () => Promise<SpendSnapshot>
  nowMs: number
  ttlMs: number
  windowFromMs: number
}

export interface SnapshotFreshnessConfig {
  nowMs: number
  ttlMs: number
  windowFromMs: number
}

export interface WriteSnapshotConfig {
  cacheDir: string
  snapshot: SpendSnapshot
}

export function colorIsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !env['NO_COLOR'] && env['TERM'] !== 'dumb'
}

export const CLAUDE_SUBSCRIPTION_URL = 'https://claude.ai/new#settings/usage'

export const SEAT_MODEL_RECORD_NAME = 'claude-seat-model.json'

export interface SeatModelRecord {
  readonly atMs: number
  readonly model: string
}

export function seatModelLabel(config: {
  /**
   * The seat's default model id, resolved by the caller from the pricing data
   * (services.anthropic.defaultModel, derived by the pricing owner script).
   * Injected so the label logic never reads a file.
   */
  defaultModelId?: string | undefined
  parked: boolean
  settingsModel?: string | undefined
  trackedModel?: string | undefined
}): string | undefined {
  const cfg = { __proto__: null, ...config } as {
    defaultModelId?: string | undefined
    parked: boolean
    settingsModel?: string | undefined
    trackedModel?: string | undefined
  }
  if (cfg.parked) {
    // Nothing tracked yet: the seat's DEFAULT model from the pricing data -
    // a literal here would rot the day the vendor ships a new default.
    if (cfg.trackedModel !== undefined) {
      return cfg.trackedModel
    }
    return cfg.defaultModelId === undefined
      ? undefined
      : modelDisplayName(cfg.defaultModelId)
  }
  return cfg.settingsModel
}

export async function readSeatModelRecord(
  cacheDir: string,
): Promise<SeatModelRecord | undefined> {
  let raw: string
  try {
    raw = await readFile(path.join(cacheDir, SEAT_MODEL_RECORD_NAME), 'utf8')
  } catch {
    return undefined
  }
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
  const model = record['model']
  const atMs = record['atMs']
  if (typeof model !== 'string' || model.length === 0) {
    return undefined
  }
  return { atMs: typeof atMs === 'number' ? atMs : 0, model }
}

export async function writeSeatModelRecord(config: {
  atMs: number
  cacheDir: string
  model: string
}): Promise<void> {
  const cfg = { __proto__: null, ...config } as {
    atMs: number
    cacheDir: string
    model: string
  }
  const prior = await readSeatModelRecord(cfg.cacheDir)
  if (prior?.model === cfg.model) {
    return
  }
  await mkdir(cfg.cacheDir, { recursive: true })
  const target = path.join(cfg.cacheDir, SEAT_MODEL_RECORD_NAME)
  const scratch = `${target}.${process.pid}.tmp`
  await writeFile(
    scratch,
    `${JSON.stringify({ atMs: cfg.atMs, model: cfg.model })}\n`,
    'utf8',
  )
  await rename(scratch, target)
}

export async function measureSpendSnapshot(
  config: MeasureSpendConfig,
): Promise<SpendSnapshot> {
  const cfg = { __proto__: null, ...config } as MeasureSpendConfig
  const scan = await scanUsage(cfg.window.fromMs, cfg.window.toMs)
  // The seat's meter is the SUBSCRIPTION's state: Anthropic-billed models
  // only. The transcripts also record offload-routed sessions, whose spend is
  // someone else's bill - charging it here is what made a parked seat's meter
  // shrink over usage that never touched Anthropic.
  const summary = summarizeSpend(anthropicBilledScan(scan), loadPricing())
  // The offload figures for a SQLite-free renderer: the local reading only,
  // no credential-backed authoritative numbers, so a cache-miss measure never
  // prompts the keychain.
  const offloadSpends = await readOffloadSpend({
    monthFromMs: cfg.window.fromMs,
    nowMs: cfg.nowMs,
  })
  const offload = {} as Record<GaugeProvider, OffloadSpendFigure>
  for (const spend of offloadSpends) {
    offload[spend.provider] = {
      quotaSource: spend.quotaSource,
      messages: spend.messages,
      usd: spend.usd,
      windowRequests: spend.windowRequests,
      ...(spend.authoritativeRemaining !== undefined
        ? { authoritativeRemaining: spend.authoritativeRemaining }
        : {}),
      ...(spend.authoritativeUsd !== undefined
        ? { authoritativeUsd: spend.authoritativeUsd }
        : {}),
      ...(spend.rateWindowMinutes !== undefined
        ? { rateWindowMinutes: spend.rateWindowMinutes }
        : {}),
    }
  }
  return {
    measuredAtMs: cfg.nowMs,
    requests: summary.requests,
    unpricedModelCount: unpricedModels(summary).length,
    usd: summary.pricedUsd,
    windowFromMs: cfg.window.fromMs,
    offload,
  }
}

export async function readFreshestSnapshot(
  config: ReadSnapshotConfig,
): Promise<SpendSnapshot | undefined> {
  const cfg = { __proto__: null, ...config } as ReadSnapshotConfig
  let names: string[]
  try {
    names = await readdir(cfg.cacheDir)
  } catch {
    return undefined
  }
  let best: SpendSnapshot | undefined
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    if (!name.endsWith('.json')) {
      continue
    }
    let raw: string
    try {
      raw = await readFile(path.join(cfg.cacheDir, name), 'utf8')
    } catch {
      continue
    }
    const snapshot = parseSpendSnapshot(raw)
    if (!snapshot) {
      continue
    }
    if (
      snapshot.windowFromMs !== cfg.windowFromMs ||
      snapshot.measuredAtMs > cfg.nowMs
    ) {
      continue
    }
    if (!best || snapshot.measuredAtMs > best.measuredAtMs) {
      best = snapshot
    }
  }
  return best && (cfg.allowStale || snapshotIsFresh(best, cfg))
    ? best
    : undefined
}

export async function resolveSpendSnapshot(
  config: ResolveSpendConfig,
): Promise<SpendSnapshot> {
  const cfg = { __proto__: null, ...config } as ResolveSpendConfig
  const cached = await readFreshestSnapshot(cfg)
  if (cached) {
    return cached
  }
  let measured: SpendSnapshot
  try {
    measured = await cfg.measure()
  } catch (error) {
    const stale = await readFreshestSnapshot({ ...cfg, allowStale: true })
    if (stale) {
      return stale
    }
    throw error
  }
  try {
    await writeSpendSnapshot({ cacheDir: cfg.cacheDir, snapshot: measured })
  } catch {}
  return measured
}

export function snapshotIsFresh(
  snapshot: SpendSnapshot,
  config: SnapshotFreshnessConfig,
): boolean {
  const cfg = { __proto__: null, ...config } as SnapshotFreshnessConfig
  const age = cfg.nowMs - snapshot.measuredAtMs
  return (
    snapshot.windowFromMs === cfg.windowFromMs && age >= 0 && age < cfg.ttlMs
  )
}

export function statuslineModelLabel(
  payload: Record<string, unknown> | undefined,
): string | undefined {
  const model = payload?.['model']
  if (typeof model !== 'object' || model === null) {
    return undefined
  }
  const record = model as Record<string, unknown>
  const display = record['display_name']
  if (typeof display === 'string' && display) {
    return display
  }
  const id = record['id']
  return typeof id === 'string' && id ? id : undefined
}

export function readClaudeModelFromSettings(): string | undefined {
  try {
    const settingsPath = claudeSettingsPath()
    const raw = readFileSync(settingsPath, 'utf8')
    const settings = JSON.parse(raw) as Record<string, unknown>
    const model = settings['model']
    if (typeof model === 'string' && model) {
      return shortModelName(model)
    }
    return undefined
  } catch {
    return undefined
  }
}

export async function writeSpendSnapshot(
  config: WriteSnapshotConfig,
): Promise<void> {
  const cfg = { __proto__: null, ...config } as WriteSnapshotConfig
  await mkdir(cfg.cacheDir, { recursive: true })
  const target = path.join(cfg.cacheDir, STATUSLINE_SNAPSHOT_NAME)
  // Not a `.json` name, so a concurrent reader's store sweep skips it.
  const scratch = `${target}.${process.pid}.tmp`
  await writeFile(scratch, `${JSON.stringify(cfg.snapshot)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  })
  await rename(scratch, target)
}

export async function existingReportPath(): Promise<string | undefined> {
  const target = spendReportPath()
  try {
    await access(target)
    return target
  } catch {
    return undefined
  }
}

export async function main(): Promise<number> {
  try {
    // --measure: write the extended snapshot (claude + offload spend) and exit
    // without rendering. A SQLite-free renderer (the perry entry) calls this on
    // a cache miss to refresh the snapshot, then reads it back and renders.
    if (process.argv.includes('--measure')) {
      const now = new Date()
      const nowMs = now.getTime()
      const window = monthToDateWindow(now)
      const snapshot = await measureSpendSnapshot({ nowMs, window })
      await writeSpendSnapshot({
        cacheDir: SPEND_CACHE_DIR,
        snapshot,
      })
      if (process.argv.includes('--json')) {
        writeStatusline('')
      }
      return 0
    }
    const session = parseStatuslineSession(await readStatuslinePayload())
    const terminal = statuslineTerminal(process.env, {
      columns: process.stdout.columns,
    })
    const settingsModel = session.model ?? readClaudeModelFromSettings()
    if (!claudeSeatIsParked() && settingsModel !== undefined) {
      try {
        await writeSeatModelRecord({
          atMs: Date.now(),
          cacheDir: SPEND_CACHE_DIR,
          model: settingsModel,
        })
      } catch {}
    }
    const budget = await readBudgetConfig()
    const now = new Date()
    const nowMs = now.getTime()
    const window = monthToDateWindow(now)
    let snapshot: SpendSnapshot | undefined
    try {
      snapshot = budget
        ? await resolveSpendSnapshot({
            cacheDir: SPEND_CACHE_DIR,
            measure: () => measureSpendSnapshot({ nowMs, window }),
            nowMs,
            ttlMs: SPEND_CACHE_TTL_MS,
            windowFromMs: window.fromMs,
          })
        : await readFreshestSnapshot({
            cacheDir: SPEND_CACHE_DIR,
            nowMs,
            ttlMs: SPEND_CACHE_TTL_MS,
            windowFromMs: window.fromMs,
            allowStale: true,
          })
    } catch {}
    writeStatusline(
      formatSpendStatusline({
        availabilityTable: readAvailabilityTable(),
        budget,
        ...terminal,
        session,
        nowMs,
        model: settingsModel,
        offload: snapshot === undefined ? [] : snapshotProviderSpends(snapshot),
        reportPath: await existingReportPath(),
        snapshot,
      }),
    )
  } catch {
    if (process.argv.includes('--json')) {
      writeStatusline('')
    }
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'render Claude Code context and provider quota remaining',
  help: `Usage: node scripts/vowen/spend-statusline.mts [--measure] [--json]

Reads Claude Code JSON on stdin. Provider percentages show remaining quota;
context shows used capacity. Stale cached data is labeled. --measure refreshes
the local spend snapshot. --json returns the rendered line as a JSON object.`,
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
