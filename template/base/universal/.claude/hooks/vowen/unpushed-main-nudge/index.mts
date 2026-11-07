#!/usr/bin/env node
// Claude Code Stop hook — unpushed-main-nudge.
//
// Fires at turn-end on the default branch (main / master). When local HEAD is
// AHEAD of its origin counterpart, it nags to push. When origin is AHEAD of
// local AND every origin-ahead commit is your own or a bot's (a squash or
// consolidation), it nudges to reconcile FORWARD (amend / lease-force-push),
// never rewind local to origin — local main is canonical. A real other user's
// origin-ahead commits are genuine divergence, so it stays silent there.
//
// Why: a commit fast-forwarded to local `main` but left unpushed is
// fragile. A parallel agent session running `git reset --hard
// origin/main` (cascade / repair flows do this) discards every local-only
// commit ahead of origin — the work silently vanishes. "Landing" a commit
// means it reached ORIGIN, not just local main. This reminder makes the
// at-risk gap visible at the turn that created it, so the push happens
// before the next reset.
//
// Only fires on the default branch: an unpushed feature branch is normal
// you push it when ready; an unpushed DEFAULT branch ahead of origin is
// the reset-wipe hazard.
//
// Exit codes: 0 — always, informational Stop hook. Fails open.

import process from 'node:process'

import {
  currentBranch,
  gitOut,
  isDefaultBranch,
} from '../_shared/git-branch.mts'
import { defineHook, notify, runHook } from '../_shared/guard.mts'
import { hookRepoRoot } from '../_shared/repo-root.mts'

/**
 * The checkout this hook is judging.
 *
 * THREE STEPS, and none of them is Claude-only:
 *
 * - The payload cwd. Claude Code sends it natively, and the OpenCode bridge fills
 *   it with the checkout its plugin file sits inside, so every harness that
 *   reaches the dispatcher reaches it here.
 * - `CLAUDE_PROJECT_DIR`, the Claude Code fast path. One env read, no filesystem
 *   walk, injected per-child for hooks.
 * - `hookRepoRoot`, which WALKS UP to the enclosing checkout.
 *
 * The walk is the last step rather than `resolveProjectPath`'s fallback for a
 * measured reason: that fallback climbs a fixed four levels from the module's
 * own directory, and this file's canonical copy lives under
 * `template/base/universal/`, so the climb lands on `template/base/universal`
 * instead of the checkout root. The walk finds the root from either copy.
 *
 * Anchoring on this FILE ALONE was the original defect: it resolves the repo
 * the hook was INSTALLED in, which differs from the session's checkout the
 * moment a session runs in a worktree or a sibling member. The nudge then
 * counted the wrong repo's unpushed commits.
 */
export function getProjectDir(preferred?: string | undefined): string {
  const fromPayload = preferred?.trim()
  if (fromPayload) {
    return fromPayload
  }
  // Read the variable only when Claude Code is the harness that set it. It is
  // a Claude-only fast path, and honouring it elsewhere would trust a name no
  // other harness owns. The signals are the ones keel-lib's detectAgent keys
  // on, inlined because a hook must run on a stubbed lib build and before any
  // install: swap this for `detectAgent()?.agent === 'claude'` once
  // ai/agent/detect ships.
  const isClaudeCode = Boolean(
    process.env['CLAUDECODE'] || process.env['CLAUDE_CODE_ENTRYPOINT'],
  )
  const fromRunner = isClaudeCode
    ? process.env['CLAUDE_PROJECT_DIR']?.trim()
    : undefined
  return fromRunner || hookRepoRoot(import.meta.url)
}

// Count of local commits ahead of origin/<branch>, or 0 when no upstream.
export function commitsAhead(repoDir: string, branch: string): number {
  const out = gitOut(repoDir, ['rev-list', '--count', `origin/${branch}..HEAD`])
  if (out === undefined) {
    return 0
  }
  const n = Number.parseInt(out, 10)
  /* c8 ignore next -- the count is always an integer on success; the NaN arm is a defensive fallback unreachable in practice */
  return Number.isFinite(n) ? n : 0
}

// Count of origin/<branch> commits NOT in local HEAD, origin ahead of local.
export function commitsBehind(repoDir: string, branch: string): number {
  const out = gitOut(repoDir, ['rev-list', '--count', `HEAD..origin/${branch}`])
  if (out === undefined) {
    return 0
  }
  const n = Number.parseInt(out, 10)
  /* c8 ignore next -- the count is always an integer on success */
  return Number.isFinite(n) ? n : 0
}

// A bot author email (cascade/CI/dependabot). The keel's own cascade +
// auto-lander commit as the USER, so those are "own", not "bot"; this catches
// the DISTINCT bot identities that also legitimately land on origin. Plain
// substring tests, no regex, so the keel command-regex guard stays quiet.
export function isBotEmail(email: string): boolean {
  const e = email.toLowerCase()
  return (
    e.includes('[bot]') ||
    e.includes('github-actions') ||
    e.includes('dependabot') ||
    e.includes('noreply.github')
  )
}

// Author emails of the origin-ahead commits (HEAD..origin/<branch>), newest
// first. Empty when none / git fails.
export function originAheadEmails(repoDir: string, branch: string): string[] {
  const out = gitOut(repoDir, ['log', `HEAD..origin/${branch}`, '--format=%ae'])
  if (!out) {
    return []
  }
  return out.split(/\r?\n/).filter(line => line.trim())
}

// True when EVERY origin-ahead commit is the current identity or a bot — i.e. a
// squash/consolidation of your own, or a bot's, work, not a real other user's
// landing. Pure.
export function allOwnOrBot(config: {
  emails: readonly string[]
  myEmail: string | undefined
}): boolean {
  const cfg = { __proto__: null, ...config } as typeof config
  const { emails, myEmail } = cfg
  return emails.every(e => (myEmail && e === myEmail) || isBotEmail(e))
}

export async function check(
  payload?: { cwd?: string | undefined } | undefined,
) {
  // The payload cwd is the harness-agnostic answer: Claude Code sends it, and
  // the OpenCode bridge fills it from the checkout its plugin sits inside.
  const repoDir = getProjectDir(payload?.cwd)
  const branch = currentBranch(repoDir)
  if (!branch || !isDefaultBranch(repoDir, branch)) {
    return undefined
  }
  const behind = commitsBehind(repoDir, branch)
  // origin/<branch> ahead of local is NORMALLY a squash/consolidation of your
  // own or a bot's commits, NOT a reason to rewind local. Nudge to reconcile
  // FORWARD only when the ahead-commits are all own/bot; a real other user's
  // commits are genuine divergence — stay silent (coordinating that is not this
  // hook's job, and warning would misread it as the squash case).
  if (behind > 0) {
    const myEmail = gitOut(repoDir, ['config', 'user.email']) || undefined
    const emails = originAheadEmails(repoDir, branch)
    if (emails.length && allOwnOrBot({ emails, myEmail })) {
      return notify(
        `unpushed-main-nudge: origin/${branch} has ${behind} own/bot commits - run \`git log --oneline ${branch}..origin/${branch}\`.`,
      )
    }
    return undefined
  }
  const ahead = commitsAhead(repoDir, branch)
  if (ahead < 1) {
    return undefined
  }
  return notify(
    `unpushed-main-nudge: ${branch} is ${ahead} commit(s) ahead; run \`pnpm run github:admin:push\`.`,
  )
}

export const hook = defineHook({
  check,
  event: 'Stop',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
