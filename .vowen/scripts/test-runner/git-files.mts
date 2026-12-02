/**
 * @file Git-backed file discovery for the vowen test runner
 *   (.vowen/scripts/test.mts): the staged / modified / untracked path lists the
 *   scope resolver works from. Each call shells out to git via a no-shell
 *   spawnSync (per vowen/prefer-spawn-over-execsync).
 */

import process from 'node:process'

import { gitSync } from '../git/exec.mts'

export function gitFiles(args: string[], cwd?: string | undefined): string[] {
  // spawnSync with array args — no shell interpolation. Matches the
  // vowen/prefer-spawn-over-execsync rule contract.
  const r = gitSync(args, cwd ? { cwd } : {})
  if (r.status !== 0 || typeof r.stdout !== 'string') {
    return []
  }
  return r.stdout
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(s => s.length > 0)
}

// Raw stdout of a git command, or undefined when it fails. Distinct from
// `gitFiles`, which flattens failure into an empty list — a caller deciding
// test scope has to tell "git said nothing" from "git could not answer".
export function gitText(args: string[]): string | undefined {
  const r = gitSync(args, {})
  if (r.status !== 0 || typeof r.stdout !== 'string') {
    return undefined
  }
  return r.stdout.trim()
}

/**
 * The commit a CI run should diff against, or '' when none resolves.
 *
 * On a pull request that is the merge base with the target branch, so the scope
 * is the PR's own change rather than everything the branch happens to be behind
 * by. On a push it is the range's start, which GitHub exposes as the event's
 * `before` SHA — the workflow has to pass it through, since it is not an
 * ambient environment variable.
 *
 * Returns '' for a shallow clone, a first commit on a branch, or a detached
 * HEAD with no parent. That empty string is not "nothing changed": the caller
 * must read it as "unknown" and run the whole suite. Handing back a bogus ref
 * instead would narrow the scope to nothing and report green.
 */
export interface CiBaseRefOptions {
  readonly env?: Record<string, string | undefined> | undefined
  // Injected so the resolution order is testable without a git repository.
  // Every branch below decides whether CI narrows at all, so it is worth
  // pinning rather than trusting.
  readonly git?: ((args: string[]) => string | undefined) | undefined
}

export function resolveCiBaseRef(
  options?: CiBaseRefOptions | undefined,
): string {
  const { env = process.env, git = gitText } = {
    __proto__: null,
    ...options,
  } as CiBaseRefOptions
  const baseBranch = env['GITHUB_BASE_REF']
  if (baseBranch) {
    // `origin/<branch>` rather than `<branch>`: CI checkouts rarely have a
    // local branch for the target.
    const mergeBase = git(['merge-base', `origin/${baseBranch}`, 'HEAD'])
    if (mergeBase) {
      return mergeBase
    }
  }
  const before = env['GITHUB_EVENT_BEFORE'] ?? ''
  // The all-zero SHA is git's "no parent" sentinel, which GitHub sends for a
  // branch's first push. It is not a commit and must not be diffed against.
  if (before && !/^0+$/.test(before)) {
    if (git(['cat-file', '-e', `${before}^{commit}`]) !== undefined) {
      return before
    }
  }
  return git(['rev-parse', 'HEAD^']) ?? ''
}

export function getStagedFiles(
  options?:
    | {
        cwd?: string | undefined
      }
    | undefined,
): string[] {
  const opts = { __proto__: null, ...options } as typeof options
  return gitFiles(
    ['diff', '--cached', '--name-only', '--diff-filter=ACMR'],
    opts?.cwd,
  )
}

export function getModifiedFiles(
  options?:
    | {
        cwd?: string | undefined
      }
    | undefined,
): string[] {
  const opts = { __proto__: null, ...options } as typeof options
  return gitFiles(
    ['diff', '--name-only', '--diff-filter=ACMR', 'HEAD'],
    opts?.cwd,
  )
}

// Untracked, non-ignored paths (git's "others"). Excluded from the staged run
// so a foreign, mid-write test another live actor hasn't committed yet can't
// gate a staged commit on a file outside its own scope.
export function getUntrackedFiles(
  options?:
    | {
        cwd?: string | undefined
      }
    | undefined,
): string[] {
  const opts = { __proto__: null, ...options } as typeof options
  return gitFiles(['ls-files', '--others', '--exclude-standard'], opts?.cwd)
}
