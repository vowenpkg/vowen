#!/usr/bin/env node
import { parseArgs } from 'node:util'

import { REPO_ROOT } from '../../paths.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import { resolveWorktreePath } from '../../git/worktree.mts'
import { describeKeep } from '../../worktree/policy.mts'
import {
  DEFAULT_WORKTREE_SWEEP_BUDGET_MS,
  sweepWorktrees,
} from '../../worktree-sweep.mts'
import type {
  WorktreeSweepResult,
  WorktreeSweepRuntime,
} from '../../worktree-sweep.mts'
import { logWorktreeSweepResult } from '../sweep/output.mts'

export interface ReviewedDiscardOptions {
  readonly fix?: boolean | undefined
  readonly repoRoot?: string | undefined
}

export interface ReviewedDiscardRunOptions extends ReviewedDiscardOptions {
  readonly runtime?: WorktreeSweepRuntime | undefined
}

export function parseReviewedDiscardArgs(
  args: readonly string[],
): ReviewedDiscardOptions {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: getScriptArgs({ argv: args }),
    options: { fix: { default: false, type: 'boolean' } },
    strict: true,
  })
  const { 0: candidatePath } = positionals
  if (
    positionals.length !== 1 ||
    !candidatePath?.trim() ||
    candidatePath.includes('\0')
  ) {
    throw new TypeError(
      `Invalid reviewed-discard candidate. Where: command arguments. Saw: ${JSON.stringify(positionals)}; wanted one exact registered worktree path. Fix: copy one path from \`git worktree list\` and retry.`,
    )
  }
  return { fix: values.fix === true }
}

export async function runReviewedDiscard(
  candidatePath: string,
  config: ReviewedDiscardRunOptions,
): Promise<WorktreeSweepResult> {
  const options = { __proto__: null, ...config }
  const result = await sweepWorktrees(
    {
      budgetMs: DEFAULT_WORKTREE_SWEEP_BUDGET_MS,
      candidatePath,
      discardReviewed: true,
      fix: options.fix,
      repoRoot: options.repoRoot ?? REPO_ROOT,
    },
    options.runtime,
  )
  if (options.fix) {
    const resolvedCandidatePath = resolveWorktreePath(candidatePath)
    const verdict = result.verdicts.find(
      item => item.entry.path === resolvedCandidatePath,
    )
    if (verdict?.keep) {
      result.errors.push(
        `Reviewed worktree was preserved. Where: ${resolvedCandidatePath}. Saw: ${describeKeep(verdict.keep)}; wanted a removable candidate. Fix: resolve the safety reason or keep the worktree.`,
      )
    }
  }
  return result
}

export async function main(): Promise<ScriptResult> {
  const { 0: candidatePath } = getScriptArgs()
  if (!candidatePath) {
    throw new TypeError('Supply one reviewed worktree path.')
  }
  const options = parseReviewedDiscardArgs(getScriptArgs())
  const result = await runReviewedDiscard(candidatePath, options)
  logWorktreeSweepResult(result)
  return {
    data: result,
    exitCode: result.errors.length ? 1 : 0,
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'preview or remove one explicitly reviewed worktree',
  help: 'Usage: pnpm run worktree:discard-reviewed <path> [--fix]\nDefault: preview. Use --fix only after reviewing the exact candidate; it discards that worktree and its local edits. Active, locked, primary, target, dependency-linked, and unsafe submodule worktrees remain protected.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
