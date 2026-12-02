/**
 * @file Shared git-state predicate. `isInTransientGitState(repoDir)` is true
 *   when a repo is NOT on a normal branch tip — detached HEAD or an in-progress
 *   rebase / merge / cherry-pick. A fresh commit in that state lands on a stale
 *   or throwaway ref, so sync auto-commit (sync-scaffolding/commit.mts) and
 *   the no-sync-transient-git-guard hook both gate on this. Single
 *   source of truth so the two paths can't drift.
 */

import {
  hasSequencerMarkerFs,
  resolveGitCheckoutFs,
} from '../../../../../../../.vowen/scripts/git/fs-checkout.mts'

const TRANSIENT_MARKERS: readonly string[] = [
  'CHERRY_PICK_HEAD',
  'MERGE_HEAD',
  'rebase-apply',
  'rebase-merge',
]

/**
 * True when a fresh commit in `repoDir` would land on a stale or transient ref.
 * Covers a missing `.git`, detached HEAD, and in-progress rebase / merge /
 * cherry-pick (each leaves a marker dir or file under `.git/`).
 */
export function isInTransientGitState(repoDir: string): boolean {
  const checkout = resolveGitCheckoutFs(repoDir)
  if (!checkout || checkout.detached || !checkout.branch) {
    return true
  }
  return hasSequencerMarkerFs(checkout.gitDirectory, TRANSIENT_MARKERS)
}
