import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { existsSync } from 'node:fs'

import { getEnvValue } from '../../../../../../../.vowen/scripts/paths/runtime.mts'
import { getDefaultLogger } from '../../_shared/scripts/runtime.mts'
import { spawn } from '../../../../../../../.vowen/scripts/process/child-process.mts'

// 1 path, 1 reference: the roster + its reader live in one shared owner.
import { readRoster } from '../../_shared/scripts/vowen-roster.mts'
import { probeMembership } from '../../../../../../../.vowen/scripts/member/vowen-membership.mts'
import { isMainModule } from '../../../../../../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../../../../../../.vowen/scripts/process/main/run.mts'
import { sweepWorktrees } from '../../../../../../../.vowen/scripts/worktree-sweep.mts'
import { resolveLocalTargetRef } from '../../../../../../../.vowen/scripts/worktree/target.mts'
import type { ScriptMeta } from '../../../../../../../.vowen/scripts/process/main/run.mts'
import type { WorktreeVerdict } from '../../../../../../../.vowen/scripts/worktree-sweep.mts'

const logger = getDefaultLogger()

const PROJECTS = getEnvValue('PROJECTS') || path.join(os.homedir(), 'projects')

export { readRoster }

export type WorktreeDecision =
  | 'keep-primary'
  | 'keep-dirty'
  | 'keep-probe-failed'
  | 'keep-unlanded'
  | 'remove'

export interface WorktreeEntry {
  path: string
  branch: string
  decision: WorktreeDecision
  reason: string
}

function sweepEntry(verdict: WorktreeVerdict): WorktreeEntry {
  const { entry, keep } = verdict
  const decision =
    keep === undefined
      ? 'remove'
      : keep === 'primary'
        ? 'keep-primary'
        : keep === 'dirty'
          ? 'keep-dirty'
          : 'keep-unlanded'
  return {
    branch: entry.branch ?? '(detached)',
    decision,
    path: entry.path,
    reason: keep ?? 'contained in the landing target',
  }
}

export async function git(cwd: string, args: string[]): Promise<string> {
  const result = await spawn('git', args, { cwd, stdioString: true }).catch(
    (e: unknown) =>
      e as { stdout?: string | undefined; stderr?: string | undefined },
  )
  return String(result?.stdout ?? '').trim()
}

export async function gitOk(cwd: string, args: string[]): Promise<boolean> {
  return await spawn('git', args, { cwd, stdioString: true }).then(
    () => true,
    () => false,
  )
}

export async function resolveBase(
  repoDir: string,
  targetRef?: string | undefined,
): Promise<string> {
  const target = await resolveLocalTargetRef(repoDir, targetRef)
  if (!target) {
    throw new Error(
      'Worktree audit target is unresolved. Where: local branch. Saw no existing target; wanted a local branch. Supply --target <local-branch>.',
    )
  }
  return target.branch
}

// Cap for the per-commit landed check: a lineage longer than this (e.g.
// a pre-squash worktree carrying the old history) is kept unchecked —
// the sweep stays fast and the failure mode is conservative.
export const MAX_LANDED_CHECK_COMMITS = 200

export interface CommitClassification {
  readonly sha: string
  readonly subject: string
  readonly verdict: 'landed' | 'unlanded' | 'conflict' | 'unreviewable'
}

/**
 * Classify each commit the branch carries beyond the base, proven per
 * commit without touching any working tree: `git merge-tree --write-tree
 * --merge-base=<sha>^ <local-target-sha> <sha>` three-way-merges the commit's
 * own delta onto the base in-memory.
 *
 * - Landed — clean merge whose result tree IS the base tree: the base already
 *   contains the content, a squash-merge, an auto-land, a rebase landed it.
 * - Unlanded — clean merge with a DIFFERING tree: real content the base lacks.
 * - Conflict — the delta needs review against the current target.
 * - Unreviewable — no parent to delta against (an orphan/squash root), an
 *   over-cap lineage tail, or an old git without `--merge-base` (< 2.40).
 *
 * Only local target ancestry excludes source commits from the report.
 */
export async function classifyCommits(
  repoDir: string,
  wtPath: string,
  base: string,
): Promise<CommitClassification[]> {
  const target = await resolveLocalTargetRef(repoDir, base)
  if (!target) {
    throw new Error(
      'Worktree audit target is unresolved. Where: selected local branch. Saw no commit; wanted an existing local branch. Supply --target <local-branch>.',
    )
  }
  const resolved = await spawn('git', ['rev-parse', '--verify', 'HEAD'], {
    cwd: wtPath,
    stdioString: true,
  })
  const source = String(resolved.stdout ?? '').trim()
  if (resolved.code !== 0 || !source) {
    throw new Error(
      'Worktree audit failed. Where: source HEAD. Saw no verified commit; wanted a readable source revision. Repair the checkout and retry.',
    )
  }
  const listed = await spawn(
    'git',
    ['rev-list', '--reverse', source, '--not', target.sha],
    { cwd: wtPath, stdioString: true },
  )
  if (listed.code !== 0) {
    throw new Error(
      'Worktree audit failed. Where: source commit list. Saw a failed Git read; wanted source commits beyond the local target. Repair the Git operation and retry.',
    )
  }
  const list = String(listed.stdout ?? '').trim()
  const shas = list ? list.split(/\r?\n/).filter(Boolean) : []
  const out: CommitClassification[] = []
  if (shas.length === 0) {
    return out
  }
  const baseTree = await git(repoDir, ['rev-parse', `${target.sha}^{tree}`])
  const subjectOf = async (sha: string): Promise<string> =>
    await git(repoDir, ['log', '-1', '--format=%s', sha])
  for (let i = 0, { length } = shas; i < length; i += 1) {
    out.push(
      await classifyCommit(
        repoDir,
        target.sha,
        baseTree,
        shas[i]!,
        i,
        subjectOf,
      ),
    )
  }
  return out
}

async function classifyCommit(
  repoDir: string,
  targetSha: string,
  baseTree: string,
  sha: string,
  index: number,
  subjectOf: (sha: string) => Promise<string>,
): Promise<CommitClassification> {
  if (!baseTree || index >= MAX_LANDED_CHECK_COMMITS) {
    return unreviewableCommit(sha, subjectOf)
  }
  const ancestry = await git(repoDir, ['rev-list', '--parents', '-n', '1', sha])
  const parents = ancestry.split(/\s+/u).slice(1)
  if (parents.length !== 1) {
    return unreviewableCommit(sha, subjectOf)
  }
  const merged = await spawn(
    'git',
    [
      'merge-tree',
      '--write-tree',
      `--merge-base=${parents[0]}`,
      targetSha,
      sha,
    ],
    { cwd: repoDir, stdioString: true, throws: false },
  ).catch(() => undefined)
  const resultTree = String(merged?.stdout ?? '')
    .trim()
    .split(/\r?\n/)[0]
  return {
    sha,
    subject: await subjectOf(sha),
    verdict: classifyMergeResult(merged?.code, resultTree, baseTree),
  }
}

async function unreviewableCommit(
  sha: string,
  subjectOf: (sha: string) => Promise<string>,
): Promise<CommitClassification> {
  return { sha, subject: await subjectOf(sha), verdict: 'unreviewable' }
}

function classifyMergeResult(
  code: number | null | undefined,
  resultTree: string | undefined,
  baseTree: string,
): CommitClassification['verdict'] {
  if (code === 1) {
    return 'conflict'
  }
  if (code !== 0 || !resultTree) {
    return 'unreviewable'
  }
  return resultTree === baseTree ? 'landed' : 'unlanded'
}

/**
 * True when the base already contains the content of EVERY commit the
 * branch carries — every classifyCommits verdict is 'landed'. An empty
 * classification, no commits beyond the selected local target,
 * any unlanded/conflicting content, or anything unreviewable answers
 * false — the check only ever errs toward keeping.
 */
export async function isFullyLanded(
  repoDir: string,
  wtPath: string,
  base: string,
): Promise<boolean> {
  const classified = await classifyCommits(repoDir, wtPath, base)
  return classified.length > 0 && classified.every(c => c.verdict === 'landed')
}

export interface ParsedWorktree {
  path: string
  branch: string
}

export function parseWorktreePorcelain(porcelain: string): ParsedWorktree[] {
  const out: ParsedWorktree[] = []
  let current: { path?: string | undefined; branch?: string | undefined } = {}
  const lines = porcelain.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (line.startsWith('worktree ')) {
      if (current.path) {
        out.push({
          path: current.path,
          branch: current.branch ?? '(detached)',
        })
      }
      current = { path: line.slice('worktree '.length) }
    } else if (line.startsWith('branch ')) {
      current.branch = line
        .slice('branch '.length)
        .replace(/^refs\/heads\//, '')
    }
  }
  if (current.path) {
    out.push({ path: current.path, branch: current.branch ?? '(detached)' })
  }
  return out
}

export async function inspectRepo(repoDir: string): Promise<WorktreeEntry[]> {
  const result = await sweepWorktrees({ repoRoot: repoDir })
  if (result.errors.length) {
    throw new Error(result.errors.join('\n'))
  }
  return result.verdicts.map(sweepEntry)
}

export async function removeWorktree(
  repoDir: string,
  entry: WorktreeEntry,
): Promise<boolean> {
  const result = await sweepWorktrees({
    candidatePath: entry.path,
    fix: true,
    repoRoot: repoDir,
  })
  if (result.errors.length) {
    throw new Error(result.errors.join('\n'))
  }
  return result.removed.length > 0
}

export interface RepoResult {
  repo: string
  removed: string[]
  kept: WorktreeEntry[]
  missing: boolean
}

export async function tidyRepo(
  repo: string,
  config: {
    fix: boolean
    repoDir?: string | undefined
    targetRef?: string | undefined
  },
): Promise<RepoResult> {
  const repoDir = config.repoDir ?? path.join(PROJECTS, repo)
  if (!existsSync(path.join(repoDir, '.git'))) {
    return { repo, removed: [], kept: [], missing: true }
  }
  const result = await sweepWorktrees({
    fix: config.fix,
    repoRoot: repoDir,
    targetRef: config.targetRef,
  })
  if (result.errors.length) {
    throw new Error(result.errors.join('\n'))
  }
  const removed = config.fix
    ? result.removed
    : result.verdicts
        .filter(verdict => verdict.keep === undefined)
        .map(verdict => verdict.entry.path)
  const kept = result.verdicts
    .filter(verdict => verdict.keep !== undefined && verdict.keep !== 'primary')
    .map(sweepEntry)
  return { repo, removed, kept, missing: false }
}

/**
 * Print the per-commit landed/unlanded/superseded classification for every
 * non-primary worktree of a repo, so the audit takes no hand-rolled
 * cherry-pick loop. Read-only.
 */
export async function auditRepo(
  repoDir: string,
  targetRef?: string | undefined,
): Promise<void> {
  const result = await sweepWorktrees({ repoRoot: repoDir, targetRef })
  const entries = result.verdicts.map(sweepEntry)
  for (const error of result.errors) {
    logger.warn(error)
  }
  const base = await resolveBase(repoDir, targetRef)
  const porcelain = await git(repoDir, ['worktree', 'list', '--porcelain'])
  const worktrees = parseWorktreePorcelain(porcelain)
  const primary = await git(repoDir, ['rev-parse', '--show-toplevel'])
  for (let i = 0, { length } = worktrees; i < length; i += 1) {
    const wt = worktrees[i]!
    if (wt.path === primary) {
      continue
    }
    const classified = await classifyCommits(repoDir, wt.path, base)
    const decision = entries.find(e => e.path === wt.path)
    logger.info(`── ${wt.path} [${wt.branch}] — ${decision?.reason ?? ''}`)
    if (classified.length === 0) {
      logger.substep('no commits beyond the selected local branch')
      continue
    }
    for (let j = 0, { length: n } = classified; j < n; j += 1) {
      const c = classified[j]!
      logger.substep(
        `${c.verdict.padEnd(12)} ${c.sha.slice(0, 9)} ${c.subject}`,
      )
    }
  }
}

/**
 * Whether the sweep ACTS or only reports. Named rather than passed as a bare
 * flag so every message and every `tidyRepo` call reads the same intent.
 */
export type TidyMode = 'fix' | 'dry-run'

/**
 * The per-worktree removal lines for one repo, under its own header.
 */
export function reportRepoRemovals(
  repo: string,
  removed: readonly string[],
  mode: TidyMode,
): void {
  const verb = mode === 'fix' ? 'removed' : 'would remove'
  logger.info(`── ${repo} ──`)
  for (let i = 0, { length } = removed; i < length; i += 1) {
    logger.info(`  - ${verb} ${removed[i]}`)
  }
}

/**
 * Tidy ONLY the current checkout (the single-repo managing-worktrees Mode 3
 * path), resolving its git toplevel rather than a $PROJECTS sibling. The shared
 * sweep engine verifies each removal.
 */
export async function tidyCurrentCheckout(
  mode: TidyMode,
  targetRef?: string | undefined,
): Promise<void> {
  const toplevel = (
    await git(process.cwd(), ['rev-parse', '--show-toplevel'])
  ).trim()
  const repo = path.basename(toplevel)
  logger.info(
    `tidy-worktrees (${mode === 'fix' ? 'FIX' : 'DRY-RUN'}) — current checkout ${repo}`,
  )
  const result = await tidyRepo(repo, {
    fix: mode === 'fix',
    repoDir: toplevel,
    targetRef,
  })
  if (!result.removed.length) {
    logger.success(
      'tidy-worktrees: nothing to tidy — every worktree is live or primary.',
    )
    return
  }
  reportRepoRemovals(repo, result.removed, mode)
  if (mode === 'fix') {
    logger.success(
      `tidy-worktrees: removed ${result.removed.length} spent worktree(s). `,
    )
    return
  }
  logger.info(
    `tidy-worktrees: ${result.removed.length} spent worktree(s) would be removed. Re-run with --fix to act.`,
  )
}

/**
 * Sweep every repo on the roster, or the single `onlyRepo` when --repo names
 * one. A repo missing from $PROJECTS is skipped in silence.
 */
export async function tidyVowenRoster(
  mode: TidyMode,
  onlyRepo: string | undefined,
  targetRef?: string | undefined,
): Promise<void> {
  const roster = onlyRepo ? [onlyRepo] : readRoster()
  logger.info(
    `tidy-worktrees (${mode === 'fix' ? 'FIX' : 'DRY-RUN'}) — ${roster.length} repo(s)`,
  )
  let totalRemoved = 0
  const reposWithRemovals: string[] = []
  for (let i = 0, { length } = roster; i < length; i += 1) {
    const repo = roster[i]!
    const repoDir = path.join(PROJECTS, repo)
    if (!probeMembership(repoDir).member) {
      continue
    }
    const result = await tidyRepo(repo, {
      fix: mode === 'fix',
      repoDir,
      targetRef,
    })
    if (!result.missing && result.removed.length) {
      totalRemoved += result.removed.length
      reposWithRemovals.push(repo)
      reportRepoRemovals(repo, result.removed, mode)
    }
  }
  if (totalRemoved === 0) {
    logger.success(
      'tidy-worktrees: nothing to tidy — every worktree is live or primary.',
    )
    return
  }
  if (mode === 'fix') {
    logger.success(
      `tidy-worktrees: removed ${totalRemoved} spent worktree(s) across ${reposWithRemovals.length} repo(s).`,
    )
    return
  }
  logger.info(
    `tidy-worktrees: ${totalRemoved} spent worktree(s) across ${reposWithRemovals.length} repo(s) would be removed. Re-run with --fix to act.`,
  )
}

export async function main(): Promise<void> {
  const mode: TidyMode = process.argv.includes('--fix') ? 'fix' : 'dry-run'
  const targetIndex = process.argv.indexOf('--target')
  const targetRef =
    targetIndex === -1 ? undefined : process.argv[targetIndex + 1]
  if (targetIndex !== -1 && (!targetRef || targetRef.startsWith('--'))) {
    throw new Error(
      'Worktree sweep target is missing. Where: --target. Saw no ref; expected a local ref. Supply --target <ref>.',
    )
  }
  if (process.argv.includes('--force')) {
    throw new Error(
      'Worktree sweep option is invalid. Where: --force. Expected --fix. Use --fix to preserve protected worktrees.',
    )
  }
  if (process.argv.includes('--audit')) {
    const toplevel = (
      await git(process.cwd(), ['rev-parse', '--show-toplevel'])
    ).trim()
    logger.info(`tidy-worktrees (AUDIT) — ${path.basename(toplevel)}`)
    await auditRepo(toplevel, targetRef)
    return
  }
  if (process.argv.includes('--here') || process.argv.includes('--cwd')) {
    await tidyCurrentCheckout(mode, targetRef)
    return
  }
  const repoIdx = process.argv.indexOf('--repo')
  await tidyVowenRoster(
    mode,
    repoIdx !== -1 ? process.argv[repoIdx + 1] : undefined,
    targetRef,
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Sweeps inactive worktrees whose commits are contained in the landing target.',
  help: 'Usage: tidy-worktrees.mts [--fix] [--here | --repo <member>] [--audit] [--target <local-branch>]. Use pnpm run worktree:land to preview pending local landings.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
