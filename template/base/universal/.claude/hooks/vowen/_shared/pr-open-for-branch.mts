/*
 * @file Whether a push's destination branch already has an OPEN pull request
 *   with that exact head - the "you're just updating your own already-open
 *   PR" signal `no-force-push-guard` and `no-non-keel-push-guard` use to
 *   skip their typed-phrase requirement. Fork-based PRs are first-class:
 *   the push remote resolves to its own owner/repo, and the lookup tries
 *   both the bare-branch and `owner:branch` head spellings.
 *
 *   Additive only: a failed or ambiguous check here NEVER widens permission.
 *   It answers false (no confirmed open PR), and the caller falls back to
 *   its existing, stricter behavior - the typed bypass phrase still works
 *   exactly as before. A force-push or a non-keel push that is genuinely
 *   updating an open PR you already have out there is not the operation
 *   these guards exist to slow down; a stray push to the wrong branch or
 *   repo, where no open PR confirms intent, still is.
 */

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { originOwnerRepo, ownerRepoFromRemoteUrl } from './vowen-repos.mts'
import { currentBranch, gitOut } from './git-branch.mts'
import {
  isPushInvocation,
  pushRemote,
  resolvedPushDestinations,
} from './push-refspec.mts'
import { commandsFor } from './shell-command.mts'
import { spawnTimeoutMs } from './spawn-timeout.mts'

/**
 * `owner/repo` of `dir`'s named remote, or undefined when unresolvable.
 */
export function remoteOwnerRepo(
  dir: string,
  remoteName: string,
): string | undefined {
  const url = gitOut(dir, ['remote', 'get-url', remoteName])
  return url ? ownerRepoFromRemoteUrl(url) : undefined
}

function hasOpenPrHead(ownerRepo: string, head: string): boolean {
  try {
    const r = spawnSync(
      'gh',
      [
        'pr',
        'list',
        '--repo',
        ownerRepo,
        '--head',
        head,
        '--state',
        'open',
        '--json',
        'number',
        '--limit',
        '1',
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: spawnTimeoutMs(5000),
      },
    )
    if (r.status !== 0) {
      return false
    }
    const stdout = String(r.stdout ?? '').trim()
    if (!stdout) {
      return false
    }
    const parsed: unknown = JSON.parse(stdout)
    return Array.isArray(parsed) && parsed.length > 0
    /* c8 ignore start - defensive only: gh/JSON.parse failures fall open to false */
  } catch {
    return false
  }
  /* c8 ignore stop */
}

/**
 * True when `ownerRepo` has an OPEN PR with head `branch` or, for a
 * different `headOwner`, `headOwner:branch`. Failures answer false.
 */
export function branchHasOpenPr(
  ownerRepo: string | undefined,
  branch: string | undefined,
  options?: { headOwner?: string | undefined } | undefined,
): boolean {
  const opts = { __proto__: null, ...options } as typeof options
  const headOwner = opts?.headOwner
  if (!ownerRepo || !branch) {
    return false
  }
  if (hasOpenPrHead(ownerRepo, branch)) {
    return true
  }
  const forkHead =
    headOwner && headOwner !== ownerRepo.split('/')[0]
      ? `${headOwner}:${branch}`
      : undefined
  return forkHead ? hasOpenPrHead(ownerRepo, forkHead) : false
}

/**
 * The push's remote, written branches, and the owner/repo of both the push
 * remote and origin. The PR for a fork-based push lives on the base repo.
 */
export function pushPrTargets(
  command: string,
  dir: string,
): {
  branches: string[]
  pushOwnerRepo: string | undefined
  baseOwnerRepo: string | undefined
} {
  const invocation = commandsFor(command, 'git').find(candidate =>
    isPushInvocation(candidate.args),
  )
  if (!invocation) {
    return {
      branches: [],
      pushOwnerRepo: undefined,
      baseOwnerRepo: undefined,
    }
  }
  const pushArgs = invocation.args.slice(invocation.args.indexOf('push') + 1)
  let branchRead = false
  let branchValue: string | undefined
  function readBranch(): string | undefined {
    if (!branchRead) {
      branchRead = true
      branchValue = currentBranch(dir)
    }
    return branchValue
  }
  let remoteName = pushRemote(pushArgs)
  if (!remoteName) {
    const branch = readBranch()
    remoteName = branch
      ? gitOut(dir, ['config', `branch.${branch}.remote`])
      : undefined
  }
  remoteName ??= 'origin'
  const pushOwnerRepo = remoteOwnerRepo(dir, remoteName)
  const baseOwnerRepo =
    remoteName === 'origin'
      ? pushOwnerRepo
      : (originOwnerRepo(dir) ?? pushOwnerRepo)
  return {
    branches: resolvedPushDestinations(command, dir, readBranch),
    pushOwnerRepo,
    baseOwnerRepo,
  }
}
