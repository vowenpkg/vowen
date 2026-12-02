import { getScriptLogger } from '../../process/script-output.mts'
import { describeKeep } from '../policy.mts'
import type { WorktreeSweepResult } from '../../worktree-sweep.mts'

const logger = getScriptLogger()

export function logWorktreeSweepResult(result: WorktreeSweepResult): void {
  for (const warning of result.warnings ?? []) {
    logger.warn(warning)
  }
  for (const error of result.errors) {
    logger.error(error)
  }
  for (const landing of result.landings ?? []) {
    if (
      landing.status === 'planned' ||
      landing.status === 'landed' ||
      landing.status === 'already-contained'
    ) {
      const status =
        landing.status === 'already-contained'
          ? 'already contained'
          : landing.status
      logger.log(
        `${landing.candidatePath}: ${status} ${landing.commits.length} commit(s)${landing.tip ? ` at ${landing.tip}` : ''}`,
      )
    } else if (landing.reason) {
      logger.log(`${landing.candidatePath}: held (${landing.reason})`)
    }
  }
  for (const verdict of result.verdicts) {
    if (verdict.keep === 'primary') continue
    logger.log(
      `${verdict.entry.path}: ${verdict.keep ? describeKeep(verdict.keep) : result.removed.includes(verdict.entry.path) ? 'removed' : 'removable'}`,
    )
  }
  for (const retained of result.retainedFiles ?? []) {
    logger.log(
      `${retained.candidatePath}: retained ${retained.paths.join(', ')} at ${retained.retainedCommit}${retained.removedPaths.length ? `; removed ${retained.removedPaths.join(', ')}` : ''}`,
    )
  }
}
