import {
  parseWorktreePorcelain,
  resolveWorktreePath,
  WORKTREE_LIST_ARGS,
} from './git/worktree.mts'
import {
  createWorktreeCommand,
  WORKTREE_REMOVAL_RECOVERY_RESERVE_MS,
} from './worktree/command.mts'
import { removeWorktreeRecoverably } from './worktree/removal.mts'
import {
  DEFAULT_WORKTREE_SWEEP_BUDGET_MS,
  parseWorktreeSweepArgs,
  validateSweepConfig,
} from './worktree/sweep/args.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import { getScriptArgs } from './process/script-output.mts'
import { inspectWorktreeSafety } from './worktree/safety.mts'
import { inspectWorktree } from './worktree/sweep/inspect.mts'
import { landWorktreeQueue } from './worktree/sweep/landing.mts'
import type { WorktreeLandingPlan } from './worktree/sweep/landing.mts'
import { logWorktreeSweepResult } from './worktree/sweep/output.mts'
import { resolveLocalTargetRef } from './worktree/target.mts'
import {
  reconcileRetainedFiles,
  retainedFileProofsMatch,
} from './worktree/retained-files.mts'

export { describeKeep, verdictFor } from './worktree/policy.mts'
export type {
  KeepReason,
  WorktreeEntry,
  WorktreeVerdict,
} from './worktree/policy.mts'
import type { WorktreeEntry, WorktreeVerdict } from './worktree/policy.mts'

import type { ScriptMeta } from './process/main/run.mts'
import type {
  WorktreeCommand,
  WorktreeSafetyConfig,
  WorktreeSafetyReason,
} from './worktree/safety.mts'
import type { WorktreeInspection } from './worktree/sweep/inspect.mts'

export { DEFAULT_WORKTREE_SWEEP_BUDGET_MS } from './worktree/sweep/args.mts'
const WORKTREE_ERROR_DETAIL_LIMIT = 500

export { createWorktreeCommand } from './worktree/command.mts'

export interface WorktreeSweepConfig {
  budgetMs?: number | undefined
  candidatePath?: string | undefined
  discardReviewed?: boolean | undefined
  fix?: boolean | undefined
  land?: boolean | undefined
  reconcileRetainedPaths?: readonly string[] | undefined
  repoRoot: string
  staleDays?: number | undefined
  targetRef?: string | undefined
}

export interface WorktreeSweepResult {
  errors: string[]
  landings?: WorktreeLandingPlan[] | undefined
  targetMissing?: boolean | undefined
  warnings?: string[] | undefined
  retainedFiles?:
    | Array<{
        candidatePath: string
        paths: string[]
        retainedCommit: string
        removedPaths: string[]
      }>
    | undefined
  removed: string[]
  verdicts: WorktreeVerdict[]
}

export interface WorktreeSweepRuntime {
  inspect?:
    | ((
        config: WorktreeSafetyConfig,
      ) => Promise<WorktreeSafetyReason | undefined>)
    | undefined
  run?: WorktreeCommand | undefined
  remove?: typeof removeWorktreeRecoverably | undefined
}

export function parseWorktreeList(stdout: string): WorktreeEntry[] {
  return [...parseWorktreePorcelain(stdout)]
}

export async function resolveDefaultBranch(
  repoRoot: string,
  options?: { run?: WorktreeCommand | undefined } | undefined,
): Promise<string> {
  return (await resolveLocalTargetRef(repoRoot, undefined, options))?.ref ?? ''
}

async function removeSweepCandidate(
  inspection: WorktreeInspection,
  repoRoot: string,
  result: WorktreeSweepResult,
): Promise<WorktreeVerdict> {
  const prepared = await prepareSweepCandidate(inspection, repoRoot, result)
  if (!prepared) {
    return { entry: inspection.entry, keep: 'unverified' }
  }
  const verdict = await reconcileSweepCandidate(inspection, prepared, result)
  return removeVerifiedCandidate(
    inspection,
    prepared.current,
    verdict,
    repoRoot,
    result,
  )
}

interface PreparedSweepCandidate {
  readonly current: WorktreeEntry
  readonly inspection: WorktreeInspection
  readonly verdict: WorktreeVerdict
}

async function prepareSweepCandidate(
  inspection: WorktreeInspection,
  repoRoot: string,
  result: WorktreeSweepResult,
): Promise<PreparedSweepCandidate | undefined> {
  const fresh = await inspection.run(WORKTREE_LIST_ARGS, repoRoot)
  if (fresh.code !== 0) {
    return undefined
  }
  const entries = parseWorktreeList(fresh.stdout)
  const current = entries.find(other => other.path === inspection.entry.path)
  if (!current || current.head !== inspection.entry.head) {
    return undefined
  }
  const verifiedInspection: WorktreeInspection = {
    ...inspection,
    entry: current,
    inspectSafety: true,
    retainedPaths: entries
      .filter(other => other.path !== inspection.entry.path && !other.prunable)
      .map(other => other.path),
    retainedProof: undefined,
    retainedReason: undefined,
  }
  const verdict = await inspectWorktree(verifiedInspection)
  if (verifiedInspection.retainedReason) {
    result.errors.push(verifiedInspection.retainedReason)
  }
  return { current, inspection: verifiedInspection, verdict }
}

async function reconcileSweepCandidate(
  original: WorktreeInspection,
  prepared: PreparedSweepCandidate,
  result: WorktreeSweepResult,
): Promise<WorktreeVerdict> {
  const { current, inspection, verdict } = prepared
  if (
    !verdict.keep &&
    original.retainedProof &&
    (!inspection.retainedProof ||
      !retainedFileProofsMatch(
        original.retainedProof,
        inspection.retainedProof,
      ))
  ) {
    result.errors.push('retained-file proof changed before reconciliation')
    return { entry: current, keep: 'unverified' }
  }
  if (
    !verdict.keep &&
    inspection.retainedProof &&
    original.reconcileRetainedPaths?.length
  ) {
    const reconciled = await reconcileRetainedFiles(
      {
        candidatePath: current.path,
        deadline: original.deadline,
        expectedHead: current.head,
        paths: original.reconcileRetainedPaths,
        repoRoot: original.repoRoot,
        retainedRef: original.targetRef,
        run: original.run,
      },
      inspection.retainedProof,
    )
    const record = result.retainedFiles?.find(
      item => item.candidatePath === current.path,
    )
    if (record) {
      record.removedPaths = [...reconciled.removedPaths]
    }
    if (reconciled.reason) {
      result.errors.push(reconciled.reason)
      return { entry: current, keep: 'unverified' }
    }
    return inspectWorktree({
      ...inspection,
      reconcileRetainedPaths: [],
      retainedProof: undefined,
      retainedReason: undefined,
    })
  }
  return verdict
}

async function removeVerifiedCandidate(
  inspection: WorktreeInspection,
  current: WorktreeEntry,
  verdict: WorktreeVerdict,
  repoRoot: string,
  result: WorktreeSweepResult,
): Promise<WorktreeVerdict> {
  if (verdict.keep) {
    return verdict
  }
  if (Date.now() >= inspection.deadline) {
    result.errors.push('worktree sweep budget exhausted')
    return { entry: inspection.entry, keep: 'unverified' }
  }
  const removed = await inspection.remove({
    deadline: inspection.deadline,
    discardReviewed: inspection.discardReviewed,
    entry: current,
    repoRoot,
    run: inspection.run,
  })
  if (removed.status === 'removed') {
    result.removed.push(inspection.entry.path)
    return verdict
  }
  result.errors.push(
    `${removed.detail.slice(0, WORKTREE_ERROR_DETAIL_LIMIT)}: ${inspection.entry.path}`,
  )
  return { entry: inspection.entry, keep: 'unverified' }
}

async function sweepEntries(
  entries: WorktreeEntry[],
  config: WorktreeSweepConfig,
  shared: Omit<WorktreeInspection, 'entry' | 'inspectSafety' | 'retainedPaths'>,
  result: WorktreeSweepResult,
  allowedPaths?: ReadonlySet<string> | undefined,
): Promise<void> {
  const {
    deadline,
    inspect,
    primaryPath,
    reconcileRetainedPaths,
    repoRoot,
    remove,
    run,
    staleDays,
    targetRef,
  } = shared
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    if (allowedPaths && !allowedPaths.has(entry.path)) {
      continue
    }
    if (config.candidatePath && entry.path !== config.candidatePath) {
      continue
    }
    if (Date.now() >= deadline) {
      result.errors.push('worktree sweep budget exhausted')
      break
    }
    const inspection: WorktreeInspection = {
      deadline,
      discardReviewed: config.discardReviewed === true,
      entry,
      inspect,
      inspectSafety: !config.fix || config.discardReviewed === true,
      primaryPath,
      repoRoot,
      reconcileRetainedPaths,
      remove,
      retainedPaths: entries
        .filter(
          other =>
            other.path !== entry.path &&
            !other.prunable &&
            !result.removed.includes(other.path),
        )
        .map(other => other.path),
      run,
      staleDays,
      targetRef,
    }
    let verdict = await inspectWorktree(inspection)
    if (inspection.retainedReason) {
      result.errors.push(inspection.retainedReason)
    }
    if (inspection.retainedProof) {
      result.retainedFiles?.push({
        candidatePath: entry.path,
        paths: [...inspection.reconcileRetainedPaths!],
        retainedCommit: inspection.retainedProof.retainedCommit,
        removedPaths: [],
      })
    }
    if (!verdict.keep && config.fix) {
      verdict = await removeSweepCandidate(inspection, config.repoRoot, result)
    }
    result.verdicts.push(verdict)
    if (verdict.keep === 'unverified') {
      result.errors.push(`Worktree safety could not be verified: ${entry.path}`)
    }
  }
}

export async function listSweepWorktreePaths(
  repoRoot: string,
): Promise<string[]> {
  const listed = await createWorktreeCommand(Date.now() + 5000)(
    WORKTREE_LIST_ARGS,
    repoRoot,
  )
  if (listed.code !== 0 || !listed.stdout) {
    throw new Error(
      `Worktree listing failed at ${repoRoot}; expected Git records. Retry when Git is available.`,
    )
  }
  return parseWorktreeList(listed.stdout)
    .slice(1)
    .filter(entry => !entry.prunable && !entry.locked)
    .map(entry => entry.path)
}

function resolveSweepCandidate(
  config: WorktreeSweepConfig,
  entries: WorktreeEntry[],
  result: WorktreeSweepResult,
): string | undefined {
  if (!config.candidatePath) {
    return undefined
  }
  const candidatePath = resolveWorktreePath(config.candidatePath)
  if (!entries.some(entry => entry.path === candidatePath)) {
    result.errors.push('candidate is not a registered worktree')
  }
  return candidatePath
}

interface WorktreeSweepContext {
  readonly candidatePath: string | undefined
  readonly deadline: number
  readonly entries: WorktreeEntry[]
  readonly inspect: NonNullable<WorktreeSweepRuntime['inspect']>
  readonly primaryPath: string
  readonly reconcileRetainedPaths: readonly string[] | undefined
  readonly remove: NonNullable<WorktreeSweepRuntime['remove']>
  readonly run: NonNullable<WorktreeSweepRuntime['run']>
  readonly staleDays: number
  readonly targetRef: string
  readonly target: NonNullable<
    Awaited<ReturnType<typeof resolveLocalTargetRef>>
  >
}

async function resolveSweepContext(
  config: WorktreeSweepConfig,
  runtime: WorktreeSweepRuntime,
  result: WorktreeSweepResult,
): Promise<WorktreeSweepContext | undefined> {
  const configError = validateSweepConfig(config)
  if (configError) {
    result.errors.push(configError)
    return undefined
  }
  const deadline =
    Date.now() + (config.budgetMs ?? DEFAULT_WORKTREE_SWEEP_BUDGET_MS)
  const run = runtime.run ?? createWorktreeCommand(deadline)
  const listed = await run(WORKTREE_LIST_ARGS, config.repoRoot)
  if (listed.code !== 0 || !listed.stdout) {
    result.errors.push('worktree listing failed')
    return undefined
  }
  const entries = parseWorktreeList(listed.stdout)
  const candidatePath = resolveSweepCandidate(config, entries, result)
  if (result.errors.length) {
    return undefined
  }
  const primaryPath = entries[0]?.path
  if (!primaryPath) {
    result.errors.push('primary worktree is unavailable')
    return undefined
  }
  const target = await resolveLocalTargetRef(
    config.repoRoot,
    config.targetRef,
    {
      run,
    },
  )
  if (!target) {
    if (config.targetRef) {
      const requested = config.targetRef.startsWith('refs/heads/')
        ? config.targetRef
        : `refs/heads/${config.targetRef}`
      const found = await run(
        ['show-ref', '--verify', '--quiet', requested],
        config.repoRoot,
      )
      result.targetMissing = found.code === 1
    }
    result.errors.push('local target branch is unavailable')
    return undefined
  }
  return {
    candidatePath,
    deadline,
    entries,
    inspect: runtime.inspect ?? inspectWorktreeSafety,
    primaryPath,
    reconcileRetainedPaths: config.reconcileRetainedPaths,
    remove: runtime.remove ?? removeWorktreeRecoverably,
    run,
    staleDays: config.staleDays ?? 0,
    targetRef: target.ref,
    target,
  }
}

export async function sweepWorktrees(
  config: WorktreeSweepConfig,
  runtime: WorktreeSweepRuntime = {},
): Promise<WorktreeSweepResult> {
  const result: WorktreeSweepResult = {
    errors: [],
    removed: [],
    retainedFiles: [],
    verdicts: [],
    warnings: [],
  }
  const context = await resolveSweepContext(config, runtime, result)
  if (!context) {
    return result
  }
  const {
    candidatePath,
    deadline,
    entries,
    inspect,
    primaryPath,
    reconcileRetainedPaths,
    remove,
    run,
    staleDays,
    target,
    targetRef,
  } = context
  if (config.land) {
    const landing = await landWorktreeQueue({
      candidatePath,
      deadline: deadline - WORKTREE_REMOVAL_RECOVERY_RESERVE_MS,
      entries,
      fix: config.fix === true,
      primaryPath,
      repoRoot: config.repoRoot,
      run,
      target,
    })
    result.errors.push(...landing.errors)
    result.warnings ??= []
    result.warnings.push(...landing.warnings)
    result.landings = landing.plans
    if (!config.fix || !landing.cleanupAllowed) {
      return result
    }
    const cleanupPaths = new Set(landing.cleanupPaths)
    await sweepEntries(
      entries,
      { ...config, candidatePath },
      {
        deadline,
        inspect,
        primaryPath,
        reconcileRetainedPaths,
        repoRoot: config.repoRoot,
        remove,
        run,
        staleDays,
        targetRef: landing.target.ref,
      },
      result,
      cleanupPaths,
    )
    return result
  }
  await sweepEntries(
    entries,
    { ...config, candidatePath },
    {
      deadline,
      inspect,
      primaryPath,
      reconcileRetainedPaths,
      repoRoot: config.repoRoot,
      remove,
      run,
      staleDays,
      targetRef,
    },
    result,
  )
  return result
}

export async function main(
  options?:
    | {
        readonly args?: readonly string[] | undefined
        readonly land?: boolean | undefined
      }
    | undefined,
): Promise<number> {
  const opts = { __proto__: null, ...options }
  const args = opts.args ?? getScriptArgs()
  const result = await sweepWorktrees(
    parseWorktreeSweepArgs(args, { land: opts.land }),
  )
  logWorktreeSweepResult(result)
  return result.errors.length ? 1 : 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'preview cleanup of safe worktrees and remove verified sources',
  help: 'Usage: pnpm run sweep:worktrees [--fix] [--candidate path] [--target branch] [--reconcile-retained-file path] [--stale-days N] [--budget-ms N]\nDefault: read-only. For landing, use pnpm run worktree:land. To remove one reviewed candidate with dirty or ignored content or unmerged history, use pnpm run worktree:discard-reviewed <path>.',
  intents: [
    'clean up git worktrees',
    'cleanup worktrees',
    'sweep worktrees',
    'prune stale worktrees',
  ],
  replaces: ['git worktree remove', 'git worktree prune'],
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
