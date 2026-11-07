#!/usr/bin/env node
// Claude Code PreToolUse hook — no-amend-peer-commit-guard.
//
// Blocks `git commit --amend` when HEAD is an older, unpublished commit.
// A shared checkout may hold another session's work, and rewriting an
// unpublished tip has no remote copy to recover from.
//
// The safe, common case — amending the commit you JUST made — is allowed: a
// freshly-authored tip has a commit time within minutes of now. The dangerous
// case — amending a commit that has been sitting unpushed for a while (another
// session made it) — is blocked. Two conditions must BOTH hold to block:
//   1. HEAD is ahead of its upstream branch, or the remote default branch
//      when no upstream exists, so the amend rewrites local-only history; AND
//   2. HEAD's commit timestamp is older than a freshly-made-tip threshold
//      it may not be a commit you just created this turn.
//
// Detection reads git state from the target repo (extractGitCwd); the
// block/allow decision is the pure `shouldBlockAmend`, which the test drives.
//
// Why: a session amended a parallel session's unpushed feature commit while
// trying to quickly land an unrelated change — it swept the change into the
// wrong commit and rewrote its message. A `git status` HEAD-check before
// amending would have caught it; this enforces that check.
//
// Squash-history repos, roster opt-in, are EXEMPT: their lone `chore: initial
// commit` is amended by every session by design (the collaborative land model),
// so the unpushed+old heuristic always mis-fires there and stands down.
//
// Bypass: `Allow amend-peer bypass` (the rare intentional amend of an older
// own-commit). Exit 0 allow / 2 block. Fails open on any internal error.

// PreToolUse hook needs a sync git read to gate the command before it runs;
// typed string return.
// oxlint-disable-next-line keel/prefer-async-spawn -- PreToolUse hook
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { isSquashOptIn } from '../_shared/vowen-roster.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import { resolveDefaultBranch } from '../_shared/git-branch.mts'
import { extractGitCwd } from '../_shared/git-cwd.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { commandsFor } from '../_shared/shell-command.mts'
import { verdictLine } from '../_shared/verdict.mts'

// Pre-flight skip set. The only path to a block is gated by `isAmendCommit`,
// which requires a `git` segment whose args include both `commit` and
// `--amend`; `--amend` is therefore present verbatim in EVERY blocking command.
// The dispatcher skips importing this guard when the payload lacks it.
export const triggers: readonly string[] = ['--amend']

// A commit younger than this is treated as "freshly authored this turn" — safe
// to amend. Older + unpushed → likely a parallel session's commit.
const FRESH_TIP_MS = 10 * 60 * 1000

// Read-only snapshot of the git state the amend decision needs.
export interface AmendHeadInfo {
  // HEAD commits ahead of its upstream, or origin/<default> without one.
  aheadOfRemote: number
  // HEAD committer timestamp in epoch ms, or undefined when unreadable.
  headCommitMs: number | undefined
}

// Is this command a `git commit --amend`? any git segment carrying both.
export function isAmendCommit(command: string): boolean {
  for (const c of commandsFor(command, 'git')) {
    if (c.args.includes('commit') && c.args.includes('--amend')) {
      return true
    }
  }
  return false
}

// The pure block decision. Blocks only when the amend rewrites an unpushed,
// not-freshly-made tip, a parallel session's commit. `nowMs` is injected so
// the test is deterministic. Returns a reason when blocking, else undefined.
export function shouldBlockAmend(
  info: AmendHeadInfo,
  nowMs: number,
): string | undefined {
  if (info.aheadOfRemote < 1) {
    // HEAD matches the remote tip — amending re-authors a pushed commit, a
    // force-push concern handled elsewhere, not a peer-commit one.
    return undefined
  }
  if (info.headCommitMs === undefined) {
    return undefined
  }
  const ageMs = nowMs - info.headCommitMs
  if (ageMs <= FRESH_TIP_MS) {
    // Freshly authored this turn — the safe, common amend.
    return undefined
  }
  const ageMin = Math.round(ageMs / 60_000)
  return `HEAD is an unpublished local commit from ~${ageMin} min ago; it may belong to another session`
}

// Read the git state for the decision from `repoDir`. Sync so the PreToolUse
// hook can decide before the command runs.
export function readAmendHeadInfo(repoDir: string): AmendHeadInfo {
  const run = (args: readonly string[]): string => {
    const r = spawnSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' })
    /* c8 ignore next - spawnSync with encoding:'utf8' always returns a string; ?? '' is a structural guard */
    return String(r.stdout ?? '').trim()
  }
  const upstream = run([
    'rev-parse',
    '--abbrev-ref',
    '--symbolic-full-name',
    '@{upstream}',
  ])
  const reference = upstream || `origin/${resolveDefaultBranch(repoDir)}`
  const aheadOfRemote = Number(
    run(['rev-list', '--count', `${reference}..HEAD`]),
  )
  const tsSec = Number(run(['log', '-1', '--format=%ct', 'HEAD']))
  return {
    /* c8 ignore start - `git --count` and %ct always output digits or empty string (→ 0); non-integer fallbacks are structural guards */
    aheadOfRemote: Number.isInteger(aheadOfRemote) ? aheadOfRemote : 0,
    headCommitMs: Number.isInteger(tsSec) ? tsSec * 1000 : undefined,
    /* c8 ignore stop */
  }
}

export const check = bashGuard(
  (command: string, payload: ToolCallPayload): GuardResult => {
    void payload
    if (!isAmendCommit(command)) {
      return undefined
    }
    const repoDir = extractGitCwd(command, { subcommand: 'commit' })
    // A squash-history repo collapses to ONE shared `chore: initial commit` that
    // every session AMENDS by design (the collaborative land model — see the
    // squashing-history skill / keel-roster.isSquashOptIn). The peer-commit
    // heuristic (unpushed + not-freshly-made) ALWAYS trips on that canonical
    // commit, so it must stand down here — amending it is the expected land, not
    // a parallel session's clobber. Recognized by the repo's roster opt-in.
    if (isSquashOptIn(repoDir)) {
      return undefined
    }
    const reason = shouldBlockAmend(readAmendHeadInfo(repoDir), Date.now())
    if (!reason) {
      return undefined
    }
    return block(
      [
        verdictLine(
          'block',
          'no-amend-peer-commit-guard',
          '`git commit --amend` would rewrite an older unpublished commit that may belong to another session.',
        ),
        `Repo: ${repoDir} - ${reason}.`,
        'fix: inspect HEAD and its upstream; commit separately if the tip belongs to another session.',
        '',
      ].join('\n'),
    )
  },
)

export const hook = defineHook({
  bypass: ['amend-peer'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  triggers,
  type: 'guard',
})
void runHook(hook, import.meta.url)
