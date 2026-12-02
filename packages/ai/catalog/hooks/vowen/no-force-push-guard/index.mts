#!/usr/bin/env node
// Claude Code PreToolUse hook — no-force-push-guard.
//
// Blocks a `git push` carrying any force flag unless it uses
// `--force-with-lease`; lease pushes still require explicit authorization with
// a destination-scoped phrase such as `Allow force main bypass` in a recent
// user turn. That one phrase also satisfies the protected-branch and
// non-Vowen-repository checks for the same push.
//
// One phrase covers lease pushes. Bare `--force`/`-f` is always rejected.
// Keep the block message short: identify whether the lease or authorization is
// missing, then give the exact branch-scoped phrase to type.
//
// Legacy aliases (still accepted, pre-split phrases from when these checks
// lived inside no-revert-guard): `Allow force-with-lease bypass`,
// `Allow force-push-hard bypass`. New usage should reach for the
// destination-scoped phrase.
//
// Honors the `SQUASH_HISTORY=1` sentinel (`_shared/squash-sentinel.mts`):
// the `squashing-history` skill force-pushes the collapsed default branch
// as an intrinsic part of the squash (the tree is byte-verified identical
// to a backup branch first), so that exact hardened shape passes without
// the typed phrase.
//
// Universal, not vowen-only: clobbering remote work is hazardous in any
// repo, vowen or not.
//
// Reads a Claude Code PreToolUse JSON payload from stdin:
//   { "tool_name": "Bash",
//     "tool_input": { "command": "..." },
//     "transcript_path": "/.../session.jsonl" }
//
// Fails open on hook bugs (exit 0 + stderr log).

import { currentBranch } from '../_shared/git/branch.mts'
import { extractGitCwd } from '../_shared/git/cwd.mts'
import { matchForcePush } from '../_shared/force-push.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import {
  branchHasOpenPr,
  pushPrTargets,
} from '../_shared/pr-open-for-branch.mts'
import {
  PROTECTED_BRANCHES,
  pushDestinations,
} from '../_shared/push/refspec.mts'
import { commandsFor } from '../_shared/shell/command.mts'
import { squashSentinelAllows } from '../_shared/squash-sentinel.mts'
import { verdictLine } from '../_shared/verdict.mts'
import {
  mostRecentAssistantIsSidechain,
  operatorBypassPresent,
} from '../_shared/transcript.mts'
import { pinnedFeatureLeaseAllowed } from './pinned-feature-lease.mts'

// Pre-flight trigger: every git-push command, force or not, carries the
// literal `push` token, so this is the necessary substring the dispatcher
// gates on before importing this guard.
export const triggers: readonly string[] = ['push']

export { matchForcePush }
export type { ForcePushMatch } from '../_shared/force-push.mts'

const BYPASS_PHRASE = 'Allow force-push bypass'

// Pre-split phrases from when the force-push rules lived inside
// no-revert-guard. Accepted so existing docs/habits keep working.
const LEGACY_BYPASS_PHRASES = [
  'Allow force-with-lease bypass',
  'Allow force-push-hard bypass',
] as const

const ACCEPTED_PHRASES: readonly string[] = [
  BYPASS_PHRASE,
  ...LEGACY_BYPASS_PHRASES,
]

export function blockMessage(
  command: string,
  match: ForcePushMatch,
  options?:
    | { cwd?: string | undefined; isSubagent?: boolean | undefined }
    | undefined,
): string {
  const opts = { __proto__: null, ...options } as {
    cwd?: string | undefined
    isSubagent?: boolean | undefined
  }
  const reason = !match.usesLease
    ? 'use --force-with-lease=<branch>:<sha>'
    : match.bare
      ? 'pin the lease to an expected SHA'
      : 'authorization required'
  const scopedPhrases = scopedLeasePhrases(command, opts.cwd)
  const authorization = scopedPhrases.length
    ? scopedPhrases.map(phrase => `"${phrase}"`).join(' or ')
    : `"${BYPASS_PHRASE}"`
  const refresh = match.usesLease && match.bare ? ' Fetch origin first.' : ''
  const lines: string[] = [
    verdictLine(
      'block',
      'no-force-push-guard',
      `blocked "${match.matchedSubstring}": ${reason}.${refresh} Type ${authorization} to authorize.`,
    ),
  ]
  if (opts.isSubagent) {
    lines.push(
      '   subagent: no phrase authorizes you — end the turn naming this guard in your FINAL text; the orchestrator runs the push itself.',
    )
  }
  return lines.join('\n')
}

/**
 * Branch-scoped combo phrases for this command's push destinations.
 * `Allow force <branch> bypass` authorizes the force flag here, the
 * protected-branch push (`push-protected-branch-guard`), and the
 * non-Vowen-repository check (`no-non-vowen-push-guard`) for exactly that
 * branch — one phrase for one push operation, and it cannot leak to a
 * different branch later.
 */
export function scopedLeasePhrases(
  command: string,
  cwd?: string | undefined,
): string[] {
  const out: string[] = []
  const dir = extractGitCwd(command, { cwd })
  const branch = currentBranch(dir)
  for (const c of commandsFor(command, 'git')) {
    const pushIdx = c.args.indexOf('push')
    if (pushIdx === -1) {
      continue
    }
    const { destinations, hadRefspec } = pushDestinations(
      c.args.slice(pushIdx + 1),
    )
    const resolvedDestinations = destinations.map(destination =>
      destination === 'HEAD' ? branch : destination,
    )
    if (!hadRefspec && branch) {
      resolvedDestinations.push(branch)
    }
    for (const destination of resolvedDestinations) {
      if (destination) {
        out.push(`Allow force ${destination} bypass`)
      }
    }
  }
  return [...new Set(out)]
}

/**
 * True when EVERY branch this force-push writes already has an OPEN pull
 * request — on the push remote's repo or the origin repo, in either head
 * spelling (bare branch or fork `owner:branch`) — on a checkout the push
 * feeds. `main` / `master` are never exempted here regardless: that risk is
 * `push-protected-branch-guard`'s to gate, and a stray "PR" against the
 * trunk should never quietly widen this one.
 */
export function updatesOwnOpenPr(
  command: string,
  cwd?: string | undefined,
): boolean {
  const dir = extractGitCwd(command, { cwd })
  const { branches, pushOwnerRepo, baseOwnerRepo } = pushPrTargets(command, dir)
  if (!branches.length) {
    return false
  }
  const protectedSet = new Set(PROTECTED_BRANCHES)
  const pushOwner = pushOwnerRepo?.split('/')[0]
  return branches.every(branch => {
    if (protectedSet.has(branch)) {
      return false
    }
    return (
      branchHasOpenPr(pushOwnerRepo, branch, { headOwner: pushOwner }) ||
      (baseOwnerRepo && baseOwnerRepo !== pushOwnerRepo
        ? branchHasOpenPr(baseOwnerRepo, branch, { headOwner: pushOwner })
        : false)
    )
  })
}

export function payloadWorkingDirectory(
  payload: ToolCallPayload,
): string | undefined {
  const input = payload.tool_input
  if (typeof input?.workdir === 'string' && input.workdir) {
    return input.workdir
  }
  if (typeof input?.cwd === 'string' && input.cwd) {
    return input.cwd
  }
  return typeof payload.cwd === 'string' ? payload.cwd : undefined
}

export const check = bashGuard((command, payload): GuardResult => {
  // Allowlist: the squashing-history skill's force-push is intrinsic to the
  // squash, byte-verified tree, backup branch already pushed — see
  // `_shared/squash-sentinel.mts` for the hardened shape this honors.
  if (squashSentinelAllows(command)) {
    return undefined
  }

  const matched = matchForcePush(command)
  if (!matched) {
    return undefined
  }

  if (!matched.usesLease) {
    return block(
      blockMessage(command, matched, {
        cwd: payloadWorkingDirectory(payload),
        isSubagent: mostRecentAssistantIsSidechain(payload.transcript_path),
      }),
    )
  }

  if (pinnedFeatureLeaseAllowed(command, payloadWorkingDirectory(payload))) {
    return undefined
  }

  // Updating a branch that already has an open PR is the routine "revise
  // and re-push" flow, not the clobber-someone-else's-work risk this guard
  // exists for — skip straight past the typed-phrase requirement.
  if (updatesOwnOpenPr(command, payloadWorkingDirectory(payload))) {
    return undefined
  }

  const phrases = [
    ...ACCEPTED_PHRASES,
    ...scopedLeasePhrases(command, payloadWorkingDirectory(payload)),
  ]
  // operatorBypassPresent, not bypassPhrasePresent: a subagent never inherits
  // the operator's grant for an irreversible op, see its doc comment.
  if (operatorBypassPresent(payload.transcript_path, phrases)) {
    return undefined
  }

  return block(
    blockMessage(command, matched, {
      cwd: payloadWorkingDirectory(payload),
      isSubagent: mostRecentAssistantIsSidechain(payload.transcript_path),
    }),
  )
})

export const hook = defineHook({
  bypass: ['force-push', 'force-with-lease', 'force-push-hard'],
  bypassMode: 'manual',
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  triggers,
  type: 'guard',
})
void runHook(hook, import.meta.url)
