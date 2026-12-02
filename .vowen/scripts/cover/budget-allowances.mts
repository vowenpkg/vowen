import { readFileSync } from 'node:fs'

import { COVER_BUDGET_MS, laneBudgetMs } from '../constants/test-budget.mts'
import type { TestLane } from '../constants/test-budget.mts'
import type { CoverageBudgetExpiry } from '../constants/test-budget.mts'
import { addCalendarMonth } from '../temporal/calendar-month.mts'
import { coverConfigPath } from './discovery.mts'

const coverageDateFormatter = new Intl.DateTimeFormat('en', {
  calendar: 'iso8601',
  numberingSystem: 'latn',
  timeZone: 'UTC',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export interface CoverageBudgetAllowance {
  maxMs: number
  reason: string
  created: string
  expires: string
  measuredMs?: number | undefined
  node?: string | undefined
  platform?: string | undefined
  runId?: string | undefined
}

export interface CoverageBudgetPolicy {
  baseMs: Record<TestLane, number>
  effectiveMs: Record<TestLane, number>
  allowances: Partial<Record<TestLane, CoverageBudgetAllowance>>
}

export interface CoverageBudgetOptions {
  allowances?: unknown | undefined
  configuredFast?: number | undefined
  today?: string | undefined
}

export function currentCoverageDate(): string {
  const parts = new Map(
    coverageDateFormatter.formatToParts().map(part => [part.type, part.value]),
  )
  return `${parts.get('year')!}-${parts.get('month')!}-${parts.get('day')!}`
}

function coverageAllowanceError(where: string, detail: string): Error {
  return new Error(
    `Invalid coverage budget allowance.\nWhere: cover.budgetAllowances${where}.\n` +
      `Saw: ${detail}; wanted a valid, unexpired allowance of at most one calendar month or expires: never.\n` +
      'Fix: remove the allowance or explicitly renew its dates, reason, and measured maximum.',
  )
}

function coverageAllowanceObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function coverageAllowanceDate(value: unknown, where: string): string {
  if (typeof value !== 'string') {
    throw coverageAllowanceError(
      where,
      'a date that is not a YYYY-MM-DD string',
    )
  }
  try {
    addCalendarMonth(value)
  } catch {
    throw coverageAllowanceError(
      where,
      `invalid calendar date ${JSON.stringify(value)}`,
    )
  }
  return value
}

function coverageAllowanceReceipt(
  value: Record<string, unknown>,
  where: string,
  baseMs: number,
  maxMs: number,
): Pick<CoverageBudgetAllowance, 'measuredMs' | 'node' | 'platform' | 'runId'> {
  const measuredMs = value['measuredMs']
  if (
    measuredMs !== undefined &&
    (typeof measuredMs !== 'number' ||
      !Number.isSafeInteger(measuredMs) ||
      measuredMs <= baseMs ||
      measuredMs > maxMs)
  ) {
    throw coverageAllowanceError(where, 'an invalid measured maximum')
  }
  const receipt: Record<string, string | number | undefined> = {}
  if (measuredMs !== undefined) {
    receipt['measuredMs'] = measuredMs
  }
  for (const field of ['node', 'platform', 'runId'] as const) {
    const metadata = value[field]
    if (metadata !== undefined && (typeof metadata !== 'string' || !metadata)) {
      throw coverageAllowanceError(where, `an invalid ${field} receipt`)
    }
    if (metadata !== undefined) {
      receipt[field] = metadata as string
    }
  }
  return receipt
}

function readCoverageAllowance(
  value: unknown,
  lane: TestLane,
  today: string,
  baseMs: number,
): CoverageBudgetAllowance {
  const where = `.${lane}`
  if (!coverageAllowanceObject(value)) {
    throw coverageAllowanceError(where, 'a non-object allowance')
  }
  const { maxMs, reason } = value
  if (
    Object.keys(value).some(
      key =>
        ![
          'maxMs',
          'reason',
          'created',
          'expires',
          'measuredMs',
          'node',
          'platform',
          'runId',
        ].includes(key),
    )
  ) {
    throw coverageAllowanceError(where, 'unknown allowance fields')
  }
  if (
    typeof maxMs !== 'number' ||
    !Number.isSafeInteger(maxMs) ||
    maxMs <= baseMs ||
    maxMs > COVER_BUDGET_MS.ci
  ) {
    throw coverageAllowanceError(
      where,
      `a maximum outside (${baseMs}, ${COVER_BUDGET_MS.ci}] milliseconds`,
    )
  }
  if (typeof reason !== 'string' || !reason.trim()) {
    throw coverageAllowanceError(where, 'an empty reason')
  }
  const receipt = coverageAllowanceReceipt(value, where, baseMs, maxMs)
  const created = coverageAllowanceDate(value['created'], `${where}.created`)
  const expires =
    value['expires'] === 'never'
      ? 'never'
      : coverageAllowanceDate(value['expires'], `${where}.expires`)
  if (
    created > today ||
    (expires !== 'never' &&
      (expires <= today || expires > addCalendarMonth(created)))
  ) {
    throw coverageAllowanceError(
      where,
      `dates ${created} through ${expires} evaluated on ${today} UTC`,
    )
  }
  return {
    maxMs,
    reason: reason.trim(),
    created,
    expires,
    ...receipt,
  }
}

export function resolveCoverageBudgets(
  options?: CoverageBudgetOptions | undefined,
): CoverageBudgetPolicy {
  const opts = { __proto__: null, ...options } as typeof options
  const today = coverageAllowanceDate(
    opts?.today ?? currentCoverageDate(),
    '.today',
  )
  const baseMs = {
    fast: laneBudgetMs('fast', { configuredFast: opts?.configuredFast }),
    mid: laneBudgetMs('mid'),
    slow: laneBudgetMs('slow'),
  }
  const policy: CoverageBudgetPolicy = {
    baseMs,
    effectiveMs: { ...baseMs },
    allowances: {},
  }
  const allowances = opts?.allowances
  if (allowances === undefined) {
    return policy
  }
  if (!coverageAllowanceObject(allowances)) {
    throw coverageAllowanceError('', 'a non-object allowance map')
  }
  for (const [key, value] of Object.entries(allowances)) {
    if (key !== 'fast' && key !== 'mid' && key !== 'slow') {
      throw coverageAllowanceError('', `unknown lane ${JSON.stringify(key)}`)
    }
    const allowance = readCoverageAllowance(value, key, today, baseMs[key])
    policy.allowances[key] = allowance
    policy.effectiveMs[key] = allowance.maxMs
  }
  return policy
}

export function readCoverageBudgets(
  repoRoot: string,
  options: { renewLane?: TestLane | undefined } = {},
): CoverageBudgetPolicy {
  const filename = coverConfigPath(repoRoot)
  if (filename === undefined) {
    return resolveCoverageBudgets()
  }
  const settings: unknown = JSON.parse(readFileSync(filename, 'utf8'))
  if (!coverageAllowanceObject(settings)) {
    throw coverageAllowanceError('', 'a non-object repository configuration')
  }
  const cover = settings['cover']
  if (cover !== undefined && !coverageAllowanceObject(cover)) {
    throw coverageAllowanceError('', 'a non-object cover configuration')
  }
  const vitest = settings['vitest']
  const configuredFast = coverageAllowanceObject(vitest)
    ? vitest['testBudgetMs']
    : undefined
  let allowances = cover?.['budgetAllowances']
  if (options.renewLane && coverageAllowanceObject(allowances)) {
    const renewed = { ...allowances }
    delete renewed[options.renewLane]
    allowances = renewed
  }
  return resolveCoverageBudgets({
    allowances,
    configuredFast:
      typeof configuredFast === 'number' ? configuredFast : undefined,
  })
}

export function createCoverageBudgetAllowance(
  maxMs: number,
  reason: string,
  options?:
    | {
        today?: string | undefined
        expires?: CoverageBudgetExpiry | undefined
        measuredMs?: number | undefined
        node?: string | undefined
        platform?: string | undefined
        runId?: string | undefined
      }
    | undefined,
): CoverageBudgetAllowance {
  const opts = { __proto__: null, ...options } as typeof options
  const created = coverageAllowanceDate(
    opts?.today ?? currentCoverageDate(),
    '.created',
  )
  return readCoverageAllowance(
    {
      maxMs,
      reason,
      created,
      expires: opts?.expires === 'never' ? 'never' : addCalendarMonth(created),
      measuredMs: opts?.measuredMs,
      node: opts?.node,
      platform: opts?.platform,
      runId: opts?.runId,
    },
    'fast',
    created,
    0,
  )
}

export function coverageRunBudgetMs(
  policy: CoverageBudgetPolicy,
  targetMs: number,
  options?: { lane?: TestLane | undefined } | undefined,
): number {
  const opts = { __proto__: null, ...options } as typeof options
  const lanes: TestLane[] = opts?.lane ? [opts.lane] : ['fast', 'mid', 'slow']
  const increaseMs = lanes.reduce(
    (sum, lane) => sum + policy.effectiveMs[lane] - policy.baseMs[lane],
    0,
  )
  return Math.min(COVER_BUDGET_MS.ci, targetMs + increaseMs)
}
