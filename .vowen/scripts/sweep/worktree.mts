import { sweepWorktrees } from '../worktree-sweep.mts'

import type {
  WorktreeSweepConfig,
  WorktreeSweepResult,
} from '../worktree-sweep.mts'

export interface WorktreeSweepLaneOptions {
  readonly candidatePath?: string | undefined
  readonly staleDays?: number | undefined
  readonly targetRef?: string | undefined
}

export interface SweepLaneContext {
  readonly deadline: number
  readonly repoRoot: string
  readonly worktree?: WorktreeSweepLaneOptions | undefined
}

export interface SweepLaneResult {
  readonly data?: WorktreeSweepResult | undefined
  readonly errors: readonly string[]
  readonly lane: 'worktrees'
  readonly ok: boolean
}

export async function runWorktreeSweepLane(
  context: SweepLaneContext,
): Promise<SweepLaneResult> {
  const budgetMs = Math.max(1, context.deadline - Date.now())
  const worktree = context.worktree ?? {}
  const config: WorktreeSweepConfig = {
    budgetMs,
    candidatePath: worktree.candidatePath,
    fix: true,
    repoRoot: context.repoRoot,
    staleDays: worktree.staleDays,
    targetRef: worktree.targetRef,
  }
  const data = await sweepWorktrees(config)
  return {
    data,
    errors: data.errors,
    lane: 'worktrees',
    ok: data.errors.length === 0,
  }
}
