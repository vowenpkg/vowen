#!/usr/bin/env node
// Claude Code PreToolUse hook — no-pr-from-default-branch-guard.
//
// HARD-BLOCKS `gh pr create` when the PR's HEAD branch is the repository's
// default branch (main / master / the resolved origin/HEAD default). Opening a
// PR whose head is the default branch is a hard error — you PR from a feature
// branch, never from main/master. This is the blocking (exit 2) twin of the
// advisory pr-vs-push-default-nudge, a reminder about push-vs-PR.
//
// Universal safety: fires in NON-keel repos too — the motivating incident was
// a PR opened against an external repo — so it is NOT gated on keel membership.
//
// The PR head is computed structurally: an explicit `--head` / `-H` value
// owner prefix stripped, wins; otherwise the current checkout's branch. The
// `gh pr create` detection uses the shell-quote-backed shell-command.mts parser,
// NEVER a raw regex on the command string, so `&&` chains, quoting, and `$(…)`
// substitution are handled and a literal "gh pr create" inside a grep string
// can't false-fire.
//
import {
  ghPrCreateCommand,
  ghPrCreateOptions,
  isGhPrCreate,
  isGhPrCreateCmd,
} from '../_shared/gh-pr-command.mts'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { currentBranch, resolveDefaultBranch } from '../_shared/git-branch.mts'
import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import {
  gitSubcommand,
  normalizeShellDir,
  parseCommands,
  shellCommandHasNestedCwdChange,
} from '../_shared/shell-command.mts'
import { resolveProjectPath } from '../_shared/paths.mts'
import { readToolWorkingDir } from '../_shared/payload.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { spawnTimeoutMs } from '../_shared/spawn-timeout.mts'
import type { Command } from '../_shared/shell-command.mts'
import type { GuardResult } from '../_shared/guard.mts'

// The `gh pr create` detection is the shared parser-backed one; re-exported
// so this guard's tests exercise the exact predicate the check runs.
export { ghPrCreateCommand, isGhPrCreate }

// The explicit `--head` / `-H` branch, owner prefix stripped, or undefined
// when the command carries no head flag.
export function headBranchFlag(command: string): string | undefined {
  const c = ghPrCreateCommand(command)
  if (!c) {
    return undefined
  }
  const options = ghPrCreateOptions(c)
  return options?.headPresent && options.head
    ? stripOwnerPrefix(options.head)
    : undefined
}

// True when `head` is a default-branch name — the repo's resolved default, or a
// literal `main`/`master` regardless of what origin/HEAD points at.
export function isDefaultHead(head: string, defaultBranch: string): boolean {
  const branch = stripOwnerPrefix(head)
  return branch === defaultBranch || branch === 'main' || branch === 'master'
}

// The PR head branch: the explicit `--head`/`-H` value when present, else the
// current checkout's branch. Undefined when neither can be resolved.
export function resolvePrHead(
  command: string,
  cwd: string,
): string | undefined {
  const c = ghPrCreateCommand(command)
  return c ? commandHead(c, cwd) : undefined
}

// Strip a `<owner>:` prefix from a `--head` value (`me:feat/x` → `feat/x`). A
// bare branch is returned unchanged.
export function stripOwnerPrefix(head: string): string {
  const idx = head.indexOf(':')
  const branch = idx === -1 ? head : head.slice(idx + 1)
  return branch.replace(/^(?:refs\/)?heads\//u, '')
}

function hookWorkingDirectory(payload: ToolCallPayload): string | undefined {
  return resolveProjectPath(readToolWorkingDir(payload) ?? payload.cwd)
}

export const hook = defineHook({
  check: bashGuard(checkPrSource),
  event: 'PreToolUse',
  global: true,
  matcher: ['Bash'],
  type: 'guard',
})
void runHook(hook, import.meta.url)

function checkPrSource(command: string, payload: ToolCallPayload): GuardResult {
  if (!isGhPrCreate(command)) {
    return undefined
  }
  const cwd = hookWorkingDirectory(payload)
  if (shellCommandHasNestedCwdChange(command)) {
    return unresolvedHeadBlock(cwd)
  }
  return checkPrSourceSegments(command, cwd)
}

function checkPrSourceSegments(
  command: string,
  initialCwd: string | undefined,
): GuardResult {
  let cwd = initialCwd
  let inferredHeadIsUnknown = false
  for (const segment of parseCommands(command)) {
    if (segment.binary === 'cd') {
      const target = segment.args.find(arg => !arg.startsWith('-'))
      cwd = target && cwd ? normalizeShellDir(target, cwd) : undefined
      continue
    }
    if (isCheckoutChange(segment)) {
      inferredHeadIsUnknown = true
      continue
    }
    if (!isGhPrCreateCmd(segment)) {
      continue
    }
    const head = commandHead(segment, inferredHeadIsUnknown ? undefined : cwd)
    if (!head || !cwd) {
      return unresolvedHeadBlock(cwd)
    }
    const branchBlock = prBranchBlock(
      segment,
      cwd,
      head,
      resolveDefaultBranch(cwd),
    )
    if (branchBlock) {
      return branchBlock
    }
  }
  return undefined
}

function isCheckoutChange(segment: Command): boolean {
  return (
    segment.binary === 'git' &&
    ['checkout', 'switch'].includes(gitSubcommand(segment.args) ?? '')
  )
}

function prBranchBlock(
  segment: Command,
  cwd: string,
  head: string,
  defaultBranch: string,
) {
  return isDefaultHead(head, defaultBranch)
    ? defaultHeadBlock(head, cwd, defaultBranch)
    : prCommitCountBlock(segment, cwd, head, defaultBranch)
}

function prCommitCountBlock(
  segment: Command,
  cwd: string,
  head: string,
  defaultBranch: string,
) {
  const origin = spawnSync('git', ['remote', 'get-url', 'origin'], {
    cwd,
    stdio: 'ignore',
    timeout: spawnTimeoutMs(5000),
  })
  if (origin.status !== 0) {
    return undefined
  }
  const args = segment.args
  const baseIndex = args.findIndex(arg => arg === '--base' || arg === '-B')
  const joinedBase = args.find(arg => arg.startsWith('--base='))
  const base =
    (baseIndex >= 0 ? args[baseIndex + 1] : undefined) ??
    joinedBase?.slice('--base='.length) ??
    defaultBranch
  const count = spawnSync(
    'git',
    ['rev-list', '--count', `origin/${base}..${head}`],
    { cwd, encoding: 'utf8', timeout: spawnTimeoutMs(5000) },
  )
  const commits = Number(String(count.stdout ?? '').trim())
  if (count.status !== 0 || !Number.isSafeInteger(commits) || commits !== 1) {
    return block(
      `no-pr-from-default-branch-guard: PR branch ${head} must contain exactly one commit above ${base}; saw ${count.status === 0 ? commits : 'an unresolved range'}. fix: squash the branch onto its PR base and retry.`,
    )
  }
  return undefined
}

function commandHead(
  command: Command,
  cwd: string | undefined,
): string | undefined {
  const options = ghPrCreateOptions(command)
  if (options?.headPresent) {
    return options.head ? stripOwnerPrefix(options.head) : undefined
  }
  return cwd ? currentBranch(cwd) : undefined
}

function defaultHeadBlock(head: string, cwd: string, defaultBranch: string) {
  return block(
    [
      `no-pr-from-default-branch-guard: \`gh pr create\` head is the default branch (${head}) - PR from a feature branch instead.`,
      `where: ${cwd}, default branch ${defaultBranch}.`,
      'fix: run `git switch -c <feature-branch>` and retry, or pass `--head <owner>:<feature-branch>`.',
    ].join('\n'),
  )
}

function unresolvedHeadBlock(cwd: string | undefined) {
  return block(
    [
      'no-pr-from-default-branch-guard: cannot verify the `gh pr create` source branch.',
      `where: ${cwd ?? '<unresolved working directory>'}; saw a detached, missing, or opaque head.`,
      'fix: switch to a feature branch or pass a literal `--head <owner>:<feature-branch>`.',
    ].join('\n'),
  )
}
