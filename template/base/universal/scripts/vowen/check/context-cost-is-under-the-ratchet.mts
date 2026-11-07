#!/usr/bin/env node
/*
 * @file Keel check - the always-loaded surface never grows past its ceiling.
 *   Every other gate is a ceiling on one file, so a repo can pass all of them
 *   while the total a session pays climbs. The help text carries the rest.
 */

import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'

import {
  BYTES_PER_TOKEN,
  estimateTokens,
  measureContextCost,
} from '../context-cost.mts'
import {
  bytesForMonthlyBudget,
  defaultTranscriptDir,
  monthlyCost,
  readTrackedUsage,
  weeklyToMonthly,
} from '../lib/context-spend.mts'
import { readFileSync as readPricing } from 'node:fs'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export const BUDGET_REL = '.config/vowen/context-budget.json'

/**
 * The ceiling a measurement earns, as a multiple of it. NOT the client-limit
 * buffer, which divides and so loosens this as it tightens mandates.
 */
export const RATCHET_HEADROOM = 1.05

/**
 * Where the surface is being driven, as a share of the recorded baseline.
 */
export const TARGET_SHARE = 0.7

export function ceilingFor(measured: number): number {
  return Math.ceil(measured * RATCHET_HEADROOM)
}

export function targetFor(baseline: number): number {
  return Math.floor(baseline * TARGET_SHARE)
}

/**
 * The model whose input rate prices the surface: the most expensive one in
 * routine use, so the figure is the cost avoided rather than a best case.
 */
export const PRICED_MODEL = 'claude-opus-4-8'

export function readCachePricing(
  options?: { readonly repoRoot?: string | undefined } | undefined,
): { inputPerMtok: number; cacheRead: number; cacheWrite: number } | undefined {
  const { repoRoot = REPO_ROOT } = {
    __proto__: null,
    ...options,
  } as { repoRoot?: string | undefined }
  try {
    const raw = readPricing(
      path.join(repoRoot, 'scripts/vowen/constants/model-pricing.json'),
      'utf8',
    )
    const svc = JSON.parse(raw)?.services?.anthropic
    const model = svc?.models?.[PRICED_MODEL]
    if (typeof model?.inputPerMtok !== 'number') {
      return undefined
    }
    return {
      inputPerMtok: model.inputPerMtok,
      cacheRead: svc?.multipliers?.cacheRead ?? 1,
      cacheWrite: svc?.multipliers?.cacheWrite5m ?? 1,
    }
  } catch {
    return undefined
  }
}

export function usd(amount: number): string {
  return `$${amount.toLocaleString(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`
}

/**
 * What the surface costs and what the remaining cut is worth, priced from the
 * turns actually observed rather than an assumed session count.
 */
export function spendLine(
  measured: number,
  budget: ContextBudget,
  options?: { readonly repoRoot?: string | undefined } | undefined,
): string | undefined {
  const { repoRoot = REPO_ROOT } = {
    __proto__: null,
    ...options,
  } as { repoRoot?: string | undefined }
  const pricing = readCachePricing({ repoRoot })
  if (!pricing) {
    return undefined
  }
  const usage = readTrackedUsage(defaultTranscriptDir(), {
    cacheFile: usageCacheFile(),
  })
  if (usage.turns <= 0) {
    return undefined
  }
  const saved = monthlyCost(
    budget.baselineBytes - measured,
    usage,
    pricing,
    BYTES_PER_TOKEN,
  )
  const left = monthlyCost(
    Math.max(0, measured - budget.targetBytes),
    usage,
    pricing,
    BYTES_PER_TOKEN,
  )
  return (
    `  spend: ${usd(saved)}/mo already saved, ${usd(left)}/mo left on the table ` +
    `(${usage.turns.toLocaleString()} turns over ${usage.windowDays}d on ${PRICED_MODEL} input).\n`
  )
}

export type ContextBudget = {
  /**
   * The surface as last measured. The real number, today.
   */
  readonly measuredBytes: number
  /**
   * The ceiling. Exceeding it fails; it never rises on its own.
   */
  readonly ratchetBytes: number
  /**
   * Fixed starting size; `targetBytes` takes a share of it.
   */
  readonly baselineBytes: number
  /**
   * Reported, never enforced; `ratchetBytes` is what fails a check.
   */
  readonly targetBytes: number
  readonly note?: string | undefined
}

export function usageCacheFile(
  options?: { readonly repoRoot?: string | undefined } | undefined,
): string {
  const { repoRoot = REPO_ROOT } = {
    __proto__: null,
    ...options,
  } as { repoRoot?: string | undefined }
  return path.join(repoRoot, '.cache', 'keel', 'context-usage.json')
}

export function budgetPath(
  options?: { readonly repoRoot?: string | undefined } | undefined,
): string {
  const { repoRoot = REPO_ROOT } = {
    __proto__: null,
    ...options,
  } as { repoRoot?: string | undefined }
  return path.join(repoRoot, BUDGET_REL)
}

export function readBudget(file: string): ContextBudget | undefined {
  if (!existsSync(file)) {
    return undefined
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as ContextBudget
    return typeof parsed?.ratchetBytes === 'number' ? parsed : undefined
  } catch {
    return undefined
  }
}

export function nextBudget(
  measured: number,
  previous: ContextBudget | undefined,
): ContextBudget {
  const earned = ceilingFor(measured)
  const baselineBytes = previous?.baselineBytes ?? measured
  return {
    measuredBytes: measured,
    // Never rises on its own: a ratchet that loosened would not be one.
    ratchetBytes: Math.min(earned, previous?.ratchetBytes ?? earned),
    baselineBytes,
    targetBytes: targetFor(baselineBytes),
    note: 'measuredBytes is today; ratchetBytes is the ceiling that fails a check, earned via RATCHET_HEADROOM and only ever tightening; targetBytes is where the surface is being driven, TARGET_SHARE of baselineBytes, and is reported rather than enforced.',
  }
}

export function writeBudget(file: string, budget: ContextBudget): void {
  writeFileSync(
    file,
    stringifyWithFormatting(budget, getDefaultFormatting()),
    'utf8',
  )
}

export type Verdict = 'first-run' | 'grew' | 'held' | 'tightened'

/**
 * Pure, so the ratchet's arithmetic is testable without a repo on disk.
 */
export function compareToRatchet(
  measured: number,
  budget: ContextBudget | undefined,
): Verdict {
  if (!budget) {
    return 'first-run'
  }
  if (measured > budget.ratchetBytes) {
    return 'grew'
  }
  return ceilingFor(measured) < budget.ratchetBytes ? 'tightened' : 'held'
}

function bytesAndTokens(n: number): string {
  return `${n.toLocaleString()} B (~${estimateTokens(n).toLocaleString()} tokens)`
}

export function formatVerdict(
  verdict: Verdict,
  measured: number,
  budget: ContextBudget | undefined,
): string {
  const now = bytesAndTokens(measured)
  if (verdict === 'first-run') {
    return `context-cost: no budget recorded. Measured ${now}.\n  Fix: run with --update to record it.\n`
  }
  const { measuredBytes, ratchetBytes } = budget!
  if (verdict === 'grew') {
    const over = measured - ratchetBytes
    return (
      `context-cost: the always-loaded surface grew past its ratchet by ${over.toLocaleString()} B ` +
      `(~${estimateTokens(over).toLocaleString()} tokens), paid in every session in every member.\n` +
      `  Where: ${BUDGET_REL}\n` +
      `  Saw:   ${now}; ratchet ${ratchetBytes.toLocaleString()} B; last measured ${measuredBytes.toLocaleString()} B.\n` +
      `  Fix:   trim an equivalent amount (\`node scripts/vowen/context-cost.mts\` names the candidates), ` +
      `or record a deliberate raise with --update.\n`
    )
  }
  if (verdict === 'tightened') {
    return (
      `context-cost: ${now} earns a tighter ratchet, ${ceilingFor(measured).toLocaleString()} B (was ${ratchetBytes.toLocaleString()} B). Run --update to hold it.\n` +
      progressLine(measured, budget!) +
      (spendLine(measured, budget!) ?? '')
    )
  }
  const room = ratchetBytes - measured
  return (
    `context-cost: ${now}. ${room.toLocaleString()} B of room under the ${ratchetBytes.toLocaleString()} B ratchet.\n` +
    progressLine(measured, budget!) +
    (spendLine(measured, budget!) ?? '')
  )
}

/**
 * Where the surface sits between the baseline it started from and the target
 * it is being driven to.
 */
export function progressLine(measured: number, budget: ContextBudget): string {
  const { baselineBytes, targetBytes } = budget
  const cut = baselineBytes - measured
  const left = measured - targetBytes
  const pct = baselineBytes > 0 ? Math.round((cut / baselineBytes) * 100) : 0
  if (left <= 0) {
    return `  target ${targetBytes.toLocaleString()} B reached: ${cut.toLocaleString()} B cut from the ${baselineBytes.toLocaleString()} B baseline (${pct}%).\n`
  }
  return `  ${cut.toLocaleString()} B cut from the ${baselineBytes.toLocaleString()} B baseline (${pct}%); ${left.toLocaleString()} B (~${estimateTokens(left).toLocaleString()} tokens) still to reach the ${targetBytes.toLocaleString()} B target.\n`
}

/**
 * A dollar amount, which must carry its unit: `$1200` or `1200usd`. A bare
 * number is refused rather than guessed at, since the same flag could plausibly
 * mean tokens or bytes.
 */
export function parseUsd(raw: string): number | undefined {
  const trimmed = raw.trim().replace(/,/g, '')
  // Either `1000usd` (digits, optional decimals, then the unit) or `$1000`.
  const match = /^(?:(\d+(?:\.\d+)?)\s*(?:USD|usd)|\$\s*(\d+(?:\.\d+)?))$/.exec(
    trimmed,
  )
  if (!match) {
    return undefined
  }
  const value = Number(match[1] ?? match[2])
  return Number.isFinite(value) && value > 0 ? value : undefined
}

export interface SpendGoal {
  /**
   * `cap` bounds what the surface may cost; `save` names what to cut.
   */
  readonly kind: 'cap' | 'save'
  readonly monthlyUsd: number
}

const GOAL_FLAGS: ReadonlyArray<{
  readonly flag: string
  readonly kind: SpendGoal['kind']
  readonly weekly: boolean
}> = [
  { flag: '--monthly-budget', kind: 'cap', weekly: false },
  { flag: '--weekly-budget', kind: 'cap', weekly: true },
  { flag: '--save-monthly', kind: 'save', weekly: false },
  { flag: '--save-weekly', kind: 'save', weekly: true },
]

export function spendGoalFrom(argv: readonly string[]): SpendGoal | undefined {
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    for (let j = 0, count = GOAL_FLAGS.length; j < count; j += 1) {
      const spec = GOAL_FLAGS[j]!
      if (!arg.startsWith(`${spec.flag}=`)) {
        continue
      }
      const usdValue = parseUsd(arg.slice(spec.flag.length + 1))
      if (usdValue === undefined) {
        throw new Error(
          `${spec.flag} needs an amount with its unit, e.g. ${spec.flag}=$1000 or ${spec.flag}=1000usd.`,
        )
      }
      return {
        kind: spec.kind,
        monthlyUsd: spec.weekly ? weeklyToMonthly(usdValue) : usdValue,
      }
    }
  }
  return undefined
}

export async function main(): Promise<number> {
  const argv = getScriptArgs()
  const update = argv.includes('--update')
  const quiet = argv.includes('--quiet')
  const goal = spendGoalFrom(argv)

  const measured = measureContextCost().totalBytes
  const file = budgetPath()
  const previous = readBudget(file)
  const verdict = compareToRatchet(measured, previous)

  if (update) {
    let next = nextBudget(measured, previous)
    if (goal !== undefined) {
      const pricing = readCachePricing()
      const usage = readTrackedUsage(defaultTranscriptDir(), {
        cacheFile: usageCacheFile(),
      })
      const worth = pricing
        ? bytesForMonthlyBudget(
            goal.monthlyUsd,
            usage,
            pricing,
            BYTES_PER_TOKEN,
          )
        : undefined
      if (worth !== undefined) {
        // A cap says what the surface may cost; a saving says what to cut off
        // the baseline. Either way the ratchet is left where it got to.
        const bytes = goal.kind === 'cap' ? worth : next.baselineBytes - worth
        next = { ...next, targetBytes: Math.max(0, bytes) }
      }
    }
    writeBudget(file, next)
    if (!quiet) {
      logger.log(
        `context-cost: measured ${bytesAndTokens(measured)}; ratchet ${next.ratchetBytes.toLocaleString()} B; target ${next.targetBytes.toLocaleString()} B.`,
      )
      logger.log(progressLine(measured, next).trimEnd())
    }
    return 0
  }
  if (verdict === 'grew') {
    logger.fail(formatVerdict(verdict, measured, previous))
    return 1
  }
  if (!quiet) {
    logger.log(formatVerdict(verdict, measured, previous))
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'fails when the always-loaded context surface grows past its recorded ceiling',
  help: `Usage: node scripts/vowen/check/context-cost-is-under-the-ratchet.mts [--update] [--quiet]

  --update  re-record the measurement and the ratchet it earns
  --quiet   print only a failure

Every gate beside this one is a ceiling on a single file, so a repo can add a
rule, a skill and a doc, pass all of them, and still cost every session more
than it did yesterday. This gates the total instead.

Two numbers live in ${BUDGET_REL}:

  measuredBytes  the surface today - where the repo is
  ratchetBytes   the ceiling it earned - what fails a check

The gap between them is working room for an ordinary edit, so only real growth
fails. It is derived by ceilingFor() from CLIENT_LIMIT_BUFFER, the same dial
every other keel ceiling comes off, so moving that one constant moves this
ratchet with it.

The ratchet never rises on its own. A lower measurement earns a tighter one,
so the ceiling only ever comes down and a repo can see how much room it has
left before it has to pay for the next addition.

Adding a rule stays fine. It has to be paid for.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
