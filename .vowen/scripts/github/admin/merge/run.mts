import path from 'node:path'

import { getDefaultLogger } from '../../../logger/default.mts'

import {
  readPassingExactCiRun,
  waitForExactCiRun,
} from '../../../ci/fix/delivery.mts'
import { readCiWorkflowPolicy } from '../../../ci/workflow-source.mts'
import { REPO_ROOT } from '../../../paths.mts'
import { adminPushLockPath } from '../../../paths/github/admin/push/run.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'
import { runMain } from '../../../process/main/run.mts'
import { isJsonRequested } from '../../../process/script-meta.mts'
import { readAdminPushDestination } from '../push/git.mts'
import { isVowenOwnerRepo } from '../../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/repos.mts'
import { acquireAdminPushLock } from '../push/lock.mts'
import type { AdminPushDestination } from '../push/git.mts'
import {
  readAdminPushRepository,
  readAdminPushRepositoryAndRulesetList,
  verifyAdminPushPullRequestRule,
} from '../push/github.mts'
import type { AdminPushRepository } from '../push/github.mts'
import {
  assertRepositoryPolicy,
  repositoryMatchesDestination,
} from '../push/transaction/run.mts'
import {
  readPullRequest,
  readVerifiedCommit,
  repositoryName,
  verifyAdmin,
} from './github.mts'
import {
  adminMergeExitCode,
  hasVerifiedSignature,
  isEligibleAdminMerge,
  parseAdminMergeArgv,
  sameMergeTuple,
} from './model.mts'
import {
  recoverAdminProtectionForDestination,
  runAdminMergeTransaction,
} from './transaction/run.mts'

const logger = getDefaultLogger()

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Verifies a signed, green pull request and squash-merges its exact head as a repository admin.',
  help: [
    'Usage: pnpm run github:admin:merge --pr <number> --expected-source <sha>',
    '       [--repo-root <path>] [--json]',
    '',
    'Options:',
    '  --pr <number>             Open pull request to merge.',
    '  --expected-source <sha>   Required full 40-character head SHA.',
    '  --repo-root <path>        Target checkout (defaults to this checkout).',
    '  --json                    Print a machine-readable outcome.',
    '  --describe                Print this command’s purpose.',
  ].join('\n'),
  json: 'result',
}

async function verifyCi(
  branch: string,
  sha: string,
  repository: string,
  policy: ReturnType<typeof readCiWorkflowPolicy>,
): Promise<number> {
  return waitForExactCiRun({
    branch,
    repo: repository,
    sha,
    policy,
  })
}

function sameDestination(
  left: AdminPushDestination,
  right: AdminPushDestination,
): boolean {
  return (
    left.host.toLowerCase() === right.host.toLowerCase() &&
    left.owner.toLowerCase() === right.owner.toLowerCase() &&
    left.repo.toLowerCase() === right.repo.toLowerCase()
  )
}

function assertRepositoryIdentity(
  repository: AdminPushRepository,
  destination: AdminPushDestination,
  repoRoot: string,
): void {
  if (!repositoryMatchesDestination(repository, destination)) {
    throw new Error(
      `GitHub repository response does not match origin's admin merge destination. Where: ${repoRoot}. Saw: ${repository.owner}/${repository.repo}. Fix: inspect origin's push URL and retry.`,
    )
  }
  if (!repository.admin) {
    throw new Error(
      `The authenticated GitHub account is not an administrator. Where: ${repository.owner}/${repository.repo}. Fix: use an admin account for the GitHub CLI and retry.`,
    )
  }
}

export async function runAdminMerge(config: {
  readonly expectedSource: string
  readonly pr: number
  readonly repoRoot: string
}) {
  const destination = readAdminPushDestination(config.repoRoot)
  const ownerRepo = `${destination.owner}/${destination.repo}`
  if (!isVowenOwnerRepo(ownerRepo)) {
    throw new Error(
      `Admin merge is limited to vowen repositories. Where: ${config.repoRoot}. Saw: ${ownerRepo}. Fix: use the normal pull request merge process for this repository.`,
    )
  }
  const lockPath = adminPushLockPath(destination)
  const repository = repositoryName(destination)

  const recoveryLock = acquireAdminPushLock(lockPath)
  try {
    const liveDestination = readAdminPushDestination(config.repoRoot)
    if (!sameDestination(destination, liveDestination)) {
      throw new Error(
        'The admin merge destination changed before recovery. Inspect origin and retry.',
      )
    }
    const current = readAdminPushRepository(liveDestination)
    assertRepositoryIdentity(current, liveDestination, config.repoRoot)
    const recovered = recoverAdminProtectionForDestination({
      destination: liveDestination,
      repoRoot: config.repoRoot,
      repository: current,
    })
    assertRepositoryPolicy(recovered)
  } finally {
    recoveryLock.release()
  }

  const baseBranch = verifyAdmin(destination)
  const initial = readPullRequest(destination, config.pr)
  const expectedPull = {
    baseBranch,
    baseRepo: repository,
    expectedSource: config.expectedSource,
    pr: config.pr,
  }
  if (!isEligibleAdminMerge(initial, expectedPull)) {
    throw new Error(
      'Pull request is not open, mergeable, and bound to the expected repository, base, and head.',
    )
  }
  if (
    !hasVerifiedSignature(
      readVerifiedCommit(destination, config.expectedSource),
      config.expectedSource,
    )
  ) {
    throw new Error(
      'GitHub has not verified the exact pull request head signature.',
    )
  }
  const ciPolicy = readCiWorkflowPolicy(
    { owner: destination.owner, repo: destination.repo },
    initial.baseSha,
  )
  const preMergeRunId = await verifyCi(
    initial.headRef,
    config.expectedSource,
    repository,
    ciPolicy,
  )

  const lock = acquireAdminPushLock(lockPath)
  try {
    const lockedDestination = readAdminPushDestination(config.repoRoot)
    if (!sameDestination(destination, lockedDestination)) {
      throw new Error(
        'The admin merge destination changed while CI was running. Inspect origin and retry.',
      )
    }
    const prepared =
      await readAdminPushRepositoryAndRulesetList(lockedDestination)
    assertRepositoryIdentity(
      prepared.repository,
      lockedDestination,
      config.repoRoot,
    )
    if (prepared.repository.branch !== baseBranch) {
      throw new Error(
        `The default branch changed while CI was running. Saw: ${prepared.repository.branch}; wanted ${baseBranch}.`,
      )
    }
    const recoveredRepository = recoverAdminProtectionForDestination({
      destination: lockedDestination,
      repoRoot: config.repoRoot,
      repository: prepared.repository,
    })
    const needsReview = assertRepositoryPolicy(recoveredRepository)
    await verifyAdminPushPullRequestRule(
      { ...lockedDestination, branch: baseBranch },
      { prefetchedList: prepared.rulesetList },
    )
    const beforeMerge = readPullRequest(lockedDestination, config.pr)
    if (
      !isEligibleAdminMerge(beforeMerge, expectedPull) ||
      !sameMergeTuple(initial, beforeMerge)
    ) {
      throw new Error('Pull request head or base changed while CI was running.')
    }
    await readPassingExactCiRun({
      branch: beforeMerge.headRef,
      policy: ciPolicy,
      repo: repository,
      sha: config.expectedSource,
    })

    return runAdminMergeTransaction({
      baseBranch,
      beforeMerge,
      destination: lockedDestination,
      expectedSource: config.expectedSource,
      needsReview,
      preMergeRunId,
      repoRoot: config.repoRoot,
      repository: recoveredRepository,
    })
  } finally {
    lock.release()
  }
}

export async function main(): Promise<{
  readonly data: Awaited<ReturnType<typeof runAdminMerge>>
  readonly exitCode: number
}> {
  const argv = process.argv.slice(2)
  const json = isJsonRequested(argv)
  const parsed = parseAdminMergeArgv(argv, REPO_ROOT)
  const result = await runAdminMerge({
    expectedSource: parsed.expectedSource,
    pr: parsed.pr,
    repoRoot: path.resolve(REPO_ROOT, parsed.repoRoot),
  })
  if (!json) {
    if (
      result.mergeConfirmed &&
      result.postMergeCi.persisted &&
      result.protectionsRestored &&
      result.recoveryCleared
    ) {
      logger.log(
        `Merged ${result.repository}#${result.pr} at ${result.mergeCommitSha}; post-merge CI is pending. Run pnpm run ci:gates --remote to verify the exact merge commit.`,
      )
    } else {
      logger.error(
        `Admin merge incomplete for ${result.repository}#${result.pr}; ${result.mergeCommitSha ? `merge SHA ${result.mergeCommitSha}; ` : ''}${result.error ?? 'protection recovery remains pending'}`,
      )
    }
  }
  return {
    data: result,
    exitCode: adminMergeExitCode({
      mergeConfirmed: result.mergeConfirmed,
      postMergeCiPersisted: result.postMergeCi.persisted,
      protectionsRestored: result.protectionsRestored,
      recoveryCleared: result.recoveryCleared,
    }),
  }
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
