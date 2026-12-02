import process from 'node:process'

import { resolveWorktreePath } from '../../git/worktree.mts'
import { inspectLandedWorktree } from '../landed.mts'
import { inspectRetainedFiles } from '../retained-files.mts'
import { containsWorktreePath } from '../safety.mts'

import type { KeepReason, WorktreeEntry, WorktreeVerdict } from '../policy.mts'
import type {
  WorktreeCommand,
  WorktreeSafetyConfig,
  WorktreeSafetyReason,
} from '../safety.mts'
import type { RetainedFileProof } from '../retained-files.mts'
import type {
  WorktreeRemovalConfig,
  WorktreeRemovalResult,
} from '../removal.mts'

const MS_PER_DAY = 86_400_000

export interface WorktreeInspection {
  deadline: number
  discardReviewed?: boolean | undefined
  entry: WorktreeEntry
  inspectSafety: boolean
  inspect: (
    config: WorktreeSafetyConfig,
  ) => Promise<WorktreeSafetyReason | undefined>
  primaryPath: string
  repoRoot: string
  reconcileRetainedPaths?: readonly string[] | undefined
  retainedProof?: RetainedFileProof | undefined
  retainedReason?: string | undefined
  remove: (config: WorktreeRemovalConfig) => Promise<WorktreeRemovalResult>
  retainedPaths: readonly string[]
  run: WorktreeCommand
  staleDays: number
  targetRef: string
}

async function hasWorktreeAge(config: WorktreeInspection): Promise<boolean> {
  if (config.staleDays <= 0) {
    return true
  }
  const log = await config.run(['log', '-1', '--format=%ct'], config.entry.path)
  const ageMs = Date.now() - Number.parseInt(log.stdout.trim(), 10) * 1000
  return (
    log.code === 0 &&
    Number.isFinite(ageMs) &&
    ageMs >= config.staleDays * MS_PER_DAY
  )
}

function retainedStatusMatches(
  config: WorktreeInspection,
  status: { stdout: string },
): boolean {
  if (!status.stdout || !config.retainedProof) {
    return true
  }
  const selected = new Set(
    config.retainedProof.paths
      .filter(snapshot => snapshot.present)
      .map(snapshot => snapshot.path),
  )
  const records = status.stdout.split('\0').filter(Boolean)
  if (
    records.length !== selected.size ||
    records.some(
      record => !record.startsWith('?? ') || !selected.has(record.slice(3)),
    )
  ) {
    config.retainedReason =
      'tracked dirt or unselected untracked content is present'
    return false
  }
  return true
}

async function inspectAncestor(
  config: WorktreeInspection,
  head: string,
): Promise<'landed' | 'unlanded' | 'unverified'> {
  const merged = await config.run(
    ['merge-base', '--is-ancestor', head, config.targetRef],
    config.entry.path,
  )
  if (merged.code === 0) {
    return 'landed'
  }
  return merged.code === 1
    ? inspectLandedWorktree({
        deadline: config.deadline,
        head,
        repoRoot: config.entry.path,
        run: config.run,
        targetRef: config.targetRef,
      })
    : 'unverified'
}

function protectedWorktreeReason(
  config: WorktreeInspection,
): KeepReason | undefined {
  const { entry } = config
  if (
    entry.branch &&
    `refs/heads/${entry.branch}` === config.targetRef &&
    entry.path !== config.primaryPath
  ) {
    return 'target'
  }
  if (entry.path === config.primaryPath) {
    return 'primary'
  }
  if (entry.locked) {
    return 'locked'
  }
  if (entry.prunable) {
    return 'prunable'
  }
  // oxlint-disable-next-line vowen/no-process-cwd-in-scripts-hooks -- protects cwd
  if (containsWorktreePath(entry.path, resolveWorktreePath(process.cwd()))) {
    return 'current'
  }
  return undefined
}

export async function inspectWorktree(
  config: WorktreeInspection,
): Promise<WorktreeVerdict> {
  const { entry, run } = config
  const protection = protectedWorktreeReason(config)
  if (protection) {
    return { entry, keep: protection }
  }
  const retainedVerdict = await inspectConfiguredRetainedFiles(config)
  if (retainedVerdict) {
    return retainedVerdict
  }
  const statusVerdict = await inspectStatusAndHead(config)
  if (statusVerdict) {
    return statusVerdict
  }
  if (!config.discardReviewed) {
    const ancestry = await inspectAncestor(config, entry.head!)
    if (ancestry !== 'landed') {
      return {
        entry,
        keep: ancestry === 'unlanded' ? 'unmerged' : 'unverified',
      }
    }
  }
  if (!(await hasWorktreeAge(config))) {
    return { entry, keep: 'too-fresh' }
  }
  const keep = config.inspectSafety
    ? await config.inspect({
        candidatePath: entry.path,
        deadline: config.deadline,
        now: Date.now(),
        pendingUntrackedPaths: config.retainedProof?.paths
          .filter(snapshot => snapshot.present)
          .map(snapshot => snapshot.path),
        allowReviewedDiscard: config.discardReviewed === true,
        retainedPaths: config.retainedPaths,
        allowUnclassifiedIgnoredContent: config.discardReviewed === true,
        run,
      })
    : undefined
  return { entry, keep }
}

async function inspectConfiguredRetainedFiles(
  config: WorktreeInspection,
): Promise<WorktreeVerdict | undefined> {
  const { entry } = config
  if (!config.reconcileRetainedPaths?.length) {
    return undefined
  }
  const retained = await inspectRetainedFiles({
    candidatePath: entry.path,
    deadline: config.deadline,
    expectedHead: entry.head,
    paths: config.reconcileRetainedPaths,
    repoRoot: config.repoRoot,
    retainedRef: config.targetRef,
    run: config.run,
  })
  if (!retained.proof) {
    config.retainedReason = retained.reason
    return { entry, keep: 'unverified' }
  }
  config.retainedProof = retained.proof
  return undefined
}

async function inspectStatusAndHead(
  config: WorktreeInspection,
): Promise<WorktreeVerdict | undefined> {
  const { entry, run } = config
  const status = await run(
    ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
    entry.path,
  )
  if (status.code !== 0) {
    return { entry, keep: 'unverified' }
  }
  if (status.stdout && !config.retainedProof && !config.discardReviewed) {
    return { entry, keep: 'dirty' }
  }
  if (!retainedStatusMatches(config, status)) {
    return { entry, keep: 'unverified' }
  }
  const head = await run(['rev-parse', '--verify', 'HEAD'], entry.path)
  if (head.code !== 0 || !entry.head || head.stdout.trim() !== entry.head) {
    return { entry, keep: 'unverified' }
  }
  return undefined
}
