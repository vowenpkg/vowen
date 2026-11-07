import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { fastForwardPreservingEdits } from '../../../../../scripts/vowen/git/fast-forward.mts'
import { isGitObjectId } from '../../../../../scripts/vowen/git/object-id.mts'
import {
  parseWorktreePorcelain,
  WORKTREE_LIST_ARGS,
} from '../../../../../scripts/vowen/git/worktree.mts'
import { queueWorktreeSweep } from '../../../../../scripts/vowen/worktree/sweep/worker.mts'
import { gitOk } from '../../tidying-worktrees/lib/tidy-worktrees.mts'

export async function finishLocalLand(
  repoDir: string,
  base: string,
  tip: string,
  options?: {
    expectedBaseSha?: string | undefined
    requireCleanTarget?: boolean | undefined
    queueSweep?: boolean | undefined
  },
): Promise<void> {
  const listed = await spawn('git', [...WORKTREE_LIST_ARGS], {
    cwd: repoDir,
    stdioString: true,
  })
  if (listed.code !== 0) {
    throw new Error(
      'Landing checkout lookup failed. Where: git worktree list. Saw: command failure; wanted a complete checkout list. Fix: resolve the Git error before retrying.',
    )
  }
  const holder = [...parseWorktreePorcelain(String(listed.stdout))].find(
    worktree => worktree.branch === base,
  )
  if (holder) {
    await fastForwardPreservingEdits(holder.path, tip, {
      expectedBranch: base,
      expectedHead: options?.expectedBaseSha,
      requireClean: options?.requireCleanTarget,
    })
    if (options?.queueSweep !== false) {
      await queueLocalSweep(holder.path, base)
    }
    return
  }
  const resolved = await spawn(
    'git',
    ['rev-parse', '--verify', `refs/heads/${base}`],
    { cwd: repoDir, stdioString: true },
  )
  const oldTip = String(resolved.stdout).trim()
  if (resolved.code !== 0 || !isGitObjectId(oldTip)) {
    throw new Error(
      'Landing base lookup failed. Where: local target ref. Saw: no commit identity; wanted a full Git object ID. Fix: repair the target ref before retrying.',
    )
  }
  if (options?.expectedBaseSha && oldTip !== options.expectedBaseSha) {
    throw new Error('Local landing target changed before ref update.')
  }
  if (!(await gitOk(repoDir, ['merge-base', '--is-ancestor', oldTip, tip]))) {
    throw new Error(
      'Local landing base moved; prepare and validate a new candidate before retrying.',
    )
  }
  if (
    !(await gitOk(repoDir, [
      'update-ref',
      `refs/heads/${base}`,
      tip,
      options?.expectedBaseSha ?? oldTip,
    ]))
  ) {
    throw new Error(
      `land: local ${base} moved while landing — not updating it out from under the writer.\n  Fix: re-run land.`,
    )
  }
  if (options?.queueSweep !== false) {
    await queueLocalSweep(repoDir, base)
  }
}

function queueLocalSweep(repoRoot: string, targetRef: string) {
  return queueWorktreeSweep({ repoRoot, reason: 'land', targetRef }).catch(
    () => undefined,
  )
}
