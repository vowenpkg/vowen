import { spawn } from '../../../../../../../.vowen/scripts/process/child-process.mts'

import { fastForwardPreservingEdits } from '../../../../../../../.vowen/scripts/git/fast-forward.mts'
import { isGitObjectId } from '../../../../../../../.vowen/scripts/git/object-id.mts'
import {
  parseWorktreePorcelain,
  WORKTREE_LIST_ARGS,
} from '../../../../../../../.vowen/scripts/git/worktree.mts'
import { queueWorktreeSweep } from '../../../../../../../.vowen/scripts/worktree/sweep/worker.mts'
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
  const holder = await localBaseWorktree(repoDir, base)
  if (holder) {
    await fastForwardHolder(holder.path, base, tip, options)
    if (options?.queueSweep !== false) {
      await queueLocalSweep(holder.path, base)
    }
    return
  }
  await updateLocalBaseRef(repoDir, base, tip, options?.expectedBaseSha)
  if (options?.queueSweep !== false) {
    await queueLocalSweep(repoDir, base)
  }
}

async function localBaseWorktree(
  repoDir: string,
  base: string,
): Promise<{ path: string } | undefined> {
  const listed = await spawn('git', [...WORKTREE_LIST_ARGS], {
    cwd: repoDir,
    stdioString: true,
  })
  if (listed.code !== 0) {
    throw new Error(
      'Landing checkout lookup failed. Where: git worktree list. Saw: command failure; wanted a complete checkout list. Fix: resolve the Git error before retrying.',
    )
  }
  return [...parseWorktreePorcelain(String(listed.stdout))].find(
    worktree => worktree.branch === base,
  )
}

async function fastForwardHolder(
  worktreePath: string,
  base: string,
  tip: string,
  options?: {
    expectedBaseSha?: string | undefined
    requireCleanTarget?: boolean | undefined
  },
): Promise<void> {
  await fastForwardPreservingEdits(worktreePath, tip, {
    expectedBranch: base,
    expectedHead: options?.expectedBaseSha,
    requireClean: options?.requireCleanTarget,
  })
}

async function updateLocalBaseRef(
  repoDir: string,
  base: string,
  tip: string,
  expectedBaseSha?: string | undefined,
): Promise<void> {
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
  if (expectedBaseSha && oldTip !== expectedBaseSha) {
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
      expectedBaseSha ?? oldTip,
    ]))
  ) {
    throw new Error(
      `land: local ${base} moved while landing — not updating it out from under the writer.\n  Fix: re-run land.`,
    )
  }
}

function queueLocalSweep(repoRoot: string, targetRef: string) {
  return queueWorktreeSweep({ repoRoot, reason: 'land', targetRef }).catch(
    () => undefined,
  )
}
