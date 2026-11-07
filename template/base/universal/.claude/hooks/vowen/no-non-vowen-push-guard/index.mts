#!/usr/bin/env node
// Claude Code PreToolUse hook — no-non-keel-push-guard.
//
// Checks `git push` to a repository that is NOT a keel member. A feature
// branch with one commit can be pushed to its own origin for a PR. The
// keel's git-side pre-push hook can't catch this: a non-keel repo
// never has the keel hook chain installed (that's exactly how a stray
// push to e.g. `depot` slips through). So the guard lives agent-side,
// inspecting the Bash command before it runs, and resolves the target
// repo's origin remote against the canonical keel roster.
//
// Detection model:
//   - Fires only on Bash commands containing `git push` at an
//     executable position (not inside quotes / heredoc bodies — a
//     commit message that says "`git push`" is not a push).
//   - Resolves the TARGET directory, in priority order:
//       1. `git -C <dir> push …`        (explicit -C)
//       2. a leading `cd <dir> && …`     (the `cd /…/depot && git push`
//          shape that bypasses the session cwd)
//       3. the hook's process cwd
//   - Reads `git -C <dir> remote get-url origin`, extracts the repo
//     slug, and blocks when the slug is not in KEEL_REPO_NAMES.
//
// Bypass: `Allow non-keel-push bypass` typed verbatim in a recent user
// turn for an unusual non-keel push outside the one-commit PR flow.
//
// Fails OPEN on any resolution ambiguity (can't find the command, the
// dir, or the remote): better to under-block than to block a valid
// push when the shape is unfamiliar. The cost of a missed block is one
// `Allow … bypass`-free push the operator can revert; the cost of a
// false block is a bricked workflow.

import path from 'node:path'

import {
  acceptedScopedBypassPhrases,
  isKeelRepo,
  originOwnerRepo,
  originSlug,
  ownerRepoFromRemoteUrl,
} from '../_shared/vowen-repos.mts'
import { currentBranch, gitOut } from '../_shared/git-branch.mts'
import { extractGitCwd } from '../_shared/git-cwd.mts'
import { gitSubcommand } from '../_shared/git-subcommand.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { isOneCommitPrBranch } from '../_shared/one-commit-pr-branch.mts'
import {
  branchHasOpenPr,
  pushPrTargets,
} from '../_shared/pr-open-for-branch.mts'
import {
  isDeletePushArg,
  PROTECTED_BRANCHES,
  pushDestinations,
  pushRemote,
} from '../_shared/push-refspec.mts'
import { commandsFor, findInvocation } from '../_shared/shell-command.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'

// Bare, session-wide form, kept as a fallback. The scoped form below
// is preferred — it names the exact repo so the authorization can't
// leak to an unrelated non-keel push later in the session.
const BYPASS_PHRASE = 'Allow non-keel-push bypass'
const BYPASS_PHRASE_PREFIX = 'Allow non-keel-push bypass:'

// The origin-remote readers are the shared keel-repos ones; re-exported so
// this guard's tests exercise the exact resolvers the check runs.
export { originOwnerRepo, originSlug }

// Build the phrases that authorize a push to this repo. Accept every
// identifier the user might reasonably type — the case-preserved `owner/repo`
// (`PerryTS/perry`), the bare repo name (`perry`), and the local checkout dir
// basename. So `Allow non-keel-push bypass: perry` and
// `… bypass: PerryTS/perry` both authorize the same push.
export function acceptedBypassPhrases(
  targets: ReadonlyArray<string | undefined>,
): string[] {
  return acceptedScopedBypassPhrases(BYPASS_PHRASE, targets)
}

function isOneCommitPrPush(command: string, dir: string): boolean {
  const invocation = commandsFor(command, 'git').find(
    candidate => gitSubcommand(candidate.args) === 'push',
  )
  const branch = currentBranch(dir)
  if (!invocation || !branch || !isOneCommitPrBranch(dir, branch)) {
    return false
  }
  const pushArgs = invocation.args.slice(invocation.args.indexOf('push') + 1)
  if (pushArgs.some(isDeletePushArg)) {
    return false
  }
  const remote = pushRemote(pushArgs)
  const targets = pushDestinations(pushArgs)
  if (remote === 'origin') {
    return (
      targets.hadRefspec &&
      targets.destinations.length === 1 &&
      targets.destinations[0] === branch &&
      pushArgs.includes(branch)
    )
  }
  return (
    !remote &&
    !targets.hadRefspec &&
    gitOut(dir, ['rev-parse', '--abbrev-ref', '@{upstream}']) ===
      `origin/${branch}`
  )
}

function resolvePushTarget(
  command: string,
  dir: string,
): {
  ownerRepo: string | undefined
  remoteName: string
  slug: string | undefined
} {
  const invocation = commandsFor(command, 'git').find(
    candidate => gitSubcommand(candidate.args) === 'push',
  )
  const pushArgs = invocation?.args.slice(invocation.args.indexOf('push') + 1)
  const remote = pushArgs ? pushRemote(pushArgs) : undefined
  const branch = currentBranch(dir)
  const remoteName =
    remote ??
    (branch ? gitOut(dir, ['config', `branch.${branch}.remote`]) : undefined) ??
    'origin'
  const remoteUrl = gitOut(dir, ['remote', 'get-url', remoteName]) ?? remoteName
  const ownerRepo = ownerRepoFromRemoteUrl(remoteUrl)
  const slug = ownerRepo?.split('/').pop()?.toLowerCase() ?? originSlug(dir)
  return { ownerRepo, remoteName, slug }
}

function hasOneCommitOpenPr(command: string, dir: string): boolean {
  const { branches, pushOwnerRepo, baseOwnerRepo } = pushPrTargets(command, dir)
  if (!branches.length) {
    return false
  }
  const protectedSet = new Set(PROTECTED_BRANCHES)
  const pushOwner = pushOwnerRepo?.split('/')[0]
  return branches.every(branch => {
    if (protectedSet.has(branch) || !isOneCommitPrBranch(dir, branch)) {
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

export const check = bashGuard((command, payload) => {
  // Detect `git push` via the shell parser, not regex: it splits the
  // command line into segments, sees through `&&`/`|`/`;` chains and
  // `$(…)` substitution, and ignores `push` inside a quoted commit
  // message — so `git commit -m "``git push`` later"` is correctly NOT a
  // push, while `cd /x && git push` and `git -C /x push` are.
  if (!findInvocation(command, { binary: 'git', subcommand: 'push' })) {
    return undefined
  }

  const dir = extractGitCwd(command, { subcommand: 'push' })
  const { ownerRepo, slug } = resolvePushTarget(command, dir)

  // Fail open: no resolvable origin slug → can't classify, allow.
  if (!slug) {
    return undefined
  }
  // Slug-keyed: a same-named fork under another owner is still keel business.
  if (isKeelRepo(slug)) {
    return undefined
  }

  if (isOneCommitPrPush(command, dir)) {
    return undefined
  }

  // Updating a branch that already has an open PR on this non-keel repo is
  // the routine "push more commits to my own open PR" flow, not the stray
  // wrong-repo push this guard exists to catch — skip past the typed phrase.
  // `main`/`master` are never exempted: a non-keel repo's own trunk is not
  // this guard's business to protect, but it must not become an accidental
  // side door either.
  if (hasOneCommitOpenPr(command, dir)) {
    return undefined
  }

  // Accept a scoped bypass naming the repo by any identifier the operator
  // sees: bare slug, case-preserved owner/repo, or the local dir basename.
  const targets = [slug, ownerRepo, path.basename(dir)]
  if (
    payload.transcript_path &&
    bypassPhrasePresent(payload.transcript_path, acceptedBypassPhrases(targets))
  ) {
    return undefined
  }

  return block(
    [
      `no-non-keel-push-guard: cannot confirm a one-commit PR branch for this push to \`${slug}\`.`,
      `where: ${dir} (origin ${slug})`,
      `fix: if this is the wrong repo, check \`git -C ${dir} remote get-url origin\`.`,
      `Bypass: \`${BYPASS_PHRASE_PREFIX} ${slug}\` (scoped) or \`${BYPASS_PHRASE}\` (session-wide fallback).`,
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['non-keel-push'],
  bypassMode: 'manual',
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
