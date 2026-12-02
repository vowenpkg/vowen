import { parseArgs } from 'node:util'

import { REPO_ROOT } from '../../paths.mts'
import { getScriptArgs } from '../../process/script-output.mts'

import {
  MAX_WORKTREE_SWEEP_BUDGET_MS,
  WORKTREE_REMOVAL_RECOVERY_RESERVE_MS,
} from '../command.mts'
import { validateRetainedPaths } from '../retained-files.mts'

import type { WorktreeSweepConfig } from '../../worktree-sweep.mts'

export const DEFAULT_WORKTREE_SWEEP_BUDGET_MS = 120_000

function validateReviewedDiscard(
  config: WorktreeSweepConfig,
): string | undefined {
  if (!config.discardReviewed) {
    return undefined
  }
  if (!config.candidatePath) {
    return 'reviewed discard requires one candidate worktree path'
  }
  if (config.land || config.reconcileRetainedPaths?.length) {
    return 'reviewed discard cannot be combined with worktree landing or retained-file reconciliation'
  }
  return undefined
}

function validateUniqueOptions(
  tokens: ReadonlyArray<
    | { kind: 'option'; name: string }
    | { kind: 'positional' | 'option-terminator' }
  >,
): void {
  const seen = new Set<string>()
  for (let index = 0, { length } = tokens; index < length; index += 1) {
    const token = tokens[index]!
    if (token.kind !== 'option') {
      continue
    }
    if (seen.has(token.name) && token.name !== 'reconcile-retained-file') {
      throw new TypeError(`Duplicate worktree sweep option: --${token.name}`)
    }
    seen.add(token.name)
  }
}

function parseBudget(value: string | undefined): number | undefined {
  const budgetMs = value === undefined ? undefined : Number(value)
  if (
    budgetMs !== undefined &&
    (!Number.isInteger(budgetMs) ||
      budgetMs <= 0 ||
      budgetMs > MAX_WORKTREE_SWEEP_BUDGET_MS)
  ) {
    throw new TypeError(
      'Invalid worktree sweep budget. Supply milliseconds from 1 through 900000.',
    )
  }
  return budgetMs
}

export function validateSweepConfig(
  config: WorktreeSweepConfig,
): string | undefined {
  const budgetMs = config.budgetMs ?? DEFAULT_WORKTREE_SWEEP_BUDGET_MS
  const staleDays = config.staleDays ?? 0
  if (
    !Number.isFinite(budgetMs) ||
    budgetMs <= 0 ||
    budgetMs > MAX_WORKTREE_SWEEP_BUDGET_MS ||
    !Number.isFinite(staleDays) ||
    staleDays < 0
  ) {
    return 'invalid worktree sweep budget or age'
  }
  if (
    config.land &&
    config.fix &&
    budgetMs <= WORKTREE_REMOVAL_RECOVERY_RESERVE_MS + 5000
  ) {
    return 'worktree landing requires more than 35 seconds for verified cleanup'
  }
  if (config.reconcileRetainedPaths?.length && !config.candidatePath) {
    return 'retained-file reconciliation requires --candidate'
  }
  const discardError = validateReviewedDiscard(config)
  if (discardError) {
    return discardError
  }
  return undefined
}

export function parseWorktreeSweepArgs(
  args: readonly string[],
  options?: { readonly land?: boolean | undefined } | undefined,
): WorktreeSweepConfig {
  const optionValues = Object.assign(
    Object.create(null) as { land?: boolean | undefined },
    options,
  )
  const { land = false } = optionValues
  const { values, tokens } = parseArgs({
    args: getScriptArgs({ argv: args }),
    options: {
      'budget-ms': { type: 'string' },
      candidate: { type: 'string' },
      fix: { default: false, type: 'boolean' },
      'reconcile-retained-file': { multiple: true, type: 'string' },
      'stale-days': { default: '0', type: 'string' },
      target: { type: 'string' },
    },
    strict: true,
    tokens: true,
  })
  validateUniqueOptions(tokens)
  if (
    values.candidate !== undefined &&
    (!values.candidate.trim() || values.candidate.includes('\0'))
  ) {
    throw new TypeError(
      'Invalid worktree candidate path. Supply one registered worktree path.',
    )
  }
  const reconcileRetainedPaths = values['reconcile-retained-file'] ?? []
  const invalidRetainedPaths = validateRetainedPaths(reconcileRetainedPaths)
  if (invalidRetainedPaths) {
    throw new TypeError(invalidRetainedPaths)
  }
  if (reconcileRetainedPaths.length > 0 && values.candidate === undefined) {
    throw new TypeError(
      'Retained-file reconciliation requires --candidate with one registered worktree.',
    )
  }
  const budgetMs = parseBudget(values['budget-ms'])
  const config = {
    __proto__: null,
    budgetMs,
    candidatePath: values.candidate,
    fix: values['fix'] === true,
    land,
    repoRoot: REPO_ROOT,
    reconcileRetainedPaths,
    staleDays: Number(values['stale-days']),
    targetRef: values.target,
  }
  const invalidConfig = validateSweepConfig(config)
  if (invalidConfig) {
    throw new TypeError(invalidConfig)
  }
  return config
}
