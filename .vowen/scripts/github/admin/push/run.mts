import crypto from 'node:crypto'
import { getEnvValue } from '../../../paths/runtime.mts'
import path from 'node:path'

import { getDefaultLogger } from '../../../logger/default.mts'

import {
  deleteAdminPushRecovery,
  readAdminPushRecovery,
  writeAdminPushRecovery,
} from '../../../state/db.mts'
import { adminPushLockPath } from '../../../paths/github/admin/push/run.mts'
import { REPO_ROOT } from '../../../paths.mts'
import { acquireAdminPushLock } from './lock.mts'
import {
  patchAdminPushProperties,
  readAdminPushRepository,
  readAdminPushRepositoryAndRulesetList,
  verifyAdminPushPullRequestRule,
} from './github.mts'
import type { GhApiResponse } from './github.mts'
import {
  pushAdminBranch,
  pushRegularBranch,
  readAdminPushBranch,
  readAdminPushDestination,
  readAdminPushHead,
  readAdminPushRemoteSha,
  readAdminPushRemoteShaAsync,
  refreshAdminPushTrackingRef,
  verifyAdminPushHead,
} from './git.mts'
import type { AdminPushTrackingRefresh } from './git.mts'
import { readRepositoryAdminAccess } from '../access.mts'
import {
  AdminPushPermissionError,
  runAdminPushTransaction,
} from './transaction/run.mts'
import { resolveAdminMergeDelivery } from '../merge/github.mts'
import { recordAdminMergeFollowup } from '../merge/followup.mts'
import type { ExpectedAdminPushRepository } from './transaction/run.mts'
import { measureAdminPushPorts } from './timings.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'
import { runMain } from '../../../process/main/run.mts'
import { isJsonRequested } from '../../../process/script-meta.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { isVowenOwnerRepo } from '../../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/repos.mts'

const logger = getDefaultLogger()

async function runRegularPushFallback(config: {
  destination: ReturnType<typeof readAdminPushDestination>
  expectedRemoteSha?: string | undefined
  expectedSource?: string | undefined
  reason: string
  repoRoot: string
}) {
  const safeConfig = Object.assign(Object.create(null), config) as typeof config
  const { destination, expectedRemoteSha, expectedSource, reason, repoRoot } =
    safeConfig
  const ownerRepo = `${destination.owner}/${destination.repo}`
  logger.warn(
    `Admin push: ${reason} for ${ownerRepo}; trying a regular Git push with hooks enabled.`,
  )
  const branch = readAdminPushBranch(repoRoot)
  const sourceSha = readAdminPushHead(repoRoot)
  if (
    expectedSource !== undefined &&
    sourceSha !== expectedSource.toLowerCase()
  ) {
    throw new Error(
      `The checkout commit changed before the regular push. Where: ${repoRoot}. Saw: HEAD ${sourceSha}; wanted ${expectedSource.toLowerCase()}. Fix: inspect the new commit and retry with its captured SHA.`,
    )
  }
  const pushed = pushRegularBranch({
    branch,
    destination,
    expectedRemoteSha,
    forceWithLease: expectedRemoteSha !== undefined,
    repoRoot,
    sourceSha,
  })
  const delivered = pushed.code === 0
  const trackingRefRefresh: AdminPushTrackingRefresh = delivered
    ? await refreshAdminPushTrackingRef({
        branch,
        destination,
        repoRoot,
        sourceSha,
      })
    : { status: 'skipped', reason: 'delivery-unconfirmed' }
  return {
    __proto__: null,
    branch,
    commitDelivered: delivered ? ('delivered' as const) : ('unknown' as const),
    deliveryPath: 'regular' as const,
    ...(delivered
      ? {}
      : { error: pushed.stderr.trim() || `git push exited ${pushed.code}` }),
    protectionsRestored: true,
    recoveredPreviousOperation: false,
    sourceSha,
    trackingRefRefresh,
    timings: {},
    pushAttempts: 1,
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Delivers the checked-out signed branch to its matching origin branch and restores temporary repository properties.',
  help: [
    'Usage: pnpm run github:admin:push [--repo-root <path>] [--json]',
    '       [--expected-source <sha>] [--force-with-lease <remote-sha>]',
    '',
    'Push the current signed HEAD commit to the same branch on origin as an administrator.',
    'Custom properties remain unchanged unless the operator explicitly approves a temporary exemption.',
    'After a confirmed rejection, obtain: Allow custom-property exemption bypass.',
    'Pass that exact approval in VOWEN_CUSTOM_PROPERTY_EXEMPTION_APPROVAL for one invocation only.',
    'GitHub handles any configured workflow requirements for the push.',
    'The command restores changed properties and records incomplete recovery in the Vowen state database.',
    '',
    'Options:',
    '  --repo-root <path>  Target repository checkout (defaults to this checkout).',
    '  --json              Print a machine-readable outcome.',
    '  --expected-source <sha>  Require HEAD to match this full commit SHA under the push lock.',
    '  --force-with-lease <sha>  Permit a non-fast-forward push only while the matching remote branch still matches this full SHA; requires --expected-source.',
    '  --describe          Print this command’s purpose.',
  ].join('\n'),
  json: 'result',
}

export interface AdminPushArgv {
  expectedRemoteSha?: string | undefined
  expectedSource?: string | undefined
  json: boolean
  repoRoot: string
}

function parseFullCommitArgument(
  value: string | undefined,
  label: string,
): string {
  if (!value || !/^[a-f0-9]{40}$/iu.test(value)) {
    throw new Error(
      `Invalid ${label} commit. Where: command arguments. Saw: ${JSON.stringify(value) ?? 'missing SHA'}; wanted 40 hexadecimal characters. Fix: pass the option with the captured full commit SHA.`,
    )
  }
  return value.toLowerCase()
}

function parseRepoRootArgument(
  value: string | undefined,
  defaultRepoRoot: string,
): string {
  if (!value || value.startsWith('--')) {
    throw new Error(
      'Missing --repo-root value. Where: command arguments. Saw: no path. Fix: pass an absolute checkout path.',
    )
  }
  return path.resolve(defaultRepoRoot, value)
}

export function parseAdminPushArgv(
  argv: readonly string[],
  defaultRepoRoot: string,
): AdminPushArgv {
  let repoRoot = defaultRepoRoot
  let json = false
  let expectedSource: string | undefined
  let expectedRemoteSha: string | undefined
  let sawExpectedSource = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === '--json') {
      json = true
    } else if (arg === '--expected-source') {
      if (sawExpectedSource) {
        throw new Error('Duplicate --expected-source option.')
      }
      sawExpectedSource = true
      expectedSource = parseFullCommitArgument(
        argv[index + 1],
        'expected source',
      )
      index += 1
    } else if (arg === '--force-with-lease') {
      if (expectedRemoteSha !== undefined) {
        throw new Error('Duplicate --force-with-lease option.')
      }
      expectedRemoteSha = parseFullCommitArgument(
        argv[index + 1],
        'expected remote',
      )
      index += 1
    } else if (arg === '--repo-root') {
      repoRoot = parseRepoRootArgument(argv[index + 1], defaultRepoRoot)
      index += 1
    } else {
      throw new Error(
        `Unknown admin push option. Where: command arguments. Saw: ${JSON.stringify(arg)}. Fix: use --repo-root, --json, --expected-source, or --force-with-lease.`,
      )
    }
  }
  if (expectedRemoteSha !== undefined && expectedSource === undefined) {
    throw new Error(
      '--force-with-lease requires --expected-source so both branch tips stay pinned.',
    )
  }
  return {
    json,
    repoRoot,
    ...(expectedSource === undefined ? {} : { expectedSource }),
    ...(expectedRemoteSha === undefined ? {} : { expectedRemoteSha }),
  }
}

export async function runAdminPush(
  repoRoot: string,
  options?:
    | {
        expectedSource?: string | undefined
        expectedRemoteSha?: string | undefined
        expectedRepository?: ExpectedAdminPushRepository | undefined
      }
    | undefined,
) {
  const pushOptions = { __proto__: null, ...options }
  const {
    expectedRemoteSha: forceLeaseSha,
    expectedRepository,
    expectedSource,
  } = pushOptions
  const destination = readAdminPushDestination(repoRoot)
  const ownerRepo = `${destination.owner}/${destination.repo}`
  if (!isVowenOwnerRepo(ownerRepo)) {
    throw new Error(
      `Admin push is limited to vowen repositories. Where: ${repoRoot}. Saw: ${ownerRepo}. Fix: use the ordinary push process for this repository.`,
    )
  }
  const access = readRepositoryAdminAccess(destination)
  if (!access?.admin) {
    const reason = access ? 'not an administrator' : 'admin access is unknown'
    return runRegularPushFallback({
      destination,
      expectedRemoteSha: forceLeaseSha,
      expectedSource,
      reason,
      repoRoot,
    })
  }
  const lockPath = adminPushLockPath(destination)
  const timings: Record<string, number> = {}
  let pushAttempts = 0
  let preparedRulesetList: GhApiResponse | undefined
  const ports = measureAdminPushPorts(
    {
      acquireLock() {
        return acquireAdminPushLock(lockPath)
      },
      deleteRecovery: deleteAdminPushRecovery,
      newOperationId: crypto.randomUUID,
      patchProperties(properties) {
        patchAdminPushProperties(destination, properties)
      },
      push(config) {
        pushAttempts += 1
        return pushAdminBranch(config)
      },
      readHead() {
        return readAdminPushHead(repoRoot)
      },
      readBranch() {
        return readAdminPushBranch(repoRoot)
      },
      async prepareRepository() {
        const prepared =
          await readAdminPushRepositoryAndRulesetList(destination)
        preparedRulesetList = prepared.rulesetList
        return prepared.repository
      },
      readRemoteSha(remoteDestination, branch) {
        return readAdminPushRemoteSha(remoteDestination, branch, repoRoot)
      },
      readPreparationRemoteSha(remoteDestination, branch) {
        return readAdminPushRemoteShaAsync(remoteDestination, branch, repoRoot)
      },
      readRepository() {
        return readAdminPushRepository(destination)
      },
      verifyPullRequestProtection(repository) {
        const rulesetList = preparedRulesetList
        preparedRulesetList = undefined
        return verifyAdminPushPullRequestRule(
          {
            ...destination,
            branch: repository.branch,
          },
          { prefetchedList: rulesetList },
        )
      },
      readRecovery: readAdminPushRecovery,
      saveRecovery: writeAdminPushRecovery,
      resolveMergeDelivery(record) {
        const receipt = resolveAdminMergeDelivery(destination, record)
        return receipt.kind === 'delivered'
          ? { outcome: 'delivered', mergeSha: receipt.mergeSha }
          : receipt.kind === 'not-delivered'
            ? { outcome: 'not-delivered' }
            : { outcome: 'unknown' }
      },
      persistMergeFollowup(record, mergeSha) {
        recordAdminMergeFollowup(record, mergeSha, {
          protectionsRestored: true,
        })
      },
      verifyPushHead(sourceSha) {
        verifyAdminPushHead(repoRoot, sourceSha)
      },
    },
    timings,
  )
  let outcome
  try {
    outcome = await runAdminPushTransaction(
      {
        customPropertyExemptionApproval: getEnvValue(
          'VOWEN_CUSTOM_PROPERTY_EXEMPTION_APPROVAL',
        ),
        destination,
        expectedRemoteSha: forceLeaseSha,
        expectedRepository,
        expectedSource,
        repoRoot,
      },
      ports,
    )
  } catch (error) {
    if (!(error instanceof AdminPushPermissionError)) {
      throw error
    }
    const refreshedAccess = readRepositoryAdminAccess({
      ...destination,
      refresh: true,
    })
    if (refreshedAccess?.admin) {
      throw error
    }
    return runRegularPushFallback({
      destination,
      expectedRemoteSha: forceLeaseSha,
      expectedSource,
      reason: refreshedAccess
        ? 'administrator access was revoked'
        : 'admin access is unknown',
      repoRoot,
    })
  }
  const trackingStarted = performance.now()
  const trackingRefRefresh: AdminPushTrackingRefresh =
    outcome.commitDelivered === 'delivered'
      ? await refreshAdminPushTrackingRef({
          branch: outcome.branch,
          destination,
          repoRoot,
          sourceSha: outcome.sourceSha,
        })
      : { status: 'skipped', reason: 'delivery-unconfirmed' }
  timings['tracking'] = performance.now() - trackingStarted
  return {
    __proto__: null,
    ...outcome,
    deliveryPath: 'admin',
    trackingRefRefresh,
    timings,
    pushAttempts,
  }
}

export async function main(): Promise<{
  data: Awaited<ReturnType<typeof runAdminPush>>
  error?: string | undefined
  exitCode: number
}> {
  const argv = process.argv.slice(2)
  const json = isJsonRequested(argv)
  const parsed = parseAdminPushArgv(argv, REPO_ROOT)
  const outcome = await runAdminPush(parsed.repoRoot, {
    expectedSource: parsed.expectedSource,
    expectedRemoteSha: parsed.expectedRemoteSha,
  })
  const exitCode =
    outcome.commitDelivered === 'delivered' && outcome.protectionsRestored
      ? 0
      : 1
  if (!json) {
    logger.log(
      outcome.deliveryPath === 'regular'
        ? `Regular Git push ${outcome.commitDelivered}; settings unchanged; branch ${outcome.branch}; SHA ${outcome.sourceSha}; tracking ref ${outcome.trackingRefRefresh.status}.`
        : `Commit ${outcome.commitDelivered}; protections ${outcome.protectionsRestored ? 'restored' : 'recovery pending'}; branch ${outcome.branch}; SHA ${outcome.sourceSha}; tracking ref ${outcome.trackingRefRefresh.status}.`,
    )
  }
  return {
    data: outcome,
    ...(outcome.error === undefined ? {} : { error: outcome.error }),
    exitCode,
  }
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
