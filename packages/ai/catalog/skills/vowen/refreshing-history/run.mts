#!/usr/bin/env node
/*
 * Refreshing-history runner.
 *
 * Squashes the local default branch to one signed commit and delivers it
 * through a lease-pinned Git push without changing repository settings.
 * Creates worktrees inside the active repository.
 *
 * Phases match the table in SKILL.md:
 *
 * 1. Pre-flight — resolve the default branch and capture local and remote SHAs
 * 2. Freeze boundary — resolve the newest published-release anchor (if any);
 *    a repo with no boundary squashes full-root as below, a repo WITH one
 *    collapses only the tail above it (never rewriting the release commit)
 * 3. Worktree — allocate a unique checkout through worktreePathFor.
 * 4. Backup — preserve the local and remote tips before any rewrite
 * 5. Squash — full-root: `git commit`-tree -S → reset; verify count == 1, sig
 *    == G. Tail (boundary present): fresh commit on the boundary, never an
 *    amend of it
 * 6. Integrity — diff vs local orig must be empty; tail mode re-asserts the
 *    boundary itself is untouched and still reachable
 * 7. Delivery — lease-pinned push against the captured remote SHA
 * 8. Local main — align the clean local checkout to the delivered SHA
 * 9. Cleanup — shared worktree removal and safe branch deletion
 * 10. Report — new SHA, backup refs, settings status, recovery command
 *
 * Usage: node .claude/skills/refreshing-history/run.mts /path/to/<repo>
 */
import path from 'node:path'

import { getDefaultLogger } from '../_shared/scripts/runtime.mts'

import process from 'node:process'

import {
  releaseWorktreeReservation,
  worktreePathFor,
} from '../../../../../../.vowen/scripts/git/worktree.mts'

import { resolveDefaultBranch } from '../_shared/scripts/git-default-branch.mts'
import { resolveSkillRepositoryRoot } from '../_shared/scripts/repository-paths.mts'
import { isMainModule } from '../../../../../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../../../../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../../../../../.vowen/scripts/process/main/run.mts'
// Shared run/timestamp/header helpers — one owner, not a per-runner copy.
import { header, run, timestamp } from '../_shared/scripts/util.mts'
import {
  checkNotShallowClone,
  resolveFreezeBoundaryForRepo,
} from '../squashing-history/run-guards.mts'
// Shared squash engine owns the signed rewrite and tree-integrity checks.
import {
  assertBoundaryIntact,
  squashSingleCommit,
} from '../squashing-history/run.mts'

const logger = getDefaultLogger()

export { header, run, timestamp }

export interface HistoryRefreshDeliveryRequest {
  readonly args: readonly string[]
  readonly command: 'git'
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
}

export async function deliverHistoryRefresh(config: {
  readonly base: string
  readonly newHead: string
  readonly origHead: string
  readonly remoteHead: string
  readonly src: string
}): Promise<void> {
  const { base, newHead, origHead, remoteHead, src } = config
  const pushRequest = historyRefreshDeliveryRequest(src, remoteHead, base)
  logger.info(`  delivering ${newHead} to ${base} with the captured lease…`)
  await advanceRefreshSourceBranch({ base, newHead, origHead, src })
  await run(pushRequest.command, pushRequest.args, pushRequest.cwd, {
    env: pushRequest.env,
  })
  logger.success('lease-pinned squash push completed')
}

export function historyRefreshDeliveryRequest(
  sourceRoot: string,
  remoteSha: string,
  base: string,
): HistoryRefreshDeliveryRequest {
  return {
    command: 'git',
    args: [
      'push',
      `--force-with-lease=refs/heads/${base}:${remoteSha}`,
      'origin',
      base,
    ],
    cwd: sourceRoot,
    env: { SQUASH_HISTORY: '1' },
  }
}

export async function advanceRefreshSourceBranch(config: {
  readonly base: string
  readonly newHead: string
  readonly origHead: string
  readonly src: string
}): Promise<void> {
  const { base, newHead, origHead, src } = config
  const branch = (await run('git', ['symbolic-ref', '--short', 'HEAD'], src))
    .stdout
  if (branch !== base) {
    throw new Error(`local branch changed from ${base} to ${branch}`)
  }
  const currentHead = (await run('git', ['rev-parse', base], src)).stdout
  if (currentHead !== origHead) {
    throw new Error(`local ${base} changed during the history refresh`)
  }
  const sourceTree = (
    await run('git', ['rev-parse', `${origHead}^{tree}`], src)
  ).stdout
  const candidateTree = (
    await run('git', ['rev-parse', `${newHead}^{tree}`], src)
  ).stdout
  if (candidateTree !== sourceTree) {
    throw new Error('history refresh candidate differs from the source tree')
  }
  const dirty = (
    await run('git', ['status', '--porcelain', '--untracked-files=all'], src)
  ).stdout
  if (dirty !== '') {
    throw new Error('local source changed before the history refresh push')
  }
  await run('git', ['reset', '--soft', newHead], src)
  const movedHead = (await run('git', ['rev-parse', 'HEAD'], src)).stdout
  if (movedHead !== newHead) {
    throw new Error(`local ${base} did not advance to the verified candidate`)
  }
  const remaining = (
    await run('git', ['status', '--porcelain', '--untracked-files=all'], src)
  ).stdout
  if (remaining !== '') {
    throw new Error('advancing the local branch changed the source tree')
  }
}

export async function commitHistoryRefreshChanges(src: string): Promise<void> {
  const dirty = (
    await run('git', ['status', '--porcelain', '--untracked-files=all'], src)
  ).stdout
  if (dirty === '') {
    return
  }
  await run('git', ['add', '--all'], src)
  await run(
    'git',
    ['commit', '-S', '-m', 'chore: retain changes before history refresh'],
    src,
  )
  const remaining = (
    await run('git', ['status', '--porcelain', '--untracked-files=all'], src)
  ).stdout
  if (remaining !== '') {
    throw new Error(
      'Files changed during the checkpoint. Commit them before retrying the history refresh.',
    )
  }
}

export async function resolveHistoryRefreshSource(
  requested: string | undefined,
): Promise<string | undefined> {
  if (!requested) {
    logger.error('usage: node run.mts <repo-path>')
    return undefined
  }
  const src = resolveSkillRepositoryRoot(requested)
  try {
    await run('git', ['rev-parse', '--git-dir'], src)
  } catch {
    logger.error(`error: ${src} is not a git checkout`)
    return undefined
  }
  return src
}

export async function requireHistoryRefreshBranch(
  src: string,
  base: string,
): Promise<boolean> {
  const currentBranch = (
    await run('git', ['symbolic-ref', '--short', 'HEAD'], src)
  ).stdout
  if (currentBranch === base) {
    return true
  }
  logger.error(
    `error: checkout is on ${currentBranch}; switch to local ${base} before refreshing history`,
  )
  return false
}

export interface HistoryRefreshBoundaryState {
  readonly boundary?: string | undefined
  readonly boundaryCount?: string | undefined
  readonly refuseMessage?: string | undefined
}

export async function resolveHistoryRefreshBoundary(config: {
  readonly src: string
  readonly tip: string
}): Promise<HistoryRefreshBoundaryState> {
  const { src, tip } = config
  const freeze = await resolveFreezeBoundaryForRepo({ src, tip })
  if (freeze.refuseMessage !== undefined) {
    return { refuseMessage: freeze.refuseMessage }
  }
  const { boundary } = freeze
  const boundaryCount =
    boundary !== undefined
      ? (await run('git', ['rev-list', '--count', `${boundary}..${tip}`], src))
          .stdout
      : undefined
  if (boundary !== undefined) {
    header(
      'frozen release boundary',
      `${boundary} (${boundaryCount} commits past it)`,
    )
  }
  return { boundary, boundaryCount }
}

export async function main(): Promise<number> {
  const src = await resolveHistoryRefreshSource(process.argv[2])
  if (src === undefined) {
    return 2
  }

  const repoName = path.basename(src)
  const worktree = worktreePathFor(`${repoName}-squash`)
  try {
    const ts = timestamp()
    const backup = `backup-${ts}`
    const squashBranch = `chore/${path.basename(worktree)}-refresh`

    logger.info('============================================================')
    logger.info(`  refreshing-history: ${repoName}`)
    logger.info('============================================================')

    // Phase 1 — pre-flight.
    const base = await resolveDefaultBranch({ cwd: src })
    header('default branch', base)
    await run('git', ['fetch', 'origin', base], src)

    const shallowExit = await checkNotShallowClone({ base, src })
    if (shallowExit !== undefined) {
      return shallowExit
    }

    if (!(await requireHistoryRefreshBranch(src, base))) {
      return 2
    }
    await commitHistoryRefreshChanges(src)
    const origHead = (await run('git', ['rev-parse', base], src)).stdout
    const remoteHead = (await run('git', ['rev-parse', `origin/${base}`], src))
      .stdout
    const origCount = (await run('git', ['rev-list', '--count', base], src))
      .stdout
    header(`local ${base}`, `${origHead} (${origCount} commits)`)
    header(`remote ${base}`, remoteHead)

    // Freeze boundary — this runner is a SECOND full-root squash path with its
    // own force-push, so it carries the same published-release safeguard as
    // squashing-history: a repo with a resolved boundary never gets its root
    // rewritten here either. `refuseMessage` means the registry confirms a real
    // release with no safe anchor to freeze at — refuse loudly rather than
    // silently full-flattening it.
    const boundaryState = await resolveHistoryRefreshBoundary({
      src,
      tip: origHead,
    })
    if (boundaryState.refuseMessage !== undefined) {
      logger.error(`error: ${boundaryState.refuseMessage}`)
      return 2
    }
    const { boundary, boundaryCount } = boundaryState

    // Create the worktree owned by this operation.
    await run(
      'git',
      ['worktree', 'add', '-b', squashBranch, worktree, origHead],
      src,
    )

    // Remote backup ref, before any destructive rewrite.
    logger.info(
      `  preserving remote backup ref: refs/heads/${backup} -> ${remoteHead}`,
    )
    // --no-verify: the worktree has no node_modules, so the repo's git pre-push
    // hook cannot load its host runtime. A backup ref
    // carries only existing, already-validated history; nothing new to verify.
    await run(
      'git',
      ['push', '--no-verify', 'origin', `${remoteHead}:refs/heads/${backup}`],
      worktree,
    )
    if (remoteHead !== origHead) {
      await run(
        'git',
        [
          'push',
          '--no-verify',
          'origin',
          `${origHead}:refs/heads/${backup}-local`,
        ],
        worktree,
      )
    }

    // Squash + integrity run through the shared squashing-history engine.
    // sign: true asserts the %G? == 'G' that required_signatures branch
    // protection demands; a tree mismatch is a HARD process.exit(1) in the
    // engine. No boundary: full-root amend, matching the historical behavior.
    // A boundary present: a FRESH commit on it (never amend — that would
    // rewrite the published-release commit), UNLESS there are zero commits
    // past the boundary already (origHead == boundary), in which case there is
    // nothing to squash — skip straight to the refresh phase on origHead.
    const boundaryIsTip = boundary !== undefined && boundaryCount === '0'
    let newSha: string
    if (boundaryIsTip) {
      newSha = origHead
      logger.info('  local branch already ends at its frozen release boundary')
    } else {
      const result = await squashSingleCommit({
        amend: boundary === undefined,
        message:
          boundary === undefined
            ? 'chore: initial commit'
            : 'chore: consolidate unreleased history',
        origHead,
        resetTo: boundary,
        sign: true,
        worktree,
      })
      newSha = result.newHead
      logger.success(
        `squashed ${origCount} commits → 1 signed commit (${newSha})`,
      )
      logger.success(`integrity: post-squash tree == local ${base} tree`)
      if (boundary !== undefined) {
        await assertBoundaryIntact(worktree, boundary)
      }
    }

    const newHead = (await run('git', ['rev-parse', 'HEAD'], worktree)).stdout
    const sourceTree = (
      await run('git', ['rev-parse', `${origHead}^{tree}`], src)
    ).stdout
    const rewrittenTree = (
      await run('git', ['rev-parse', `${newHead}^{tree}`], worktree)
    ).stdout
    if (rewrittenTree !== sourceTree) {
      throw new Error('squash changed the local source tree')
    }
    const signature = (
      await run('git', ['show', '-s', '--format=%G?', newHead], worktree)
    ).stdout
    if (signature !== 'G') {
      throw new Error(`squash signature is ${signature}; expected G`)
    }

    await deliverHistoryRefresh({
      base,
      newHead,
      origHead,
      remoteHead,
      src,
    })
    await run('git', ['fetch', 'origin', base], src)
    const confirmedRemote = (
      await run('git', ['rev-parse', `origin/${base}`], src)
    ).stdout
    if (confirmedRemote !== newHead) {
      throw new Error(
        `remote ${base} is ${confirmedRemote}; expected delivered ${newHead}`,
      )
    }
    const confirmedLocal = (await run('git', ['rev-parse', base], src)).stdout
    if (confirmedLocal !== newHead) {
      throw new Error(
        `local ${base} is ${confirmedLocal}; expected delivered ${newHead}`,
      )
    }

    // Cleanup uses shared containment checks. Failure keeps the candidate and
    // does not undo a confirmed delivery.
    await run(
      'pnpm',
      ['run', 'worktree:discard-reviewed', worktree, '--fix'],
      src,
      {
        allowFailure: true,
        env: { PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: 'false' },
      },
    )
    await run('git', ['branch', '-d', squashBranch], src, {
      allowFailure: true,
    })

    // Report.
    logger.log('')
    logger.success(`${repoName} refreshed`)
    logger.info(`    new ${base}:   ${newHead}`)
    logger.info(`    backup ref: refs/heads/${backup} -> ${remoteHead}`)
    if (remoteHead !== origHead) {
      logger.info(`    local backup: refs/heads/${backup}-local -> ${origHead}`)
    }
    logger.info(
      `    recover:    git fetch origin ${backup} && git push --force origin FETCH_HEAD:${base}`,
    )
    return 0
  } finally {
    releaseWorktreeReservation(worktree)
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'squashes eligible history into a signed commit while preserving published source commits',
  help: 'Usage: pnpm run git:history:squash <repo-path> [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
