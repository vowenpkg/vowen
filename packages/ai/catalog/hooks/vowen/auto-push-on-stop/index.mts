#!/usr/bin/env node
// Stop-time push after local landing. Verified repository admins push the
// default branch without the pre-push hook, then must complete CI repair.
// Pending verification survives subsequent Stop events until its receipt clears.

import process from 'node:process'

import { spawnSync } from '../shared/child-process.mts'
import { resolveGitCheckoutFs } from '../../../../../../.vowen/scripts/git/fs-checkout.mts'
import { resolvePnpmCommand } from '../../../../../../.vowen/scripts/process/pnpm-command.mts'

import {
  currentBranch,
  gitOut,
  isDefaultBranch,
} from '../shared/git/branch.mts'
// Cross-tree shared builder (canonical home: .git-hooks/shared/). The gate
// that recognises the `wip/` namespace and this hook that writes into it must
// agree on the name, so both read the one builder.
import { durableBackupBranch } from '../../../../../../template/base/universal/.git-hooks/shared/push/durable-ref.mts'
import { defineHook, notify, runHook } from '../shared/guard.mts'
import { viewerHasPushAdmin } from '../shared/push/admin.mts'
import {
  clearPendingPush,
  readPendingPush,
  recordPendingPush,
  recordPushAttempt,
  UNKNOWN_PROTECTION_STATE,
  updatePendingPush,
} from '../shared/push/green.mts'
import type { PendingPush } from '../shared/push/green.mts'
import { spawnTimeoutMs } from '../shared/spawn-timeout.mts'

import {
  commitsAhead,
  commitsBehind,
  getProjectDir,
} from '../unpushed-main-nudge/index.mts'

/**
 * Wall budget for the push.
 *
 * Registry or transport failures leave the commits local.
 */
export const PUSH_BUDGET_MS = 120_000

/**
 * The label the durable backup ref is named for.
 *
 * `CLAUDE_SESSION_ID` when the harness supplies one, so two sessions running
 * against one checkout never write each other's backup. Without it, a single
 * shared name is still far better than no backup at all.
 */
export function sessionLabel(env: NodeJS.ProcessEnv = process.env): string {
  return env['CLAUDE_SESSION_ID'] || 'session'
}

/**
 * Whether another runner owns the push cadence right now.
 *
 * A sync wave and a history squash both commit and push on their own
 * schedule. Pushing underneath either interleaves commits into a sequence that
 * expects to control the order.
 */
export function pushIsClaimedByAnotherRunner(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(env['VOWEN_SYNC'] || env['SQUASH_HISTORY'] || env['CI'])
}

/**
 * Whether this checkout is a linked worktree rather than the primary one.
 *
 * A worktree's branch work lands through its own flow. This hook is scoped to
 * the default branch of the primary checkout.
 */
export function isLinkedWorktree(repoDir: string): boolean {
  const checkout = resolveGitCheckoutFs(repoDir)
  return Boolean(checkout && checkout.gitDirectory !== checkout.commonDirectory)
}

/**
 * Whether the branch is a clean fast-forward ahead of its upstream.
 *
 * Both halves matter. Ahead-of-origin is the work to send. Not-behind is what
 * makes the send a fast-forward, so this hook never reaches for a force push
 * and never has to reason about whose commits a force would discard.
 */
export function isFastForwardPush(config: {
  ahead: number
  behind: number
}): boolean {
  const cfg = { __proto__: null, ...config } as typeof config
  return cfg.behind === 0 && cfg.ahead > 0
}

export interface AutoPushReceipt {
  commitDelivered: 'delivered' | 'not-delivered' | 'unknown'
  error?: string | undefined
  protectionsRestored: boolean | null
}

export interface AdminPushRunResult {
  error?: unknown | undefined
  status: number | null
  stdout?: unknown | undefined
}

export function unknownAutoPushReceipt(
  error?: string | undefined,
): AutoPushReceipt {
  return {
    commitDelivered: 'unknown',
    ...(error ? { error } : {}),
    protectionsRestored: UNKNOWN_PROTECTION_STATE,
  }
}

export function isAutoPushReceiptObject(
  value: unknown,
): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function decodeAutoPushReceipt(
  value: unknown,
  source: string,
  branch: string,
): AutoPushReceipt {
  if (!isAutoPushReceiptObject(value)) {
    return unknownAutoPushReceipt()
  }
  const outcome = value['data']
  const ok = value['ok']
  if ((ok !== true && ok !== false) || !isAutoPushReceiptObject(outcome)) {
    return unknownAutoPushReceipt()
  }
  const commitDelivered = outcome['commitDelivered']
  const protectionsRestored = outcome['protectionsRestored']
  if (
    outcome['sourceSha'] !== source ||
    outcome['branch'] !== branch ||
    (commitDelivered !== 'delivered' &&
      commitDelivered !== 'not-delivered' &&
      commitDelivered !== 'unknown') ||
    typeof protectionsRestored !== 'boolean'
  ) {
    return unknownAutoPushReceipt()
  }
  if (ok === false && commitDelivered === 'delivered' && protectionsRestored) {
    return unknownAutoPushReceipt()
  }
  return {
    commitDelivered,
    ...(typeof outcome['error'] === 'string'
      ? { error: outcome['error'] }
      : {}),
    protectionsRestored,
  }
}

export function parseAdminPushRunResult(
  result: AdminPushRunResult,
  source: string,
  branch: string,
): AutoPushReceipt {
  try {
    return decodeAutoPushReceipt(
      JSON.parse(String(result.stdout)),
      source,
      branch,
    )
  } catch {
    const error = result.error
      ? String(result.error)
      : result.status !== 0
        ? `admin push exited with status ${String(result.status)}`
        : undefined
    return unknownAutoPushReceipt(error)
  }
}

export function pushToOrigin(
  repoDir: string,
  branch: string,
  source: string,
): AutoPushReceipt {
  const command = resolvePnpmCommand(
    [
      'run',
      '--silent',
      'github:admin:push',
      '--repo-root',
      repoDir,
      '--expected-source',
      source,
      '--json',
    ],
    { requireInstalled: true },
  )
  const result = spawnSync(command.command, command.args, {
    cwd: repoDir,
    timeout: spawnTimeoutMs(PUSH_BUDGET_MS),
  })
  return parseAdminPushRunResult(result, source, branch)
}

/**
 * Send the same commits to a durable backup ref when main will not take them.
 *
 * A red gate is exactly when the local pile is most exposed and least able to
 * leave the machine: every turn adds commits, and none of them exist anywhere
 * but this checkout. A `wip/` ref is the sanctioned way out — the pre-push gate
 * recognises the namespace and runs the SAFETY scans (secrets, signatures)
 * while skipping the quality gates, so the work gets off the machine without
 * putting a red tree on the branch anyone builds from.
 *
 * Force-updated on purpose: the ref is a snapshot of this session's head, not a
 * history anyone rebases onto. Nothing else writes it, because the session id
 * is in its name.
 */
export function pushDurableBackup(repoDir: string, label: string): string {
  const branch = durableBackupBranch(label)
  const result = spawnSync(
    'git',
    ['push', '--force-with-lease', 'origin', `HEAD:refs/heads/${branch}`],
    {
      cwd: repoDir,
      timeout: spawnTimeoutMs(PUSH_BUDGET_MS),
    },
  )
  return result.status === 0 ? branch : ''
}

// The push already happened, so blocking protects nothing and stalls the turn
// behind a remote round trip. The pending receipt carries it to the next stop.
function greenFollowup(pending: PendingPush) {
  if (
    pending.delivery !== 'delivered' ||
    pending.protectionsRestored !== true
  ) {
    const protectionStatus =
      pending.protectionsRestored === true
        ? 'restored'
        : pending.protectionsRestored === false
          ? 'not restored'
          : 'unconfirmed'
    return notify(
      `auto-push-on-stop: delivery for ${pending.sha} is ${pending.delivery}; protections are ${protectionStatus}. The SHA follow-up is retained. Rerun pnpm run github:admin:push to inspect delivery and recover protections before reporting the branch as pushed.`,
    )
  }
  return notify(
    `auto-push-on-stop: pushed ${pending.sha}; CI pending. Run pnpm run ci:gates --remote.`,
  )
}

export function followPendingOrNotify(
  pending: PendingPush | undefined,
  message: string,
) {
  return pending ? greenFollowup(pending) : notify(message)
}

export function pendingPushAlreadyComplete(
  pending: PendingPush | undefined,
  sha: string,
): pending is PendingPush {
  return (
    pending?.sha === sha &&
    pending.delivery === 'delivered' &&
    pending.protectionsRestored === true
  )
}

export function followPushReceipt(
  receipt: AutoPushReceipt,
  config: {
    repoDir: string
    branch: string
    ahead: number
    label: string
    sha: string
  },
) {
  const { repoDir, branch, ahead, label, sha } = config
  if (
    receipt.commitDelivered === 'not-delivered' &&
    receipt.protectionsRestored === true
  ) {
    clearPendingPush(repoDir, sha, branch)
    const backup = pushDurableBackup(repoDir, label)
    return notify(
      backup
        ? `auto-push-on-stop: ${ahead} commit(s) stayed local; backup: origin/${backup}. Run pnpm run preflight.`
        : `auto-push-on-stop: push and backup failed; ${ahead} commit(s) exist only locally. Run pnpm run preflight.`,
    )
  }
  if (receipt.commitDelivered === 'delivered' && receipt.protectionsRestored) {
    return undefined
  }
  return greenFollowup({
    branch,
    delivery: receipt.commitDelivered,
    protectionsRestored: receipt.protectionsRestored,
    sha,
    verificationPolicy: 'focused-tests',
  })
}

// A later commit already carries pending.sha forward on origin - stop
// chasing it. Fails closed (false) on any lookup error.
export function isPendingPushSuperseded(
  repoDir: string,
  pending: PendingPush,
): boolean {
  const tip = gitOut(repoDir, ['rev-parse', `origin/${pending.branch}`])
  if (!tip || tip === pending.sha) {
    return false
  }
  return (
    gitOut(repoDir, ['merge-base', '--is-ancestor', pending.sha, tip]) !==
    undefined
  )
}

function transferSupersededPendingPush(
  repoDir: string,
  pending: PendingPush,
): PendingPush | undefined {
  if (
    pending.delivery !== 'delivered' ||
    pending.protectionsRestored !== true ||
    !isPendingPushSuperseded(repoDir, pending)
  ) {
    return undefined
  }
  const tip = gitOut(repoDir, ['rev-parse', `origin/${pending.branch}`])
  if (!tip) {
    return undefined
  }
  clearPendingPush(repoDir, pending.sha, pending.branch)
  recordPendingPush(repoDir, tip, pending.branch, {
    delivery: 'delivered',
    protectionsRestored: true,
  })
  return {
    branch: pending.branch,
    delivery: 'delivered',
    protectionsRestored: true,
    sha: tip,
    verificationPolicy: pending.verificationPolicy,
  }
}

/**
 * Fetch origin's default branch and incorporate every remote-only commit.
 */
export function fetchAndReconcileOrigin(
  repoDir: string,
  branch: string,
): 'ok' | 'fetch-failed' | 'reconcile-failed' {
  const fetched = spawnSync(
    'git',
    [
      'fetch',
      '--no-tags',
      'origin',
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ],
    { cwd: repoDir, stdio: 'ignore', timeout: spawnTimeoutMs(PUSH_BUDGET_MS) },
  )
  if (fetched.error || fetched.status !== 0) {
    return 'fetch-failed'
  }
  const behind = commitsBehind(repoDir, branch)
  if (behind === 0) {
    return 'ok'
  }
  const ahead = commitsAhead(repoDir, branch)
  const args =
    ahead === 0
      ? ['merge', '--ff-only', `origin/${branch}`]
      : ['merge', '--no-edit', '-S', `origin/${branch}`]
  const merged = spawnSync('git', args, {
    cwd: repoDir,
    stdio: 'ignore',
    timeout: spawnTimeoutMs(PUSH_BUDGET_MS),
  })
  return !merged.error && merged.status === 0 ? 'ok' : 'reconcile-failed'
}

function reconcilePendingPush(
  repoDir: string,
  branch: string,
  pending: PendingPush | undefined,
) {
  const reconciliation = fetchAndReconcileOrigin(repoDir, branch)
  if (reconciliation !== 'ok') {
    return {
      __proto__: null,
      pending,
      verdict: pending
        ? greenFollowup(pending)
        : notify(
            reconciliation === 'fetch-failed'
              ? `auto-push-on-stop: could not fetch origin/${branch}; commits remain local. Restore remote access, then push again.`
              : `auto-push-on-stop: could not merge origin/${branch}; commits remain local. Resolve the merge error, then push again.`,
          ),
    }
  }
  if (pending) {
    const transferred = transferSupersededPendingPush(repoDir, pending)
    if (transferred) {
      return { __proto__: null, pending: transferred }
    }
  }
  return { __proto__: null, pending }
}

export async function check() {
  if (pushIsClaimedByAnotherRunner()) {
    return undefined
  }
  const repoDir = getProjectDir()
  let pending = readPendingPush(repoDir)
  if (pending) {
    pending = transferSupersededPendingPush(repoDir, pending) ?? pending
  }
  const branch = currentBranch(repoDir)
  if (!branch || !isDefaultBranch(repoDir, branch)) {
    return pending ? greenFollowup(pending) : undefined
  }
  if (isLinkedWorktree(repoDir)) {
    return pending ? greenFollowup(pending) : undefined
  }
  const reconciled = reconcilePendingPush(repoDir, branch, pending)
  if (reconciled.verdict) {
    return reconciled.verdict
  }
  pending = reconciled.pending
  const ahead = commitsAhead(repoDir, branch)
  const behind = commitsBehind(repoDir, branch)
  if (ahead === 0) {
    return pending ? greenFollowup(pending) : undefined
  }
  if (!isFastForwardPush({ ahead, behind })) {
    if (pending) {
      return greenFollowup(pending)
    }
    // Diverged. Main will not fast-forward, so these commits cannot leave on
    // this branch. Say so and back them up: returning silence here reads as
    // "nothing to push" while the pile grows every turn.
    const divergedBackup = pushDurableBackup(repoDir, sessionLabel())
    return notify(
      divergedBackup
        ? `auto-push-on-stop: ${ahead} local commit(s); origin is ${behind} ahead. Backup: origin/${divergedBackup}. Reconcile branches, then push.`
        : `auto-push-on-stop: ${ahead} local commit(s); origin is ${behind} ahead; backup failed. Preserve local work and reconcile branches.`,
    )
  }
  return pushAdminBranch({ repoDir, branch, ahead, pending })
}

function pushAdminBranch(config: {
  repoDir: string
  branch: string
  ahead: number
  pending: PendingPush | undefined
}) {
  const { repoDir, branch, ahead, pending } = {
    __proto__: null,
    ...config,
  } as typeof config
  if (!viewerHasPushAdmin(repoDir)) {
    return followPendingOrNotify(
      pending,
      'auto-push-on-stop: admin access is unverified; commits remain local.',
    )
  }
  const sha = gitOut(repoDir, ['rev-parse', 'HEAD'])
  if (!sha || !/^[a-f0-9]{40}$/.test(sha)) {
    return followPendingOrNotify(
      pending,
      'auto-push-on-stop: cannot identify the commit to push; commits remain local.',
    )
  }
  if (pendingPushAlreadyComplete(pending, sha)) {
    return greenFollowup(pending)
  }
  try {
    recordPushAttempt(repoDir, sha, branch)
  } catch (error) {
    return notify(
      `auto-push-on-stop: follow-up save failed; no push started. ${String(error)}`,
    )
  }
  const receipt = pushToOrigin(repoDir, branch, sha)
  try {
    updatePendingPush({
      repoDir,
      sha,
      branch,
      delivery: receipt.commitDelivered,
      protectionsRestored: receipt.protectionsRestored,
    })
  } catch (error) {
    return notify(
      `auto-push-on-stop: ${sha} ${receipt.commitDelivered}; receipt update failed. Check the recovery record. ${String(error)}`,
    )
  }
  return followPushReceipt(receipt, {
    repoDir,
    branch,
    ahead,
    label: sessionLabel(),
    sha,
  })
}

export const hook = defineHook({
  check,
  event: 'Stop',
  type: 'guard',
})

void runHook(hook, import.meta.url)
