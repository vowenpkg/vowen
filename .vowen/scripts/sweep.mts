import { parseArgs } from 'node:util'

import { errorMessage } from './errors/message.mts'
import { REPO_ROOT } from './paths.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import { getScriptArgs } from './process/script-output.mts'
import { parseResourceSweepArgs } from './process/resource-sweep.mts'
import { MAX_WORKTREE_SWEEP_BUDGET_MS } from './worktree/command.mts'
import { runResourceSweepLane } from './sweep/resources.mts'
import { runWorktreeSweepLane } from './sweep/worktree.mts'

import type {
  SweepLaneContext,
  SweepLaneResult,
  WorktreeSweepLaneOptions,
} from './sweep/worktree.mts'
import type {
  ResourceSweepLaneContext,
  ResourceSweepLaneResult,
} from './sweep/resources.mts'
import type { ResourceSweepParseResult } from './process/resource-sweep.mts'
import type { ScriptMeta } from './process/main/run.mts'
import type { ScriptResult } from './process/script-result.mts'

export const DEFAULT_SWEEP_BUDGET_MS = 120_000

export interface SweepOptions {
  readonly budgetMs?: number | undefined
  readonly lanes?: readonly SweepLane[] | undefined
  readonly repoRoot?: string | undefined
  readonly resources?: ResourceSweepParseResult | undefined
  readonly worktree?: WorktreeSweepLaneOptions | undefined
}

export interface SweepContext
  extends SweepLaneContext, ResourceSweepLaneContext {
  readonly resources: ResourceSweepParseResult
}

export interface SweepLane {
  readonly id: 'resources' | 'worktrees'
  readonly run: (
    context: SweepContext,
  ) => Promise<SweepLaneResult | ResourceSweepLaneResult>
}

export interface SweepResult {
  readonly budgetMs: number
  readonly errors: readonly string[]
  readonly fix: boolean
  readonly lanes: ReadonlyArray<SweepLaneResult | ResourceSweepLaneResult>
}

export const SWEEP_LANES: readonly SweepLane[] = [
  { id: 'worktrees', run: runWorktreeSweepLane },
]

export const RESOURCE_SWEEP_LANES: readonly SweepLane[] = [
  { id: 'resources', run: runResourceSweepLane },
]

// Sweep flags share one compatibility parser.
// oxlint-disable-next-line complexity -- flags
function parseSweepArgs(args: readonly string[]): SweepOptions {
  const { values, tokens } = parseArgs({
    args: getScriptArgs({ argv: args }),
    options: {
      'budget-ms': { type: 'string' },
      candidate: { type: 'string' },
      'dry-run': { default: false, type: 'boolean' },
      resources: { default: false, type: 'boolean' },
      'stale-days': { type: 'string' },
      target: { type: 'string' },
    },
    strict: true,
    tokens: true,
  })
  const seen = new Set<string>()
  for (const token of tokens) {
    if (token.kind !== 'option') {
      continue
    }
    if (seen.has(token.name)) {
      throw new TypeError(`Duplicate sweep option: --${token.name}`)
    }
    seen.add(token.name)
  }
  const budgetMs =
    values['budget-ms'] === undefined ? undefined : Number(values['budget-ms'])
  if (
    budgetMs !== undefined &&
    (!Number.isInteger(budgetMs) ||
      budgetMs <= 0 ||
      budgetMs > MAX_WORKTREE_SWEEP_BUDGET_MS)
  ) {
    throw new TypeError(
      'Invalid sweep budget. Supply milliseconds from 1 through 900000.',
    )
  }
  if (values.resources === true) {
    const resources = parseResourceSweepArgs(args)
    return {
      budgetMs: resources.budgetMs,
      resources,
    }
  }
  if (values['dry-run'] === true) {
    throw new TypeError('Sweep --dry-run requires --resources.')
  }
  const staleDays =
    values['stale-days'] === undefined
      ? undefined
      : Number(values['stale-days'])
  if (
    staleDays !== undefined &&
    (!Number.isFinite(staleDays) || staleDays < 0)
  ) {
    throw new TypeError('Invalid stale age. Supply zero or a positive number.')
  }
  return {
    budgetMs,
    worktree: {
      candidatePath: values.candidate,
      staleDays,
      targetRef: values.target,
    },
  }
}

// Every lane must report its own deadline outcome.
// oxlint-disable-next-line complexity -- lanes
export async function runSweep(
  options: SweepOptions = {},
): Promise<SweepResult> {
  const opts = { __proto__: null, ...options } as SweepOptions
  const budgetMs = opts.budgetMs ?? DEFAULT_SWEEP_BUDGET_MS
  if (
    !Number.isInteger(budgetMs) ||
    budgetMs <= 0 ||
    budgetMs > MAX_WORKTREE_SWEEP_BUDGET_MS
  ) {
    return {
      budgetMs,
      errors: ['invalid sweep budget'],
      fix: options.resources?.fix ?? true,
      lanes: [],
    }
  }
  const deadline = Date.now() + budgetMs
  const context: SweepContext = {
    deadline,
    repoRoot: opts.repoRoot ?? REPO_ROOT,
    resources: opts.resources ?? { fix: false },
    worktree: opts.worktree,
  }
  const selectedLanes =
    options.lanes ?? (options.resources ? RESOURCE_SWEEP_LANES : SWEEP_LANES)
  const results: Array<SweepLaneResult | ResourceSweepLaneResult> = []
  const errors: string[] = []
  for (let i = 0, { length } = selectedLanes; i < length; i += 1) {
    const lane = selectedLanes[i]!
    if (Date.now() >= deadline) {
      const error = `sweep budget exhausted before lane ${lane.id}`
      errors.push(error)
      results.push({ errors: [error], lane: lane.id, ok: false })
      break
    }
    try {
      const result = await lane.run(context)
      results.push(result)
      errors.push(...result.errors)
    } catch (error) {
      const message = `sweep lane ${lane.id} failed: ${errorMessage(error)}`
      errors.push(message)
      results.push({ errors: [message], lane: lane.id, ok: false })
    }
  }
  return {
    budgetMs,
    errors,
    fix: options.resources?.fix ?? true,
    lanes: results,
  }
}

export async function main(argv: readonly string[]): Promise<ScriptResult> {
  const result = await runSweep(parseSweepArgs(argv))
  return { data: result, exitCode: result.errors.length > 0 ? 1 : 0 }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'sweep registered local cleanup lanes with one bounded deadline',
  help: 'Usage: pnpm run sweep [--budget-ms N] [--candidate path] [--target branch] [--stale-days N]\n       pnpm run sweep --resources [--dry-run] [--budget-ms N]\nThe default sweeps inactive worktrees. Resource sweeps safely repair eligible processes, then poll protected processes with bounded backoff. Use --dry-run for read-only inspection.',
  json: 'result',
  intents: [
    'sweep local cleanup lanes and resources',
    'clean stale resources and worktrees',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs()), SCRIPT_META)
}
