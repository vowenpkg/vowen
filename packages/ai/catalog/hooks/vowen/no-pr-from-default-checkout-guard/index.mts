#!/usr/bin/env node
// Claude Code PreToolUse hook — no-pr-from-default-checkout-guard.
//
// HARD-BLOCKS `gh pr create` when its resolved PR source is a default branch.
// The source is an explicit `--head` when provided, or the current branch when
// gh infers it. The sibling no-pr-from-default-branch-guard validates the PR
// head and commit count.
//
// Universal safety: fires in NON-vowen repos too — the motivating incident was
// an external PR — so it is NOT gated on vowen membership. The `gh pr create`
// detection uses the shell-quote-backed shell-command.mts parser, NEVER a raw
// regex, so `&&` chains, quoting, and `$(…)` substitution are handled and a
// literal "gh pr create" inside a grep string can't false-fire.
//
// Bypass: `Allow pr-create bypass` in a recent user turn; shared across
// bypassable checks on the same PR creation command.

import { originOwnerRepo } from '../_shared/vowen/repos.mts'
import {
  ghPrCreateCommands,
  ghPrCreateOptions,
  isGhPrCreate,
  isGhPrCreateCmd,
} from '../_shared/gh/pr-command.mts'
import { currentBranch, resolveDefaultBranch } from '../_shared/git/branch.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import {
  flagValue,
  gitSubcommand,
  parseCommands,
  shellCommandHasNestedCwdChange,
} from '../_shared/shell/command.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import { readToolWorkingDir } from '../_shared/payload.mts'

// The `gh pr create` detection is the shared parser-backed one; re-exported
// so this guard's tests exercise the exact predicate the check runs.
export { isGhPrCreate }

// The explicit `--repo <value>` / `--repo=<value>` / `-R <value>` target of a
// `gh pr create` in `command`, or undefined when gh would infer the repo from
// the checkout.
export function explicitRepoTarget(command: string): string | undefined {
  for (const c of ghPrCreateCommands(command)) {
    const value = flagValue(c.args, '--repo', '-R')
    if (value !== undefined) {
      return value
    }
  }
  return undefined
}

// Case-insensitive `owner/repo` equality between an explicit `--repo` value
// (OWNER/REPO, HOST/OWNER/REPO, or a full URL) and a checkout's origin slug.
export function sameOwnerRepo(target: string, origin: string): boolean {
  const tail = target
    .replace(/\.git$/, '')
    .split('/')
    .filter(Boolean)
    .slice(-2)
    .join('/')
  return tail.toLowerCase() === origin.toLowerCase()
}

// True when `branch` names a default branch — the repo's resolved default, or
// a literal `main`/`master` regardless of what origin/HEAD points at.
export function isDefaultBranch(
  branch: string,
  defaultBranch: string,
): boolean {
  return branch === defaultBranch || branch === 'main' || branch === 'master'
}

// Resolve the branch GitHub will use as the PR source. An explicit --head
// takes precedence; otherwise gh infers the source from the current checkout.
export function resolvePrSourceBranches(
  command: string,
  checkoutBranch: string,
): Array<string | undefined> {
  const sourceBranches: Array<string | undefined> = []
  let inferredHeadIsUnknown = false
  for (const segment of parseCommands(command)) {
    if (segment.binary === 'cd') {
      inferredHeadIsUnknown = true
      continue
    }
    if (
      segment.binary === 'git' &&
      ['checkout', 'switch'].includes(gitSubcommand(segment.args) ?? '')
    ) {
      inferredHeadIsUnknown = true
      continue
    }
    if (!isGhPrCreateCmd(segment)) {
      continue
    }
    const options = ghPrCreateOptions(segment)
    const requestedHead = options?.head
    sourceBranches.push(
      requestedHead
        ? (requestedHead
            .split(':')
            .at(-1)
            ?.replace(/^(?:refs\/)?heads\//u, '') ?? undefined)
        : inferredHeadIsUnknown
          ? undefined
          : checkoutBranch,
    )
  }
  return sourceBranches
}

function targetsDifferentRepo(command: string, cwd: string): boolean {
  const explicitRepo = explicitRepoTarget(command)
  if (!explicitRepo) {
    return false
  }
  const origin = originOwnerRepo(cwd)
  return Boolean(origin && !sameOwnerRepo(explicitRepo, origin))
}

export const hook = defineHook({
  bypass: ['pr-create'],
  bypassOptional: true,
  check: bashGuard((command, payload) => {
    if (!isGhPrCreate(command)) {
      return undefined
    }
    if (
      shellCommandHasNestedCwdChange(command) ||
      parseCommands(command).some(segment => segment.binary === 'cd')
    ) {
      return undefined
    }
    const cwd = resolveProjectPath(readToolWorkingDir(payload) ?? payload.cwd)
    // An explicit `--repo` naming a DIFFERENT repository than this checkout's
    // origin means the cwd checkout is not the PR's source — its branch is
    // irrelevant (the sibling no-pr-from-default-branch-guard still vets the
    // PR head). Only same-repo, or repo-less, invocations are the
    // wrong-checkout mistake this guard exists to stop.
    if (targetsDifferentRepo(command, cwd)) {
      return undefined
    }
    const checkoutBranch = currentBranch(cwd)
    if (!checkoutBranch) {
      return undefined
    }
    const defaultBranch = resolveDefaultBranch(cwd)
    for (const sourceBranch of resolvePrSourceBranches(
      command,
      checkoutBranch,
    )) {
      if (sourceBranch && isDefaultBranch(sourceBranch, defaultBranch)) {
        return block(
          [
            'no-pr-from-default-checkout-guard: `gh pr create` resolves its PR source to a default branch.',
            `where: ${cwd}, source ${sourceBranch} is the default ${defaultBranch}.`,
            'fix: pass `--head <topic-branch>` or run `gh pr create` from a topic branch.',
          ].join('\n'),
        )
      }
    }
    return undefined
  }),
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})
void runHook(hook, import.meta.url)
