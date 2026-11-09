import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import { normalizePath } from '../../paths/normalize.mts'

import { fastForwardPreservingEdits } from '../../git/fast-forward.mts'
import {
  executeLand,
  LandConflictError,
  planLand,
} from '../../../../.claude/skills/vowen/managing-worktrees/lib/land.mts'
import {
  parseWorktreePorcelain,
  WORKTREE_LIST_ARGS,
} from '../../git/worktree.mts'
import { isGitObjectId } from '../../git/object-id.mts'
import type { WorktreeEntry } from '../policy.mts'
import type { WorktreeCommand } from '../safety.mts'
import {
  containsWorktreePath,
  inspectWorktreeLandingSafety,
} from '../safety.mts'
import type { LocalWorktreeTarget } from '../target.mts'

const MAX_LANDING_COMMITS = 200

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

class WorktreeLandingConflict extends Error {}

class WorktreeLandingInvariantError extends Error {}

export interface WorktreeLandingPlan {
  readonly candidatePath: string
  readonly commits: readonly string[]
  readonly status: 'already-contained' | 'held' | 'planned' | 'landed'
  readonly reason?: string | undefined
  readonly tip?: string | undefined
}

export interface WorktreeLandingResult {
  readonly cleanupAllowed: boolean
  readonly cleanupPaths: string[]
  readonly errors: string[]
  readonly plans: WorktreeLandingPlan[]
  readonly target: LocalWorktreeTarget
  readonly warnings: string[]
}

interface TargetHolderInspection {
  readonly problem?: string | undefined
  readonly dirty?: boolean | undefined
}

interface LandingConfig {
  readonly candidatePath?: string | undefined
  readonly deadline: number
  readonly entries: readonly WorktreeEntry[]
  readonly fix: boolean
  readonly primaryPath: string
  readonly repoRoot: string
  readonly run: WorktreeCommand
  readonly target: LocalWorktreeTarget
}

async function readTargetSha(
  config: LandingConfig,
): Promise<string | undefined> {
  const result = await config.run(
    ['rev-parse', '--verify', `${config.target.ref}^{commit}`],
    config.repoRoot,
  )
  const sha = result.stdout.trim()
  return result.code === 0 && isGitObjectId(sha) ? sha : undefined
}

async function hasGitOperation(
  candidatePath: string,
  run: WorktreeCommand,
): Promise<boolean | undefined> {
  const directory = await run(
    ['rev-parse', '--absolute-git-dir'],
    candidatePath,
  )
  if (directory.code !== 0 || !directory.stdout.trim()) {
    return undefined
  }
  for (const marker of [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply',
    'index.lock',
  ]) {
    try {
      await fs.lstat(path.join(directory.stdout.trim(), marker))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        return undefined
      }
    }
  }
  return false
}

async function inspectTargetHolder(
  config: LandingConfig,
): Promise<TargetHolderInspection> {
  const listed = await config.run(WORKTREE_LIST_ARGS, config.repoRoot)
  if (listed.code !== 0) {
    return { problem: 'target checkout list could not be verified' }
  }
  const holder = [...parseWorktreePorcelain(listed.stdout)].find(
    entry => entry.branch === config.target.branch,
  )
  if (!holder) {
    return {}
  }
  const status = await config.run(
    ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
    holder.path,
  )
  const head = await config.run(['rev-parse', '--verify', 'HEAD'], holder.path)
  const operation = await hasGitOperation(holder.path, config.run)
  if (status.code !== 0) {
    return {
      problem: `target checkout status could not be verified: ${holder.path}`,
    }
  }
  if (head.code !== 0 || head.stdout.trim() !== config.target.sha) {
    return { problem: `target checkout moved during landing: ${holder.path}` }
  }
  if (operation === undefined) {
    return {
      problem: `target Git operation state could not be verified: ${holder.path}`,
    }
  }
  if (operation) {
    return {
      problem: `target checkout has an active Git operation: ${holder.path}`,
    }
  }
  return { dirty: status.stdout.length > 0 }
}

async function sourceCommits(
  config: LandingConfig,
  entry: WorktreeEntry,
): Promise<string[] | undefined> {
  if (!entry.head || Date.now() >= config.deadline) {
    return undefined
  }
  const history = await config.run(
    [
      'rev-list',
      `--max-count=${MAX_LANDING_COMMITS + 1}`,
      '--reverse',
      '--parents',
      `${config.target.sha}..${entry.head}`,
    ],
    config.repoRoot,
  )
  if (history.code !== 0) {
    return undefined
  }
  const rows = history.stdout.split(/\r?\n/u).filter(Boolean)
  if (!rows.length) {
    const contained = await config.run(
      ['merge-base', '--is-ancestor', entry.head, config.target.sha],
      config.repoRoot,
    )
    return contained.code === 0 ? [] : undefined
  }
  if (rows.length > MAX_LANDING_COMMITS) {
    return undefined
  }
  let parent: string | undefined
  const commits: string[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const fields = rows[index]!.split(' ')
    if (
      fields.length !== 2 ||
      !isGitObjectId(fields[0]) ||
      !isGitObjectId(fields[1]) ||
      (parent !== undefined && fields[1] !== parent)
    ) {
      return undefined
    }
    if (parent === undefined) {
      const basedOnTarget = await config.run(
        ['merge-base', '--is-ancestor', fields[1]!, config.target.sha],
        config.repoRoot,
      )
      if (basedOnTarget.code !== 0) {
        return undefined
      }
    }
    parent = fields[0]!
    commits.push(parent)
  }
  return parent === entry.head ? commits : undefined
}

async function hasAlreadyAppliedKeelRenames(
  config: LandingConfig,
  commits: readonly string[],
): Promise<boolean> {
  if (commits.length !== 1 || Date.now() >= config.deadline) {
    return false
  }
  const { 0: commit } = commits
  const parent = await config.run(
    ['rev-parse', '--verify', `${commit}^`],
    config.repoRoot,
  )
  if (parent.code !== 0 || !isGitObjectId(parent.stdout.trim())) {
    return false
  }
  const changes = await config.run(
    [
      '-c',
      'core.quotePath=false',
      'diff-tree',
      '--no-commit-id',
      '--name-status',
      '-r',
      '-M',
      parent.stdout.trim(),
      commit!,
    ],
    config.repoRoot,
  )
  if (changes.code !== 0 || Date.now() >= config.deadline) {
    return false
  }
  const lines = changes.stdout.trim().split(/\r?\n/u).filter(Boolean)
  const renames = lines
    .map(line => line.split('\t'))
    .filter(fields => fields[0] === 'R100' && fields.length === 3)
  if (
    renames.length === 0 ||
    lines.length !== renames.length + 1 ||
    !lines.some(line => line === 'M\tpnpm-lock.yaml')
  ) {
    return false
  }
  const lock = await config.run(
    ['show', `${config.target.sha}:pnpm-lock.yaml`],
    config.repoRoot,
  )
  if (lock.code !== 0 || Date.now() >= config.deadline) {
    return false
  }
  for (let i = 0, { length } = renames; i < length; i += 1) {
    const fields = renames[i]!
    const [, previous, next] = fields
    if (!previous || !next) {
      return false
    }
    const oldExists = await config.run(
      ['cat-file', '-e', `${config.target.sha}:${previous}`],
      config.repoRoot,
    )
    const newExists = await config.run(
      ['cat-file', '-e', `${config.target.sha}:${next}`],
      config.repoRoot,
    )
    const previousImporter = previous
      .replace(/^template\/base\/universal\//u, '')
      .match(/^\.claude\/hooks\/vowen\/[^/]+/u)?.[0]
    const nextImporter = next
      .replace(/^template\/base\/universal\//u, '')
      .match(/^\.claude\/hooks\/vowen\/[^/]+/u)?.[0]
    const isHookPath = nextImporter !== undefined
    if (isHookPath && !previousImporter) {
      return false
    }
    const lockHasNew = !isHookPath || lock.stdout.includes(`  ${nextImporter}:`)
    const lockHasOld =
      isHookPath && lock.stdout.includes(`  ${previousImporter}:`)
    if (
      oldExists.code === 0 ||
      newExists.code !== 0 ||
      !lockHasNew ||
      lockHasOld
    ) {
      return false
    }
  }
  return true
}

async function expectedTree(
  config: LandingConfig,
  commits: readonly string[],
): Promise<
  | { status: 'conflict' }
  | { status: 'ready'; tree: string }
  | { status: 'unverified' }
> {
  const firstParent = await config.run(
    ['rev-parse', '--verify', `${commits[0]}^`],
    config.repoRoot,
  )
  if (firstParent.code !== 0 || !isGitObjectId(firstParent.stdout.trim())) {
    return { status: 'unverified' }
  }
  if (Date.now() >= config.deadline) {
    return { status: 'unverified' }
  }
  const merged = await config.run(
    [
      'merge-tree',
      '--write-tree',
      `--merge-base=${firstParent.stdout.trim()}`,
      config.target.sha,
      commits.at(-1)!,
    ],
    config.repoRoot,
  )
  const tree = merged.stdout.trim().split(/\r?\n/u)[0]
  if (merged.code === 1) {
    return { status: 'conflict' }
  }
  return merged.code === 0 && isGitObjectId(tree)
    ? { status: 'ready', tree }
    : { status: 'unverified' }
}

async function inspectSource(
  config: LandingConfig,
  entry: WorktreeEntry,
): Promise<
  | { commits: string[]; entry: WorktreeEntry; reason?: undefined }
  | { commits: []; reason: string }
> {
  if (entry.locked || entry.prunable || !entry.head) {
    return { commits: [], reason: 'worktree is locked, missing, or unverified' }
  }
  const status = await config.run(
    ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
    entry.path,
  )
  const head = await config.run(['rev-parse', '--verify', 'HEAD'], entry.path)
  const operation = await hasGitOperation(entry.path, config.run)
  if (
    status.code !== 0 ||
    head.code !== 0 ||
    head.stdout.trim() !== entry.head ||
    operation !== false
  ) {
    return {
      commits: [],
      reason: 'worktree is dirty, in an operation, or moved',
    }
  }
  const inspectSafety = () =>
    inspectWorktreeLandingSafety({
      candidatePath: entry.path,
      deadline: config.deadline,
      now: Date.now(),
      retainedPaths: config.entries
        .filter(other => other.path !== entry.path && !other.prunable)
        .map(other => other.path),
      run: config.run,
    })
  let source = entry
  let keep = await inspectSafety()
  if (keep) {
    return { commits: [], reason: `worktree safety reports ${keep}` }
  }
  if (status.stdout) {
    if (!config.fix) {
      return { commits: [], reason: 'worktree has uncommitted changes' }
    }
    let checkpointSource = entry
    if (entry.head !== config.target.sha) {
      const sourceBehindTarget = await config.run(
        ['merge-base', '--is-ancestor', entry.head, config.target.sha],
        config.repoRoot,
      )
      if (sourceBehindTarget.code === 0) {
        try {
          await fastForwardPreservingEdits(entry.path, config.target.sha, {
            expectedBranch: entry.branch,
            expectedHead: entry.head,
          })
        } catch (error) {
          return {
            commits: [],
            reason: `could not update source worktree to target: ${errorMessage(error)}`,
          }
        }
        const updatedHead = await config.run(
          ['rev-parse', '--verify', 'HEAD'],
          entry.path,
        )
        if (
          updatedHead.code !== 0 ||
          updatedHead.stdout.trim() !== config.target.sha
        ) {
          return {
            commits: [],
            reason: 'source worktree did not reach the verified target',
          }
        }
        checkpointSource = { ...entry, head: config.target.sha }
        keep = await inspectSafety()
        if (keep) {
          return { commits: [], reason: `worktree safety reports ${keep}` }
        }
      } else if (sourceBehindTarget.code !== 1) {
        return {
          commits: [],
          reason: 'source ancestry against the target could not be verified',
        }
      }
    }
    const priorCommits = await sourceCommits(config, checkpointSource)
    if (!priorCommits) {
      return {
        commits: [],
        reason: 'source is not a bounded linear series from the target',
      }
    }
    const added = await config.run(['add', '--all'], entry.path)
    if (added.code !== 0) {
      return { commits: [], reason: 'could not stage source changes' }
    }
    const committed = await config.run(
      [
        'commit',
        '-S',
        '-m',
        'chore(worktree): checkpoint changes for local landing',
      ],
      checkpointSource.path,
    )
    if (committed.code !== 0) {
      return {
        commits: [],
        reason: commitFailureReason(committed),
      }
    }
    const {
      0: sourceHead,
      1: sourceStatus,
      2: sourceOperation,
    } = await Promise.all([
      config.run(['rev-parse', '--verify', 'HEAD'], checkpointSource.path),
      config.run(
        ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
        checkpointSource.path,
      ),
      hasGitOperation(checkpointSource.path, config.run),
    ])
    if (
      sourceHead.code !== 0 ||
      !isGitObjectId(sourceHead.stdout.trim()) ||
      sourceStatus.code !== 0 ||
      sourceStatus.stdout ||
      sourceOperation !== false
    ) {
      return {
        commits: [],
        reason: 'source changed or remained dirty after checkpoint commit',
      }
    }
    source = { ...checkpointSource, head: sourceHead.stdout.trim() }
    keep = await inspectSafety()
    if (keep) {
      return { commits: [], reason: `worktree safety reports ${keep}` }
    }
  } else {
    keep = await inspectSafety()
    if (keep) {
      return { commits: [], reason: `worktree safety reports ${keep}` }
    }
  }
  const commits = await sourceCommits(config, source)
  if (
    commits?.length &&
    (await hasAlreadyAppliedKeelRenames(config, commits))
  ) {
    return { commits: [], entry: source }
  }
  return commits
    ? { commits, entry: source }
    : {
        commits: [],
        reason: 'source is not a bounded linear series from the target',
      }
}

function commitFailureReason(result: { code: number; stderr: string }): string {
  const lines = result.stderr
    .trim()
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(Boolean)
  const detail = (
    lines
      .filter(line =>
        /Error|ERR_|Cannot|failed|blocked|denied|not found/iu.test(line),
      )
      .slice(0, 3)
      .join(' | ') ||
    lines[0] ||
    ''
  )
    // Hook diagnostics can echo recognizable tokens, so redact common formats.
    .replace(
      /(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|Bearer\s+\S+)/giu,
      '[redacted]',
    )
    .slice(0, 360)
  return detail
    ? `could not commit source changes (Git exit ${result.code}): ${detail}`
    : `could not commit source changes (Git exit ${result.code})`
}

async function landSource(
  config: LandingConfig,
  entry: WorktreeEntry,
  commits: readonly string[],
): Promise<string> {
  const holderInspection = await inspectTargetHolder(config)
  const targetNow = await readTargetSha(config)
  if (holderInspection.problem) {
    throw new WorktreeLandingInvariantError(holderInspection.problem)
  }
  if (targetNow !== config.target.sha) {
    throw new WorktreeLandingInvariantError('local target moved before landing')
  }
  const preparation = await expectedTree(config, commits)
  if (preparation.status === 'conflict') {
    throw new WorktreeLandingConflict('source changes conflict with the target')
  }
  if (preparation.status !== 'ready') {
    throw new WorktreeLandingInvariantError(
      'landing tree could not be independently prepared',
    )
  }
  const { tree } = preparation
  const targetTree = await config.run(
    ['rev-parse', '--verify', `${config.target.sha}^{tree}`],
    config.repoRoot,
  )
  if (targetTree.code === 0 && targetTree.stdout.trim() === tree) {
    return config.target.sha
  }
  const plan = await planLand(config.repoRoot, [...commits], {
    base: config.target.branch,
  })
  plan.expectedBaseSha = config.target.sha
  const tip = await executeLand(config.repoRoot, plan, {
    local: true,
    onPrepared: async candidate => {
      const {
        0: candidateTree,
        1: sourceHead,
        2: sourceStatus,
        3: latestTarget,
      } = await Promise.all([
        config.run(
          ['rev-parse', '--verify', `${candidate.tip}^{tree}`],
          config.repoRoot,
        ),
        config.run(['rev-parse', '--verify', 'HEAD'], entry.path),
        config.run(
          ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
          entry.path,
        ),
        readTargetSha(config),
      ])
      const latestHolderInspection = await inspectTargetHolder(config)
      const sourceSafety = await inspectWorktreeLandingSafety({
        candidatePath: entry.path,
        deadline: config.deadline,
        now: Date.now(),
        retainedPaths: config.entries
          .filter(other => other.path !== entry.path && !other.prunable)
          .map(other => other.path),
        run: config.run,
      })
      if (
        candidate.baseSha !== config.target.sha ||
        candidateTree.code !== 0 ||
        candidateTree.stdout.trim() !== tree ||
        sourceHead.code !== 0 ||
        sourceHead.stdout.trim() !== entry.head ||
        sourceStatus.code !== 0 ||
        sourceStatus.stdout ||
        sourceSafety ||
        latestTarget !== config.target.sha ||
        latestHolderInspection.problem
      ) {
        throw new WorktreeLandingInvariantError(
          'prepared landing failed its target, tree, or source checks',
        )
      }
    },
    quality: 'deferred',
    queueSweep: false,
    requireCleanTarget: false,
  })
  const after = await readTargetSha(config)
  const actualTree = await config.run(
    ['rev-parse', '--verify', `${config.target.ref}^{tree}`],
    config.repoRoot,
  )
  const sourceHead = await config.run(
    ['rev-parse', '--verify', 'HEAD'],
    entry.path,
  )
  if (
    after !== tip ||
    actualTree.code !== 0 ||
    actualTree.stdout.trim() !== tree ||
    sourceHead.code !== 0 ||
    sourceHead.stdout.trim() !== entry.head
  ) {
    throw new Error('post-landing target, tree, or source verification failed')
  }
  return tip
}

export async function landWorktreeQueue(
  config: LandingConfig,
): Promise<WorktreeLandingResult> {
  const errors: string[] = []
  const plans: WorktreeLandingPlan[] = []
  const cleanupPaths: string[] = []
  const warnings: string[] = []
  const holderInspection = await inspectTargetHolder(config)
  if (holderInspection.problem) {
    return {
      cleanupAllowed: false,
      cleanupPaths: [],
      errors: [holderInspection.problem],
      plans,
      target: config.target,
      warnings,
    }
  }
  if (holderInspection.dirty) {
    warnings.push(
      `target checkout has uncommitted edits; the landing will preserve compatible changes: ${config.primaryPath}`,
    )
  }
  let target = config.target
  let cleanupAllowed = true
  for (const entry of config.entries) {
    if (
      entry.path === config.primaryPath ||
      containsWorktreePath(entry.path, process.cwd()) ||
      entry.branch === target.branch ||
      (config.candidatePath &&
        normalizePath(entry.path) !== normalizePath(config.candidatePath))
    ) {
      continue
    }
    if (Date.now() >= config.deadline) {
      errors.push('worktree landing budget exhausted')
      cleanupAllowed = false
      break
    }
    const inspected = await inspectSource({ ...config, target }, entry)
    if (inspected.reason) {
      plans.push({
        candidatePath: entry.path,
        commits: [],
        reason: inspected.reason,
        status: 'held',
      })
      continue
    }
    if (!inspected.commits.length) {
      if (config.fix) {
        cleanupPaths.push(entry.path)
      }
      plans.push({
        candidatePath: entry.path,
        commits: [],
        status: 'already-contained',
      })
      continue
    }
    if (!config.fix) {
      plans.push({
        candidatePath: entry.path,
        commits: [...inspected.commits],
        status: 'planned',
      })
      continue
    }
    try {
      const landingEntry = 'entry' in inspected ? inspected.entry : entry
      const tip = await landSource(
        { ...config, target },
        landingEntry,
        inspected.commits,
      )
      target = { ...target, sha: tip }
      cleanupPaths.push(entry.path)
      plans.push({
        candidatePath: entry.path,
        commits: [...inspected.commits],
        status: 'landed',
        tip,
      })
    } catch (error) {
      const detail = errorMessage(error)
      errors.push(`${entry.path}: ${detail}`)
      plans.push({
        candidatePath: entry.path,
        commits: [...inspected.commits],
        reason: detail,
        status: 'held',
      })
      const actual = await readTargetSha({ ...config, target })
      if (actual !== target.sha) {
        cleanupAllowed = false
        errors.push(
          'local target changed after an unsuccessful landing; stopping writes',
        )
        break
      }
      if (
        !(error instanceof WorktreeLandingConflict) &&
        !(error instanceof LandConflictError) &&
        !(error instanceof WorktreeLandingInvariantError)
      ) {
        cleanupAllowed = false
        errors.push('landing integrity check failed; stopping writes')
        break
      }
      if (error instanceof WorktreeLandingInvariantError) {
        cleanupAllowed = false
        break
      }
    }
  }
  return { cleanupAllowed, cleanupPaths, errors, plans, target, warnings }
}
