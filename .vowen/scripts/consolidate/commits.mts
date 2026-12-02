/*
 * @file Consolidate a commit range into LOGICAL commits, never one squash.
 *
 *   "Consolidate commits" in vowen vocabulary means regrouping the work since
 *   a base ref into one commit per logical concern (the auto-lander's
 *   grouping: same `groupPaths`/`commitMessage` engine as land.mts),
 *   with a trailing `chore: bump version to X.Y.Z` commit preserved LAST.
 *   It never means squashing to a single commit — that is `squashing-history`.
 *
 *   Flow: verify the worktree is clean (land dirty files first via
 *   `land.mts --commit`) → capture ORIG → peel a bump tip if present →
 *   park ORIG on a canonical backup branch → soft-reset to the base → commit
 *   each logical group by pathspec → cherry-pick the bump back → verify the
 *   final tree object is IDENTICAL to ORIG (hard-restores ORIG and fails loud
 *   on any mismatch). The rewritten branch is never pushed; the final report
 *   says whether a normal push is a fast-forward or a separately authorized
 *   lease force-push is required.
 *
 *   Refuses outright when the range carries a Conventional-Commits breaking
 *   marker — a `!` before the subject's colon, or a `BREAKING CHANGE:` footer.
 *   Grouping is path-based, so folding such a commit destroys the marker that
 *   release tooling reads to compute a major. The refusal names the offending
 *   commits and the `--base` narrowing that leaves them standing. A commit
 *   whose existing message is more specific than the generated one warns.
 *
 *   Base default: the previous `chore: bump version to …` commit below the
 *   current tip (the "previous bump"), else the latest vX.Y.Z tag.
 *
 *   Usage: node .vowen/scripts/consolidate/commits.mts [--repo <path>]
 *     [--base <ref>] [--dry-run]
 */

import { getScriptArgs } from '../process/script-output.mts'
import path from 'node:path'
import process from 'node:process'

import { parseArgs } from 'node:util'
import { getScriptLogger } from '../process/script-output.mts'

// Each step gates the next on exit status.
// oxlint-disable-next-line vowen/prefer-async-spawn -- sequential git plumbing
import { gitSync } from '../git/exec.mts'

import { createPreRewriteBackup } from '../consolidate-commits/backup.mts'
import {
  breakingChangeRefusal,
  findBreakingCommits,
  findLessSpecificRegroups,
  parseRangeCommits,
  RANGE_LOG_FORMAT,
} from '../consolidate-commits/range.mts'
import type { RangeCommit } from '../consolidate-commits/range.mts'
import type { RewritePushDisposition } from '../consolidate-commits/report.mts'
import {
  consolidationSummary,
  rewritePushGuidance,
} from '../consolidate-commits/report.mts'
import {
  parseChangedPathStatuses,
  rewriteRangeIntoLogicalCommits,
} from '../consolidate-commits/rewrite.mts'
import type { CommitGroup } from '../land.mts'
import { groupPaths } from '../land.mts'
import { commitMessage } from '../land-work/message.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { runMain } from '../process/main/run.mts'

const logger = getScriptLogger()

const BUMP_SUBJECT_RE = /^chore: bump version to \d+\.\d+\.\d+/
let gitRoot = REPO_ROOT

export interface GitResult {
  status: number
  stderr: string
  stdout: string
}

function git(args: readonly string[]): GitResult {
  const r = gitSync([...args], {
    cwd: gitRoot,
  })
  return {
    status: r.status ?? 1,
    stderr: String(r.stderr ?? '').trim(),
    stdout: String(r.stdout ?? '').trim(),
  }
}

function gitOrDie(args: readonly string[], what: string): string {
  const r = git(args)
  if (r.status !== 0) {
    logger.fail(`[consolidate-commits] ${what} failed: git ${args.join(' ')}`)
    process.exitCode = 1
    throw new Error(what)
  }
  return r.stdout
}

/**
 * The default base: the newest `chore: bump version to …` commit strictly
 * below `tip`, the previous release bump, else the latest version tag, else
 * undefined (caller must pass --base).
 */
export function defaultBase(tip: string): string | undefined {
  const r = git([
    'log',
    '--format=%H %s',
    '--grep=^chore: bump version to',
    `${tip}~1`,
  ])
  if (r.status === 0 && r.stdout) {
    const first = r.stdout.split(/\r?\n/)[0]
    const sha = first?.split(' ')[0]
    if (sha) {
      return sha
    }
  }
  const tag = git(['describe', '--tags', '--abbrev=0', `${tip}~1`])
  return tag.status === 0 && tag.stdout ? tag.stdout : undefined
}

/**
 * True when `base` and `originRef` have DIVERGED — neither contains the
 * other. A base above origin's tip, unpushed span on the same lineage, and a
 * base below it, normal release anchor, are both legitimate; divergence means
 * the base sits on superseded history and consolidating onto it re-embeds
 * old-lineage commits.
 */
export function isOffLineage(config: {
  baseReachableFromOrigin: boolean
  originReachableFromBase: boolean
}): boolean {
  const cfg = { __proto__: null, ...config }
  return !cfg.baseReachableFromOrigin && !cfg.originReachableFromBase
}

export interface RewritePushLineage {
  originAvailable: boolean
  originIsAncestorOfHead: boolean
}

export type { RewritePushDisposition }

/**
 * Classify the push required after the local history rewrite.
 */
export function classifyRewritePush(
  config: RewritePushLineage,
): RewritePushDisposition {
  const cfg = { __proto__: null, ...config } as RewritePushLineage
  if (!cfg.originAvailable) {
    return 'unknown'
  }
  return cfg.originIsAncestorOfHead ? 'fast-forward' : 'lease-force'
}

/**
 * Every commit in `base..tip`, newest first.
 */
function readRangeCommits(base: string, tip: string): RangeCommit[] {
  const r = git(['log', RANGE_LOG_FORMAT, `${base}..${tip}`])
  return r.status === 0 ? parseRangeCommits(r.stdout) : []
}

function resolveOriginDefaultRef(): string | undefined {
  const sym = git(['symbolic-ref', 'refs/remotes/origin/HEAD'])
  if (sym.status === 0 && sym.stdout) {
    return sym.stdout.replace('refs/remotes/', '')
  }
  for (const name of ['origin/main', 'origin/master']) {
    if (git(['rev-parse', '--verify', name]).status === 0) {
      return name
    }
  }
  return undefined
}

function isAncestor(ancestor: string | undefined, descendant: string): boolean {
  if (!ancestor) {
    return false
  }
  return git(['merge-base', '--is-ancestor', ancestor, descendant]).status === 0
}

/**
 * Resolve the base ref the consolidation rebuilds onto: an explicit `--base`
 * wins, otherwise the previous bump commit or version tag below the tip.
 * Undefined means neither exists and the operator must pass `--base`.
 */
function resolveConsolidationBase(
  rawBase: unknown,
  tip: string,
): string | undefined {
  return typeof rawBase === 'string' && rawBase
    ? gitOrDie(['rev-parse', rawBase], 'resolve --base')
    : defaultBase(tip)
}

/**
 * The refusal message when the base sits on a line of history a force-push
 * already replaced, or undefined when the base is fine.
 *
 * After a force-push rewrite, old anchors (a version tag, an npm gitHead)
 * still point into the REPLACED history. Consolidating onto such a base
 * rebuilds the branch on that dead line, so every replaced commit comes back —
 * including ones the rewrite existed to remove.
 */
function offLineageBaseRefusal(config: {
  allowOffLineage: boolean
  base: string
  originRef: string | undefined
}): string | undefined {
  const { allowOffLineage, base, originRef } = config
  if (!originRef || allowOffLineage) {
    return undefined
  }
  const offLineage = isOffLineage({
    baseReachableFromOrigin: isAncestor(base, originRef),
    originReachableFromBase: isAncestor(originRef, base),
  })
  if (!offLineage) {
    return undefined
  }
  return (
    `[consolidate-commits] the base commit is not part of ${originRef}'s history.\n` +
    `  What:   --base ${base.slice(0, 12)} sits on a line of history a force-push already replaced; consolidating would resurrect replaced commits.\n` +
    `  Fix:    pick the same release point on live history via\n` +
    `            git log ${originRef} --oneline | head -20\n` +
    `          and pass that sha as --base.\n` +
    `  Escape: --allow-off-lineage-base skips this check, only for a deliberately local-only lineage.`
  )
}

/**
 * Print the regroup plan: the advisory warnings for subjects the regroup would
 * make LESS specific, then the source line, then one line per logical commit.
 * A less-specific warning is advisory, never a refusal — a `fix(resolvers): …`
 * subject says more than the `chore(crates): update …` the path grouping puts
 * in its place, so name what is about to be discarded and let the operator
 * judge. Prints only.
 */
function reportConsolidationPlan(config: {
  base: string
  branch: string
  bumpTip: string | undefined
  groups: readonly CommitGroup[]
  originalTip: string
  pathCount: number
  rangeCommits: readonly RangeCommit[]
}): void {
  const {
    base,
    branch,
    bumpTip,
    groups,
    originalTip,
    pathCount,
    rangeCommits,
  } = config
  const generatedSubjects: string[] = []
  for (let i = 0, { length } = groups; i < length; i += 1) {
    generatedSubjects.push(commitMessage(groups[i]!))
  }
  const lessSpecific = findLessSpecificRegroups(rangeCommits, generatedSubjects)
  for (let i = 0, { length } = lessSpecific; i < length; i += 1) {
    const commit = lessSpecific[i]!
    logger.warn(
      `[consolidate-commits] ${commit.sha.slice(0, 12)} "${commit.subject}" is more specific than any generated message — the regroup replaces it.`,
    )
  }
  logger.log(
    `[consolidate-commits] source: local ${branch} tip ${originalTip.slice(0, 12)} is the canonical content; ${base.slice(0, 12)} only sets the new parent lineage.`,
  )
  logger.log(
    `[consolidate-commits] ${pathCount} path(s) since ${base.slice(0, 12)} → ${groups.length} logical commit(s)` +
      `${bumpTip ? ' + the bump kept last' : ''}:`,
  )
  for (let i = 0, { length } = groups; i < length; i += 1) {
    const group = groups[i]!
    logger.log(`  ${commitMessage(group)}  (${group.paths.length} path(s))`)
  }
}

export function main(): void {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      'allow-off-lineage-base': { type: 'boolean' },
      base: { type: 'string' },
      'dry-run': { type: 'boolean' },
      repo: { type: 'string' },
    },
    strict: false,
  })
  const dryRun = !!values['dry-run']
  if (typeof values['repo'] === 'string' && values['repo']) {
    gitRoot = path.resolve(values['repo'])
  }

  const dirty = gitOrDie(['status', '--porcelain'], 'status')
  if (dirty) {
    logger.fail(
      '[consolidate-commits] the worktree is dirty. Land the dirty files ' +
        'first (node .vowen/scripts/land.mts --commit), then re-run.',
    )
    process.exitCode = 1
    return
  }

  const orig = gitOrDie(['rev-parse', 'HEAD'], 'rev-parse HEAD')
  const originalTree = gitOrDie(
    ['rev-parse', `${orig}^{tree}`],
    'resolve original tree',
  )
  const branch = git(['symbolic-ref', '--short', 'HEAD']).stdout || 'HEAD'
  const base = resolveConsolidationBase(values['base'], orig)
  if (!base) {
    logger.fail(
      '[consolidate-commits] no previous bump commit or version tag found ' +
        'below HEAD — pass --base <ref>.',
    )
    process.exitCode = 1
    return
  }

  const originRef = resolveOriginDefaultRef()
  const offLineageRefusal = offLineageBaseRefusal({
    allowOffLineage: !!values['allow-off-lineage-base'],
    base,
    originRef,
  })
  if (offLineageRefusal) {
    logger.fail(offLineageRefusal)
    process.exitCode = 1
    return
  }

  const tipSubject = gitOrDie(['log', '-1', '--format=%s', orig], 'tip subject')
  const bumpTip = BUMP_SUBJECT_RE.test(tipSubject) ? orig : undefined
  const workTip = bumpTip
    ? gitOrDie(['rev-parse', `${orig}~1`], 'work tip')
    : orig

  // Breaking-change guard. The regroup folds commits by PATH and writes a
  // synthesized path-derived message, so a `feat(x)!:` subject and its `!`
  // marker do not survive — the release tooling that reads those markers to
  // compute the next semver then silently downgrades a major. A breaking
  // commit is already its own logical concern, so refuse rather than flatten.
  const rangeCommits = readRangeCommits(base, workTip)
  const breakingRefusal = breakingChangeRefusal({
    base,
    breaking: findBreakingCommits(rangeCommits),
    workTip,
  })
  if (breakingRefusal) {
    logger.fail(breakingRefusal)
    process.exitCode = 1
    return
  }

  // --no-renames keeps every rename as an explicit A+D pair so the staging
  // loop below sees the deletion side.
  const changed = gitOrDie(
    ['diff', '--name-status', '--no-renames', `${base}..${workTip}`],
    'diff --name-status',
  )
  const statusByPath = parseChangedPathStatuses(changed)
  const paths = [...statusByPath.keys()]
  if (!paths.length) {
    logger.log('[consolidate-commits] nothing between base and tip — no-op.')
    return
  }

  const groups = groupPaths(paths)
  const originalCommitCount = Number(
    gitOrDie(['rev-list', '--count', `${base}..${orig}`], 'count commits'),
  )
  reportConsolidationPlan({
    base,
    branch,
    bumpTip,
    groups,
    originalTip: orig,
    pathCount: paths.length,
    rangeCommits,
  })
  if (dryRun) {
    logger.log('[consolidate-commits] dry-run: no history rewritten.')
    return
  }

  // The safety net comes BEFORE the first destructive command. The pre-rewrite
  // tip goes onto a canonical backup branch on origin, so the whole
  // consolidation stays undoable from any clone; a checkout with no origin gets
  // the same branch locally instead. A push that fails means no safety net at
  // all, so it aborts here rather than rewriting unprotected history.
  const backupOutcome = createPreRewriteBackup({ exec: git, tip: orig })
  if (!backupOutcome.ok) {
    logger.fail(backupOutcome.error)
    process.exitCode = 1
    return
  }
  const { backup, warning } = backupOutcome
  if (warning) {
    logger.warn(warning)
  }
  logger.log(
    `[consolidate-commits] backup: ${backup.ref} -> ${orig.slice(0, 12)} (${backup.destination}).`,
  )

  const rewrite = rewriteRangeIntoLogicalCommits({
    base,
    bumpTip,
    exec: git,
    execOrDie: gitOrDie,
    groups,
    messageFor: commitMessage,
    originalTip: orig,
    originalTree,
    statusByPath,
    workTip,
  })
  if (rewrite.kind === 'restored') {
    logger.fail(
      `[consolidate-commits] rewrite failed (${rewrite.error}) — restored ${orig.slice(0, 12)}. History unchanged; ${backup.ref} still holds it.`,
    )
    process.exitCode = 1
    return
  }

  const newTip = gitOrDie(['rev-parse', 'HEAD'], 'resolve consolidated tip')
  logger.success(
    consolidationSummary({
      backup,
      bumpKeptLast: !!bumpTip,
      logicalCommitCount: groups.length,
      originalCommitCount,
      originalTip: orig,
      pushGuidance: rewritePushGuidance({
        disposition: classifyRewritePush({
          originAvailable: !!originRef,
          originIsAncestorOfHead: isAncestor(originRef, newTip),
        }),
        originRef,
      }),
    }),
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'regroups the commits since a base ref into logical commits, preserving a trailing bump commit',
  help: `Usage: node .vowen/scripts/consolidate/commits.mts [flags]

  --repo <path>             operate on the repo at <path> instead of this one
  --base <ref>              consolidate the range above <ref> (default: previous bump commit, else latest v tag)
  --dry-run                 print the regroup plan without rewriting
  --allow-off-lineage-base  accept a base on a force-push-replaced line of history (local-only lineages)`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
