#!/usr/bin/env node
/**
 * @file Estimate the USD cost of an AI agent run from its model + token
 *   profile, using the sourced + timestamped pricing data in
 *   `scripts/vowen/constants/model-pricing.json`. Replaces guessed budget
 *   ceilings (e.g. a round `max-ai-credits`) with a figure derived from real
 *   vendor prices. Cost model, per the vendor pricing page: usd =
 *   inputTokens/1e6 * inputPerMtok + outputTokens/1e6 * outputPerMtok with
 *   optional multipliers: --batch (0.5x both), and a cache-read fraction
 *   (cacheReadTokens billed at 0.1x input instead of 1x). Token profile: pass
 *   real counts with --input/--output, OR a named workload from
 *   WORKLOAD_PROFILES (rough, documented estimates — refine from real `gh aw
 *   logs` token data as runs accrue). Effort scales the OUTPUT side of a
 *   profile (higher reasoning effort → more output/thinking tokens). Pricing
 *   freshness is NOT gated by an arbitrary day-count here: the
 *   `updating-pricing` sub-skill refreshes the data on the weekly `/updating`
 *   cadence, and on demand. This tool just PRINTS the snapshot age + source so
 *   staleness is visible. Usage: node scripts/vowen/estimate-ai-cost.mts
 *   --model claude-haiku-4-5 --input 60000 --output 8000 node
 *   scripts/vowen/estimate-ai-cost.mts --model claude-haiku-4-5 --workload
 *   weekly-update [--effort high] node scripts/vowen/estimate-ai-cost.mts
 *   --workload weekly-update --json.
 */

import process from 'node:process'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { MODEL_PRICING } from './constants/model-pricing.generated.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import type { ScriptMeta } from './process/main/run.mts'

const logger = getDefaultLogger()

export interface ModelPrice {
  // Per-token list prices. Absent on a plan-billed model (billing: 'plan'),
  // which has no marginal per-token cost — estimate it via its plan instead.
  inputPerMtok?: number | undefined
  outputPerMtok?: number | undefined
  // Cache-read list price, where the vendor publishes one as its own number
  // rather than as a multiplier of input.
  cachedInputPerMtok?: number | undefined
  // OpenAI Fast service-tier multiplier. Absent means no sourced Fast price.
  fastModeMultiplier?: number | undefined
  contextWindow?: number | undefined
  // Whether the model accepts image input, which the assessor picker reads.
  readsImages?: boolean | undefined
  // 'plan' = billed under a flat-rate/subscription plan, not per token.
  billing?: string | undefined
  // DATA, not a code branch: the router reads this to skip a model.
  suspended?: boolean | undefined
}

// Per-service discount multipliers. All optional: a metered/flat-rate provider
// may carry none (absent → no discount, i.e. 1x).
export interface Multipliers {
  batch?: number | undefined
  cacheRead?: number | undefined
  cacheWrite5m?: number | undefined
  cacheWrite1h?: number | undefined
}

// The GENERIC, PUBLIC structure of a billing plan — list price + the kind of
// constraint the routing heuristic reads to decide dollars vs headroom. Never
// an org's private budget numbers, which live solely in private runtime config.
export interface PlanEntry {
  displayName: string
  pricePerMonth?: number | undefined
  billingModel: string
  marginalTokenCost?: number | undefined
  constraint?: string | undefined
  limits?: Record<string, number> | undefined
}

// One provider: its public list prices, generic plan structure, and the
// metadata the router + the feed-sourcing updater read. Each service stamps its
// own `snapshot` so staleness is per-provider.
export interface ServiceEntry {
  displayName: string
  kind: string
  apiBase?: string | undefined
  /**
   * The model a session on this service runs when nothing overrides it,
   * DERIVED from the service's own models block by
   * `update-model-pricing.mts --derive-defaults` (never hand-set: a name typed
   * here rots the day the vendor ships a new default).
   */
  defaultModel?: string | undefined
  pricingSource: string
  snapshot: string
  notes?: string[] | undefined
  multipliers?: Multipliers | undefined
  models: Record<string, ModelPrice>
  plans?: Record<string, PlanEntry> | undefined
  aliases?: Record<string, string> | undefined
  // Where the alias map came from, stamped by the pricing updater so a reader
  // can tell a vendor-published alias from one the keel inferred.
  aliasSource?: string | undefined
  // Where the model list came from, the sibling stamp to `aliasSource`.
  modelsSource?: string | undefined
}

export interface PricingData {
  schemaVersion: number
  currency: string
  unit: string
  services: Record<string, ServiceEntry>
  // Keel-wide routing policy carried beside the prices, so a consumer reads
  // one artifact rather than joining two.
  policy?: Record<string, unknown> | undefined
}

// A resolved model: the price entry plus which service carries it (so the caller
// can read that service's multipliers + snapshot).
export interface FoundModel {
  model: ModelPrice
  service: string
  serviceEntry: ServiceEntry
}

// Rough per-workload token profiles. These are ESTIMATES, flagged as such:
// seed values to be replaced with measured profiles from `gh aw logs` as real
// runs accrue. Effort scales `output` (the reasoning/thinking side).
export const WORKLOAD_PROFILES: Readonly<
  Record<string, { input: number; output: number }>
> = {
  // A test-failure fix (heavier: read logs + iterate). Sized above weekly.
  'fix-test-failures': { input: 120_000, output: 25_000 },
  // A weekly dependency update: read manifests/lockfile + the /updating skill's
  // tool turns, modest output. Conservative seed until logs refine it.
  'weekly-update': { input: 80_000, output: 12_000 },
}

// Effort → output-token multiplier. Higher reasoning effort emits more
// thinking/output tokens; input is roughly fixed. Directional, not measured.
export const EFFORT_OUTPUT_MULTIPLIER: Readonly<Record<string, number>> = {
  high: 1.6,
  low: 0.6,
  medium: 1.0,
  xhigh: 2.4,
}

export interface EstimateInput {
  model: string
  service?: string | undefined
  inputTokens: number
  outputTokens: number
  batch?: boolean | undefined
  fastMode?: boolean | undefined
  cacheReadTokens?: number | undefined
}

export interface EstimateResult {
  usd: number
  inputUsd: number
  outputUsd: number
  model: string
  service: string
  serviceTier: 'standard' | 'fast'
  inputTokens: number
  outputTokens: number
}

export function loadPricing(): PricingData {
  // The baked module, never the JSON on disk. `gen/model-pricing-module.mts`
  // inlines the data so rolldown carries it inside keel-pack.generated.cjs, which is
  // what lets a consumer run in a member that ships no pricing file at all.
  return MODEL_PRICING
}

/**
 * The id of the model a native Anthropic session runs by default, read from
 * the pricing data's `services.anthropic.defaultModel` - DERIVED and stamped
 * by the pricing owner script, never a literal in a consumer. Undefined when
 * the data predates the field, which the derivation step in `update.mts`
 * keeps from staying true.
 */
export function anthropicDefaultModelId(
  pricing: PricingData = loadPricing(),
): string | undefined {
  return pricing.services['anthropic']?.defaultModel
}

/**
 * A model id as a person says it: `claude-opus-5` → "Opus 5",
 * `claude-haiku-4-5` → "Haiku 4.5". The family token capitalises, and a digit
 * pair joined by a dash is a version number, not two words. Any id outside
 * the `claude-<family>-<version>` shape passes through untouched rather than
 * being mangled into a name it does not have.
 */
export function modelDisplayName(modelId: string): string {
  const match = /^claude-([a-z]+)-(.+)$/.exec(modelId)
  if (!match) {
    return modelId
  }
  const family = match[1]!
  // A digit, a hyphen, a digit -> the same two digits around a dot: model ids
  // spell a version as `4-8`, and the display name wants `4.8`. Both digits are
  // captured because the hyphen is only a separator between them, never a
  // leading or trailing one.
  const version = match[2]!.replaceAll(/(\d)-(\d)/g, '$1.$2')
  return `${family[0]!.toUpperCase()}${family.slice(1)} ${version}`
}

// Whole-days between an ISO date string and now. Pure given `now`.
export function daysOld(snapshotIso: string, now: Date): number {
  const then = new Date(`${snapshotIso}T00:00:00Z`).getTime()
  return Math.floor((now.getTime() - then) / 86_400_000)
}

// Every model id known across every service (for an "unknown model" message).
function knownModelIds(pricing: PricingData): string[] {
  const ids: string[] = []
  const services = pricing.services ?? {}
  const serviceIdList = Object.keys(services)
  for (let i = 0, { length } = serviceIdList; i < length; i += 1) {
    const serviceId = serviceIdList[i]!
    ids.push(...Object.keys(services[serviceId]?.models ?? {}))
  }
  return ids
}

export function findServiceModelPricing(
  pricing: PricingData,
  serviceId: string,
  modelId: string,
): FoundModel | undefined {
  const serviceEntry = pricing.services?.[serviceId]
  if (!serviceEntry) {
    return undefined
  }
  const prefix = `${serviceId}/`
  const bareModelId = modelId.startsWith(prefix)
    ? modelId.slice(prefix.length)
    : modelId
  const direct = serviceEntry.models?.[bareModelId]
  if (direct) {
    return { model: direct, service: serviceId, serviceEntry }
  }
  const aliasTarget = serviceEntry.aliases?.[bareModelId]
  const aliased = aliasTarget ? serviceEntry.models?.[aliasTarget] : undefined
  return aliased
    ? { model: aliased, service: serviceId, serviceEntry }
    : undefined
}

// Resolve a model id to its price + owning service, searching every service.
// Resolution order per service: exact model id, then an alias entry. Falls back
// to a `<service>/<model>` prefix form (e.g. `anthropic/claude-opus-4-8`).
// Returns undefined when no service carries the id.
export function findModelPricing(
  pricing: PricingData,
  modelId: string,
): FoundModel | undefined {
  const services = pricing.services ?? {}
  const serviceIds = Object.keys(services)
  for (let i = 0, { length } = serviceIds; i < length; i += 1) {
    const serviceId = serviceIds[i]!
    const found = findServiceModelPricing(pricing, serviceId, modelId)
    if (found) {
      return found
    }
  }
  const slash = modelId.indexOf('/')
  if (slash !== -1) {
    const serviceEntry = services[modelId.slice(0, slash)]
    const bare = serviceEntry?.models?.[modelId.slice(slash + 1)]
    if (serviceEntry && bare) {
      return {
        model: bare,
        service: modelId.slice(0, slash),
        serviceEntry,
      }
    }
  }
  return undefined
}

// Compute the USD cost for a model + token counts against the pricing data.
// Resolves the model across services (see findModelPricing) and applies that
// service's multipliers; a service without a multiplier means no discount (1x).
export function estimateCost(
  pricing: PricingData,
  input: EstimateInput,
): EstimateResult {
  const found = input.service
    ? findServiceModelPricing(pricing, input.service, input.model)
    : findModelPricing(pricing, input.model)
  if (!found) {
    const known = knownModelIds(pricing).join(', ')
    throw new Error(
      `unknown model "${input.model}". Known: ${known}. ` +
        'Add it to model-pricing.json (re-sourced from the vendor page).',
    )
  }
  const { model: price, service, serviceEntry } = found
  if (price.inputPerMtok === undefined && price.outputPerMtok === undefined) {
    throw new Error(
      `model "${input.model}" is plan-billed (service "${service}", ` +
        `billing "${price.billing ?? 'plan'}") — it has no per-token price. ` +
        'Estimate it via its plan, not per token.',
    )
  }
  const mult = serviceEntry.multipliers ?? {}
  const batchMult = input.batch ? (mult.batch ?? 1) : 1
  const serviceTier = input.fastMode ? 'fast' : 'standard'
  const fastMult = input.fastMode ? price.fastModeMultiplier : 1
  if (fastMult === undefined) {
    throw new Error(
      `model "${input.model}" has no sourced Fast-mode price. ` +
        'Estimate it at standard speed or add its vendor-published Fast rate.',
    )
  }
  const inputPerMtok = price.inputPerMtok ?? 0
  const outputPerMtok = price.outputPerMtok ?? 0
  const cacheRead = input.cacheReadTokens ?? 0
  // Cached input tokens bill at the cache-read fraction; the rest at full input.
  const fullInput = Math.max(0, input.inputTokens - cacheRead)
  const inputUsd =
    ((fullInput * inputPerMtok +
      cacheRead *
        (price.cachedInputPerMtok ?? inputPerMtok * (mult.cacheRead ?? 1))) /
      1_000_000) *
    batchMult *
    fastMult
  const outputUsd =
    ((input.outputTokens * outputPerMtok) / 1_000_000) * batchMult * fastMult
  return {
    inputTokens: input.inputTokens,
    inputUsd,
    model: input.model,
    outputTokens: input.outputTokens,
    outputUsd,
    service,
    serviceTier,
    usd: inputUsd + outputUsd,
  }
}

export function flag(
  argv: readonly string[],
  name: string,
): string | undefined {
  const i = argv.indexOf(name)
  return i !== -1 ? argv[i + 1] : undefined
}

export async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const pricing = loadPricing()
  const model = flag(argv, '--model') ?? 'claude-haiku-4-5'

  let inputTokens: number
  let outputTokens: number
  const workload = flag(argv, '--workload')
  if (workload) {
    const profile = WORKLOAD_PROFILES[workload]
    if (!profile) {
      logger.fail(
        `unknown workload "${workload}". Known: ${Object.keys(WORKLOAD_PROFILES).join(', ')}.`,
      )
      process.exitCode = 1
      return
    }
    const effort = flag(argv, '--effort') ?? 'medium'
    const effortMult = EFFORT_OUTPUT_MULTIPLIER[effort] ?? 1
    inputTokens = profile.input
    outputTokens = Math.round(profile.output * effortMult)
  } else {
    inputTokens = Number(flag(argv, '--input') ?? 0)
    outputTokens = Number(flag(argv, '--output') ?? 0)
  }

  const result = estimateCost(pricing, {
    batch: argv.includes('--batch'),
    cacheReadTokens: Number(flag(argv, '--cache-read') ?? 0) || undefined,
    fastMode: argv.includes('--fast'),
    inputTokens,
    model,
    outputTokens,
  })
  // Snapshot + source are per-service in v2 — read the owning service's.
  const svc = pricing.services[result.service]!
  const age = daysOld(svc.snapshot, new Date())

  if (argv.includes('--json')) {
    process.stdout.write(
      stringifyWithFormatting(
        {
          ...result,
          pricingSnapshot: svc.snapshot,
          pricingAgeDays: age,
          source: svc.pricingSource,
        },
        getDefaultFormatting(),
      ),
    )
    return
  }

  logger.info(
    `[estimate-ai-cost] model: ${result.model} (service ${result.service}, ${result.serviceTier})`,
  )
  logger.info(
    `  tokens: ${result.inputTokens.toLocaleString()} in / ${result.outputTokens.toLocaleString()} out`,
  )
  logger.info(
    `  cost:   $${result.usd.toFixed(4)} ($${result.inputUsd.toFixed(4)} in + $${result.outputUsd.toFixed(4)} out)`,
  )
  logger.info(
    `  pricing: snapshot ${svc.snapshot} (${age}d old), source ${svc.pricingSource}`,
  )
  if (workload) {
    logger.info(
      '  note: token counts are an ESTIMATE from WORKLOAD_PROFILES — refine from real `gh aw logs`.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'estimate the USD cost of an AI agent run from its model + token profile',
  help: `Usage: node scripts/vowen/estimate-ai-cost.mts [flags]
  --model <id>       model id to price (default claude-haiku-4-5)
  --input <n>        input token count
  --output <n>       output token count
  --workload <name>  named token profile from WORKLOAD_PROFILES instead of --input/--output
  --effort <level>   scale a workload's output tokens (low|medium|high|xhigh)
  --batch            apply the batch discount multiplier
  --fast             apply the sourced Fast-mode price multiplier
  --cache-read <n>   input tokens billed at the cache-read rate
  --json             print the estimate as JSON`,
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
