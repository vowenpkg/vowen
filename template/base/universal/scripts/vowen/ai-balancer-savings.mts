import process from 'node:process'

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import {
  anthropicDefaultModelId,
  estimateCost,
  findServiceModelPricing,
  loadPricing,
} from './estimate-ai-cost.mts'
import { readLedgerEntries } from './ai/balancer/usage-ledger.mts'
import { PROVIDER_PRICING_SERVICE } from './ai/balancer/context-budget.mts'
import { isMainModule } from './process/is-main-module.mts'
import { isJsonRequested, runMain } from './process/main/run.mts'

import type { UsageEntry } from './ai/balancer/usage-ledger.mts'
import type { PricingData } from './estimate-ai-cost.mts'
import type { ScriptMeta } from './process/main/run.mts'

const logger = getDefaultLogger()
const WINDOW_DAYS = 30
const MS_PER_DAY = 86_400_000

export type SavingsExclusionReason =
  | 'future-timestamp'
  | 'invalid-row'
  | 'jev-judgment'
  | 'legacy-attribution'
  | 'outside-window'
  | 'plan-billed'
  | 'unpriced-baseline'
  | 'unpriced-route'

export interface SavingsExclusion {
  readonly provider: string
  readonly reason: SavingsExclusionReason
  readonly rows: number
  readonly wireModel: string
}

export interface SavingsCoverage {
  readonly excludedRows: number
  readonly excludedTokens: number
  readonly includedRows: number
  readonly includedTokens: number
  readonly observedRows: number
  readonly observedTokens: number
}

export interface SavingsPriceSnapshot {
  readonly provider: string
  readonly snapshot: string
}

export interface SavingsReport {
  readonly actualRouteEstimateUsd: number | undefined
  readonly baselineEstimateUsd: number | undefined
  readonly baselineLabel: string
  readonly cacheAssumption: string
  readonly coverage: SavingsCoverage
  readonly exclusions: readonly SavingsExclusion[]
  readonly outcome: 'estimated' | 'no-usage' | 'unavailable'
  readonly priceSnapshots: readonly SavingsPriceSnapshot[]
  readonly savingsUsd: number | undefined
  readonly subscriptionNote: string
  readonly window: { readonly from: string; readonly to: string }
}

interface ValidUsage {
  readonly entry: UsageEntry
  readonly tokens: number
}

function finiteNonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function safeTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function tokensIn(entry: UsageEntry): number {
  return (
    entry.inputTokens +
    entry.cacheReadTokens +
    entry.cacheWriteTokens +
    entry.outputTokens
  )
}

function validUsage(entry: UsageEntry): ValidUsage | undefined {
  if (
    entry === null ||
    typeof entry !== 'object' ||
    typeof entry.at !== 'string' ||
    typeof entry.provider !== 'string' ||
    entry.provider.length === 0 ||
    typeof entry.wireModel !== 'string' ||
    entry.wireModel.length === 0 ||
    !safeTokenCount(entry.inputTokens) ||
    !safeTokenCount(entry.outputTokens) ||
    !safeTokenCount(entry.cacheReadTokens) ||
    !safeTokenCount(entry.cacheWriteTokens)
  ) {
    return undefined
  }
  const tokens = tokensIn(entry)
  return Number.isSafeInteger(tokens) ? { entry, tokens } : undefined
}

function isJevJudgment(entry: UsageEntry): boolean {
  const provider = entry.provider.toLowerCase()
  const model = entry.wireModel.toLowerCase()
  return (
    provider === 'jev' ||
    provider.includes('typesafe') ||
    model === 'jev' ||
    model.startsWith('jev-') ||
    model.startsWith('jev/')
  )
}

function priceableModel(
  pricing: PricingData,
  service: string,
  model: string,
): 'missing' | 'plan' | 'priced' {
  const found = findServiceModelPricing(pricing, service, model)
  if (!found) {
    return 'missing'
  }
  if (found.model.billing === 'plan') {
    return 'plan'
  }
  if (
    !finiteNonnegative(found.model.inputPerMtok) ||
    !finiteNonnegative(found.model.outputPerMtok) ||
    (found.model.cachedInputPerMtok !== undefined &&
      !finiteNonnegative(found.model.cachedInputPerMtok)) ||
    (found.model.cachedInputPerMtok === undefined &&
      found.serviceEntry.multipliers?.cacheRead !== undefined &&
      (!Number.isFinite(found.serviceEntry.multipliers.cacheRead) ||
        found.serviceEntry.multipliers.cacheRead < 0))
  ) {
    return 'missing'
  }
  return 'priced'
}

function addExclusion(
  exclusions: Map<string, SavingsExclusion>,
  provider: string,
  wireModel: string,
  reason: SavingsExclusionReason,
): void {
  const key = `${provider}\u0000${wireModel}\u0000${reason}`
  const prior = exclusions.get(key)
  exclusions.set(key, {
    provider,
    reason,
    rows: (prior?.rows ?? 0) + 1,
    wireModel,
  })
}

function usageIdentity(entry: unknown): {
  readonly provider: string
  readonly wireModel: string
} {
  if (entry === null || typeof entry !== 'object') {
    return { provider: 'unknown', wireModel: 'unknown' }
  }
  const record = entry as Record<string, unknown>
  return {
    provider:
      typeof record['provider'] === 'string' ? record['provider'] : 'unknown',
    wireModel:
      typeof record['wireModel'] === 'string' ? record['wireModel'] : 'unknown',
  }
}

function reportOutcome(
  observedRows: number,
  includedRows: number,
): SavingsReport['outcome'] {
  if (observedRows === 0) {
    return 'no-usage'
  }
  return includedRows === 0 ? 'unavailable' : 'estimated'
}

type UsageEvaluation =
  | {
      readonly actualUsd: number
      readonly baselineUsd: number
      readonly kind: 'included'
      readonly service: string
      readonly tokens: number
    }
  | {
      readonly kind: 'excluded'
      readonly reason: SavingsExclusionReason
      readonly tokens: number
    }

interface SavingsContext {
  readonly baselineModel: string | undefined
  readonly from: number
  readonly now: number
  readonly pricing: PricingData
}

function usageExclusionReason(
  usage: ValidUsage,
  context: SavingsContext,
): SavingsExclusionReason | undefined {
  const { entry } = usage
  const at = Date.parse(entry.at)
  if (!Number.isFinite(at)) {
    return 'invalid-row'
  }
  if (at > context.now) {
    return 'future-timestamp'
  }
  if (at < context.from) {
    return 'outside-window'
  }
  if (entry.attribution !== 'dispatched-v1') {
    return 'legacy-attribution'
  }
  if (isJevJudgment(entry)) {
    return 'jev-judgment'
  }
  if (!context.baselineModel) {
    return 'unpriced-baseline'
  }
  return undefined
}

function pricingExclusionReason(
  route: ReturnType<typeof priceableModel>,
  baseline: ReturnType<typeof priceableModel>,
): SavingsExclusionReason | undefined {
  if (baseline !== 'priced') {
    return 'unpriced-baseline'
  }
  if (route === 'plan') {
    return 'plan-billed'
  }
  if (route !== 'priced') {
    return 'unpriced-route'
  }
  return undefined
}

function evaluateUsage(
  entry: UsageEntry,
  context: SavingsContext,
): UsageEvaluation {
  const valid = validUsage(entry)
  if (!valid) {
    return { kind: 'excluded', reason: 'invalid-row', tokens: 0 }
  }
  const basicReason = usageExclusionReason(valid, context)
  if (basicReason) {
    return { kind: 'excluded', reason: basicReason, tokens: valid.tokens }
  }
  const baselineModel = context.baselineModel!
  const service = PROVIDER_PRICING_SERVICE[entry.provider] ?? entry.provider
  const providerPrefix = `${entry.provider}/`
  const model = entry.wireModel.startsWith(providerPrefix)
    ? entry.wireModel.slice(providerPrefix.length)
    : entry.wireModel
  const priceReason = pricingExclusionReason(
    priceableModel(context.pricing, service, model),
    priceableModel(context.pricing, 'anthropic', baselineModel),
  )
  if (priceReason) {
    return { kind: 'excluded', reason: priceReason, tokens: valid.tokens }
  }
  const estimateInput = {
    cacheReadTokens: entry.cacheReadTokens,
    inputTokens:
      entry.inputTokens + entry.cacheReadTokens + entry.cacheWriteTokens,
    outputTokens: entry.outputTokens,
  }
  const actualUsd = estimateCost(context.pricing, {
    ...estimateInput,
    model,
    service,
  }).usd
  const baselineUsd = estimateCost(context.pricing, {
    ...estimateInput,
    model: baselineModel,
    service: 'anthropic',
  }).usd
  if (!Number.isFinite(actualUsd) || !Number.isFinite(baselineUsd)) {
    return { kind: 'excluded', reason: 'unpriced-route', tokens: valid.tokens }
  }
  return {
    actualUsd,
    baselineUsd,
    kind: 'included',
    service,
    tokens: valid.tokens,
  }
}

export function buildSavingsReport(
  entries: readonly UsageEntry[],
  options?:
    | {
        readonly now?: number | undefined
        readonly pricing?: PricingData | undefined
      }
    | undefined,
): SavingsReport {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const now = opts.now ?? Date.now()
  const pricing = opts.pricing ?? loadPricing()
  const from = now - WINDOW_DAYS * MS_PER_DAY
  const baselineModel = anthropicDefaultModelId(pricing)
  const baselineLabel = baselineModel
    ? `anthropic/${baselineModel}`
    : 'anthropic/default unavailable'
  const exclusions = new Map<string, SavingsExclusion>()
  const snapshots = new Map<string, SavingsPriceSnapshot>()
  let actualRouteEstimateUsd = 0
  let baselineEstimateUsd = 0
  let excludedTokens = 0
  let includedRows = 0
  let includedTokens = 0
  let observedTokens = 0
  const context = { baselineModel, from, now, pricing }

  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const evaluation = evaluateUsage(entry, context)
    observedTokens += evaluation.tokens
    if (evaluation.kind === 'excluded') {
      excludedTokens += evaluation.tokens
      const identity = usageIdentity(entry)
      addExclusion(
        exclusions,
        identity.provider,
        identity.wireModel,
        evaluation.reason,
      )
      continue
    }
    actualRouteEstimateUsd += evaluation.actualUsd
    baselineEstimateUsd += evaluation.baselineUsd
    includedRows += 1
    includedTokens += evaluation.tokens
    const routeService = pricing.services[evaluation.service]!
    const baselineService = pricing.services['anthropic']!
    snapshots.set(evaluation.service, {
      provider: evaluation.service,
      snapshot: routeService.snapshot,
    })
    snapshots.set('anthropic', {
      provider: 'anthropic',
      snapshot: baselineService.snapshot,
    })
  }

  const outcome = reportOutcome(entries.length, includedRows)
  const hasEstimate = outcome === 'estimated'
  return {
    actualRouteEstimateUsd: hasEstimate ? actualRouteEstimateUsd : undefined,
    baselineEstimateUsd: hasEstimate ? baselineEstimateUsd : undefined,
    baselineLabel,
    cacheAssumption:
      'Cache reads use the published cached-input price or provider multiplier. Cache writes use standard input price because the ledger has no TTL.',
    coverage: {
      excludedRows: entries.length - includedRows,
      excludedTokens,
      includedRows,
      includedTokens,
      observedRows: entries.length,
      observedTokens,
    },
    exclusions: [...exclusions.values()].toSorted((a, b) =>
      `${a.reason}/${a.provider}/${a.wireModel}`.localeCompare(
        `${b.reason}/${b.provider}/${b.wireModel}`,
      ),
    ),
    outcome,
    priceSnapshots: [...snapshots.values()].toSorted((a, b) =>
      a.provider.localeCompare(b.provider),
    ),
    savingsUsd: hasEstimate
      ? baselineEstimateUsd - actualRouteEstimateUsd
      : undefined,
    subscriptionNote:
      'This reprices the same recorded token mix with current snapshot prices. It is not an invoice, historical billed cost, verified tokenization equivalence, or a count of unrecorded upstream retries. Subscription and plan charges remain unknown and are never treated as zero.',
    window: {
      from: new Date(from).toISOString(),
      to: new Date(now).toISOString(),
    },
  }
}

function money(value: number): string {
  return `${value < 0 ? '-' : ''}$${Math.abs(value).toFixed(2)}`
}

export function formatSavingsSummary(report: SavingsReport): string {
  if (report.outcome === 'no-usage') {
    return `AI balancer 30-day estimated savings against ${report.baselineLabel}: no recorded usage.`
  }
  if (report.outcome === 'unavailable') {
    return `AI balancer 30-day estimated savings against ${report.baselineLabel}: unavailable; 0 of ${report.coverage.observedRows} rows are comparable.`
  }
  const savings = report.savingsUsd ?? 0
  const direction =
    savings < 0
      ? `${money(-savings)} estimated additional cost`
      : `${money(savings)} estimated savings`
  return `AI balancer 30-day ${direction} against ${report.baselineLabel}.`
}

export function formatSavingsReport(report: SavingsReport): string {
  const summary = formatSavingsSummary(report)
  if (report.outcome === 'no-usage') {
    return summary
  }
  return [
    summary,
    ...(report.outcome === 'estimated'
      ? [
          `Current-price estimates: routed ${money(report.actualRouteEstimateUsd ?? 0)}; baseline ${money(report.baselineEstimateUsd ?? 0)}.`,
        ]
      : []),
    `Coverage: ${report.coverage.includedRows}/${report.coverage.observedRows} rows and ${report.coverage.includedTokens}/${report.coverage.observedTokens} tokens.`,
    report.subscriptionNote,
    report.cacheAssumption,
    `Price snapshots: ${report.priceSnapshots.map(item => `${item.provider} ${item.snapshot}`).join(', ')}.`,
    ...report.exclusions.map(
      item =>
        `Excluded: ${item.provider}/${item.wireModel}, ${item.rows} row(s), ${item.reason}.`,
    ),
  ].join('\n')
}

export async function main(): Promise<void> {
  const now = Date.now()
  const report = buildSavingsReport(
    readLedgerEntries({ since: new Date(now - WINDOW_DAYS * MS_PER_DAY) }),
    { now },
  )
  logger.write(
    `${isJsonRequested(process.argv.slice(2)) ? JSON.stringify(report) : formatSavingsReport(report)}\n`,
  )
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'estimate 30-day AI balancer savings against the Anthropic default model',
  help: 'Usage: pnpm run ai-balancer:savings [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
