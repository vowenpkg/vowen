/*
 * @file The destructive rewrite phase of `consolidate-commits.mts`.
 *
 *   Everything here runs AFTER the pre-rewrite backup has landed, so a failure
 *   at any step is recoverable: the catch restores the original tip and the
 *   backup branch still holds it. Nothing in this module creates the safety
 *   net — the caller must have one before it calls in.
 *
 *   The rewrite materializes the work tree, repoints HEAD at the base keeping
 *   that tree, then commits one logical group at a time. Groups stage via
 *   `git reset <tree> -- <paths>` rather than `git add`: tree-based index ops
 *   handle adds, edits, and deletions uniformly and never refuse a
 *   gitignored-but-tracked path. `git reset <tree> -- <path>` silently skips a
 *   path ABSENT from the tree, so deletions stage through `rm --cached`.
 *
 *   Two invariants are checked before the rewrite is called done: no content
 *   may remain ungrouped, and the final tree must equal the original tip's
 *   tree. Either one failing restores the original history.
 *
 *   Every function takes its git runners as parameters, the same injection
 *   convention `backup.mts` uses, so the whole phase is testable without a
 *   fixture repo.
 */

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { splitLines } from '../strings/lines.mts'

/**
 * One git invocation's outcome, the shape `consolidate-commits.mts` captures.
 */
export interface RewriteGitResult {
  status: number
  stderr: string
  stdout: string
}

/**
 * A git runner whose failures are the caller's problem, used for the restore
 * path where a second failure must not mask the first.
 */
export type RewriteGitExec = (args: readonly string[]) => RewriteGitResult

/**
 * A git runner that throws on a non-zero exit and returns stdout otherwise.
 * Every step of the rewrite proper uses this, so the first failure unwinds
 * straight into the restore path.
 */
export type RewriteGitExecOrDie = (
  args: readonly string[],
  what: string,
) => string

/**
 * One logical commit's worth of paths, structurally the `CommitGroup` that
 * `land.mts` derives.
 */
export interface LogicalGroup {
  readonly paths: readonly string[]
  readonly scope: string
}

/**
 * Read a `git diff --name-status --no-renames` body into a status-by-path map.
 * The status letter is the FIRST character of the line, and the path is
 * everything after the tab. Pure.
 */
export function parseChangedPathStatuses(
  diffOutput: string,
): Map<string, string> {
  const statusByPath = new Map<string, string>()
  const lines = diffOutput ? splitLines(diffOutput) : []
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const tab = line.indexOf('\t')
    if (tab > 0) {
      statusByPath.set(line.slice(tab + 1), line.slice(0, 1))
    }
  }
  return statusByPath
}

export interface StageLogicalGroupConfig {
  readonly execOrDie: RewriteGitExecOrDie
  readonly group: LogicalGroup
  readonly statusByPath: ReadonlyMap<string, string>
  readonly workTip: string
}

/**
 * Stage ONE group's paths into the index from the work tree. Present paths
 * come from the tree; deletions cannot, so they stage through `rm --cached`.
 */
export function stageLogicalGroup(config: StageLogicalGroupConfig): void {
  const { execOrDie, group, statusByPath, workTip } = config
  const deleted = group.paths.filter(p => statusByPath.get(p) === 'D')
  const present = group.paths.filter(p => statusByPath.get(p) !== 'D')
  if (present.length) {
    execOrDie(
      ['reset', '-q', workTip, '--', ...present],
      `stage group ${group.scope}`,
    )
  }
  if (deleted.length) {
    execOrDie(
      ['rm', '-q', '--cached', '--ignore-unmatch', '--', ...deleted],
      `stage deletions for group ${group.scope}`,
    )
  }
}

export interface CommitLogicalGroupsConfig<TGroup extends LogicalGroup> {
  readonly execOrDie: RewriteGitExecOrDie
  readonly groups: readonly TGroup[]
  readonly messageFor: (group: TGroup) => string
  readonly statusByPath: ReadonlyMap<string, string>
  readonly workTip: string
}

/**
 * Stage and commit each group in order, one commit per group. Commits skip the
 * hook chain: the content is already-reviewed history being regrouped, not new
 * work, and the pre-commit gate would run once per group.
 */
export function commitLogicalGroups<TGroup extends LogicalGroup>(
  config: CommitLogicalGroupsConfig<TGroup>,
): void {
  const { execOrDie, groups, messageFor, statusByPath, workTip } = config
  for (let i = 0, { length } = groups; i < length; i += 1) {
    const group = groups[i]!
    stageLogicalGroup({ execOrDie, group, statusByPath, workTip })
    execOrDie(
      ['commit', '--no-verify', '-m', messageFor(group)],
      `commit group ${group.scope}`,
    )
  }
}

export interface RewriteRangeConfig<TGroup extends LogicalGroup> {
  readonly base: string
  readonly bumpTip: string | undefined
  readonly exec: RewriteGitExec
  readonly execOrDie: RewriteGitExecOrDie
  readonly groups: readonly TGroup[]
  readonly messageFor: (group: TGroup) => string
  readonly originalTip: string
  readonly originalTree: string
  readonly statusByPath: ReadonlyMap<string, string>
  readonly workTip: string
}

export type RewriteRangeOutcome =
  | { readonly kind: 'restored'; readonly error: string }
  | { readonly kind: 'rewritten' }

/**
 * Rewrite the range into one commit per logical group, keeping a trailing bump
 * commit last. Refuses to call itself done unless every path landed in a group
 * AND the resulting tree matches the original tip's tree byte for byte.
 *
 * On ANY failure the original history is restored and `restored` comes back
 * with the reason — the invariant is "never lose anything". The backup branch
 * is deliberately left standing: a safety net is never torn down automatically.
 */
export function rewriteRangeIntoLogicalCommits<TGroup extends LogicalGroup>(
  config: RewriteRangeConfig<TGroup>,
): RewriteRangeOutcome {
  const {
    base,
    bumpTip,
    exec,
    execOrDie,
    groups,
    messageFor,
    originalTip,
    originalTree,
    statusByPath,
    workTip,
  } = config
  try {
    execOrDie(['reset', '--hard', workTip], 'reset to work tip')
    execOrDie(['reset', '--soft', base], 'soft reset to base')
    execOrDie(['reset', '-q', base, '--', '.'], 'index to base')
    commitLogicalGroups({
      execOrDie,
      groups,
      messageFor,
      statusByPath,
      workTip,
    })
    const leftover = execOrDie(
      ['diff', '--stat', 'HEAD', workTip],
      'post-group tree compare',
    )
    if (leftover) {
      throw new Error(`ungrouped content remains:\n${leftover}`)
    }
    if (bumpTip) {
      // cherry-pick has no --no-verify; it runs no pre-commit hooks anyway.
      execOrDie(['cherry-pick', bumpTip], 'cherry-pick bump')
    }
    const finalTree = execOrDie(
      ['rev-parse', 'HEAD^{tree}'],
      'resolve consolidated tree',
    )
    if (finalTree !== originalTree) {
      throw new Error('final tree differs from the original tip')
    }
    return { kind: 'rewritten' }
  } catch (e) {
    exec(['cherry-pick', '--abort'])
    exec(['reset', '--hard', originalTip])
    return { kind: 'restored', error: errorMessage(e) }
  }
}
