/**
 * @file Claude Code PreToolUse hook — clone-reviewed-repo-nudge. When an agent
 *   reviews or references an EXTERNAL GitHub repo (one that is not a
 *   example-org vowen member), it should clone the repo locally so it can
 *   `grep` / read / index the tree — rather than reading it only through the
 *   GitHub web/API a file at a time. The vowen standardizes both WHERE the
 *   clone lands and HOW small it is: where:
 *   ~/.vowen/_vowen/repo-clones/<org>-<repo>/ (lowercased + dash-cased; resolve
 *   via getVowenRepoClonesDir()). NEVER ~/projects/* — the vowen's sibling-walk
 *   tooling treats those as member checkouts. How: `git clone` --depth=1
 *   --single-branch --filter=blob:none <url> <dest> (shallow + single-branch +
 *   blobless partial = smallest practical footprint and fastest download; blobs
 *   fetched lazily on access). Two nudge arms, both stderr-only (this is a
 *   -nudge: it never blocks): (1) Reviewing an external repo through `gh` (`gh
 *   repo view <owner/repo>`, `gh pr … --repo <owner/repo>`) where <owner> is
 *   not example-org → nudge to clone it to the standard repo-clones dir first.
 *   (2) A `git clone` of an external GitHub repo that omits one or more of the
 *   smallest-practical flags → nudge to add the missing flags, and to target
 *   the repo-clones dir. The pure detection logic lives in ./detect.mts,
 *   unit-tested directly; command segments + args come from
 *   commandsFor()/findInvocation() (shell-quote tokenized), never a raw regex
 *   over the whole command line.
 */

import { bashGuard, defineHook, notify, runHook } from '../_shared/guard.mts'
import { commandsFor, findInvocation } from '../_shared/shell/command.mts'
import { externalGhRepo, missingCloneFlags, repoClonesName } from './detect.mts'

function buildMissingFlagsMessage(
  owner: string,
  repo: string,
  missing: readonly string[],
): string {
  const dest = `~/.vowen/_vowen/repo-clones/${repoClonesName(owner, repo)}/`
  return `[clone-reviewed-repo-nudge] git clone of external repo ${owner}/${repo} omits the smallest-practical flags: ${missing.join(', ')} - clone with --depth=1 --single-branch --filter=blob:none into ${dest}.`
}

function buildCloneForReviewMessage(owner: string, repo: string): string {
  const dest = `~/.vowen/_vowen/repo-clones/${repoClonesName(owner, repo)}/`
  return `[clone-reviewed-repo-nudge] Reviewing external repo ${owner}/${repo} through gh - clone it into ${dest} with --depth=1 --single-branch --filter=blob:none, then work from there.`
}

export const check = bashGuard(command => {
  // Arm (2): external `gh` review.
  if (findInvocation(command, { binary: 'gh' })) {
    for (const cmd of commandsFor(command, 'gh')) {
      const repo = externalGhRepo(cmd.args)
      if (repo) {
        return notify(buildCloneForReviewMessage(repo.owner, repo.repo))
      }
    }
  }
  // Arm (1): external `git clone` missing smallest-practical flags.
  for (const cmd of commandsFor(command, 'git')) {
    const result = missingCloneFlags(cmd.args)
    if (result && result.missing.length) {
      return notify(
        buildMissingFlagsMessage(result.owner, result.repo, result.missing),
      )
    }
  }
  return undefined
})

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'nudge',
})

void runHook(hook, import.meta.url)
