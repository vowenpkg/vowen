/*
 * @file The closing report `consolidate-commits.mts` prints once the regroup
 *   has verified its tree against the original tip.
 *
 *   Two pure builders: the push sentence that tells the operator whether a
 *   normal push suffices, and the one-line summary that names the new commit
 *   count, the backup ref, and the recovery command. Nothing here spawns git —
 *   the caller resolves every ref and hands the facts in.
 */

import type { PreRewriteBackup } from './backup.mts'
import { backupRecoveryHint } from './backup.mts'

/**
 * How the rewritten branch must reach origin: a plain fast-forward push, a
 * separately authorized lease force-push, or unknown when no origin default
 * ref resolved.
 */
export type RewritePushDisposition = 'fast-forward' | 'lease-force' | 'unknown'

/**
 * The sentence naming the push the rewritten branch needs. The rewrite itself
 * never pushes, so this is the operator's instruction rather than an action.
 */
export function rewritePushGuidance(config: {
  disposition: RewritePushDisposition
  originRef: string | undefined
}): string {
  const cfg = { __proto__: null, ...config } as {
    disposition: RewritePushDisposition
    originRef: string | undefined
  }
  const originLabel = cfg.originRef ?? 'the origin default ref'
  if (cfg.disposition === 'fast-forward') {
    return `${originLabel} is an ancestor of the new tip; use a normal git push.`
  }
  if (cfg.disposition === 'lease-force') {
    return `${originLabel} is not an ancestor of the new tip; pushing requires a separately authorized lease force-push.`
  }
  return 'No origin default ref is available; inspect the destination lineage before pushing.'
}

/**
 * The success line closing a completed consolidation: how many logical commits
 * replaced how many originals, that the tree is byte-identical to the original
 * tip, where the pre-rewrite tip is parked, and how to push from here.
 */
export function consolidationSummary(config: {
  backup: PreRewriteBackup
  bumpKeptLast: boolean
  logicalCommitCount: number
  originalCommitCount: number
  originalTip: string
  pushGuidance: string
}): string {
  const cfg = { __proto__: null, ...config } as {
    backup: PreRewriteBackup
    bumpKeptLast: boolean
    logicalCommitCount: number
    originalCommitCount: number
    originalTip: string
    pushGuidance: string
  }
  const { backup, originalCommitCount } = cfg
  const plural = originalCommitCount === 1 ? '' : 's'
  const originalCommitLabel = `${originalCommitCount} original commit${plural}`
  const bumpNote = cfg.bumpKeptLast ? ' + bump last' : ''
  return (
    `[consolidate-commits] done: ${cfg.logicalCommitCount} logical commit(s)` +
    `${bumpNote}, tree byte-identical to ${cfg.originalTip.slice(0, 12)}. ` +
    `${originalCommitLabel} replaced; the original tip is parked at ${backup.ref} ` +
    `(${backup.destination}) — recover with \`${backupRecoveryHint(backup)}\`. ` +
    `Push separately: ${cfg.pushGuidance}`
  )
}
