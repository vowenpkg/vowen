import { spawn } from '../../process/child-process.mts'
import { gitSync } from '../exec.mts'
import {
  parseAdminPushDestination,
  readAdminPushDestination,
} from '../../github/admin/push/git.mts'
import { runAdminPush } from '../../github/admin/push/run.mts'
import { listWorktrees } from '../worktree.mts'
import { isGitObjectId } from '../object-id.mts'
import {
  executeLand,
  finishLocalLand,
  planLand,
  validateLandCandidate,
} from '../../../../packages/ai/catalog/skills/vowen/managing-worktrees/lib/land.mts'
import { deliveryGit } from './candidate.mts'
import {
  ensureDeliveryPr,
  resolveDeliveryPrRoute,
} from '../../github/pr/run.mts'
import { writeDeliveryRecord } from './state.mts'
import type { DeliveryRecord } from './state.mts'

export function markDeliveryQualityPending(
  record: DeliveryRecord,
  sha: string,
): void {
  if (!isGitObjectId(sha)) {
    throw new Error(
      'Invalid follow-up revision. Fix: resolve the landed commit.',
    )
  }
  record.verification = 'unknown'
  record.qualityFollowup = {
    sha,
    status: 'awaiting-delivery',
    trigger: 'push',
    checks: ['lint', 'types', 'tests'],
  }
}

export function isDeliveryAncestor(
  root: string,
  older: string,
  newer: string,
): boolean {
  const result = gitSync(['merge-base', '--is-ancestor', older, newer], {
    cwd: root,
  })
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(
      'Delivery ancestry is unknown. Where: Git history. Saw: failed lookup; wanted an ancestry result. Fix: fetch the missing history and resume.',
    )
  }
  return result.status === 0
}

export async function publishDelivery(record: DeliveryRecord): Promise<void> {
  const { repoRoot, route, committedSha } = record
  if (!committedSha) {
    throw new Error('Delivery has no commit. Fix: resume the commit phase.')
  }
  if (route.route === 'admin') {
    // The admin transaction checks live authority and destination under its lock.
    return publishAdminDelivery(record)
  }
  const live = await resolveDeliveryPrRoute({
    cwd: repoRoot,
    sourceBranch: route.sourceBranch,
    targetRepo: route.repo,
    prNumber: route.prNumber,
    forcePr: route.route === 'pr',
  })
  if (
    live.route !== route.route ||
    live.repo !== route.repo ||
    live.headRepo !== route.headRepo ||
    live.defaultBranch !== route.defaultBranch
  ) {
    throw new Error(
      'Delivery destination changed. Where: permissions and refs. Saw: a different route; wanted the recorded route. Fix: review access and start a new delivery.',
    )
  }
  return publishPrDelivery(record)
}

export async function publishAdminDelivery(
  record: DeliveryRecord,
): Promise<void> {
  const { repoRoot, route, committedSha } = record
  if (!committedSha) {
    throw new Error('Delivery has no commit. Fix: resume the commit phase.')
  }
  const started = performance.now()
  if (route.route === 'admin') {
    const expectedDestination = parseAdminPushDestination(
      `https://github.com/${route.repo}`,
    )
    if (
      !expectedDestination ||
      route.headRepo.toLowerCase() !== route.repo.toLowerCase()
    ) {
      throw new Error(
        'Admin delivery destination is invalid. Fix: resolve the delivery route again.',
      )
    }
    const holder = listWorktrees(repoRoot).find(
      entry => entry.branch === route.defaultBranch,
    )
    if (!holder) {
      throw new Error(
        'Default checkout unavailable. Where: delivery. Saw: no default-branch checkout; wanted a checkout for admin push. Fix: restore the default checkout and resume.',
      )
    }
    if (record.landedSha) {
      if (
        !isDeliveryAncestor(
          repoRoot,
          record.landedSha,
          `refs/heads/${route.defaultBranch}`,
        )
      ) {
        const base = deliveryGit(repoRoot, [
          'rev-parse',
          `refs/heads/${route.defaultBranch}`,
        ]).trim()
        if (base !== record.preparedLandingBase) {
          throw new Error(
            'Landing base changed. Fix: review the saved candidate before resuming.',
          )
        }
        await finishLocalLand(repoRoot, route.defaultBranch, record.landedSha)
      }
    } else {
      const plan = await planLand(repoRoot, [committedSha])
      if (plan.base !== route.defaultBranch) {
        throw new Error(
          'Landing branch differs from the authorized default branch. Fix: repair origin/HEAD and resume.',
        )
      }
      record.landedSha = await executeLand(repoRoot, plan, {
        local: true,
        quality: 'deferred',
        onPrepared(candidate) {
          record.preparedLandingBase = candidate.baseSha
          record.landedSha = candidate.tip
          markDeliveryQualityPending(record, candidate.tip)
          writeDeliveryRecord(record)
        },
      })
    }
    markDeliveryQualityPending(record, record.landedSha)
    record.timings['land'] = performance.now() - started
    record.phase = 'push'
    writeDeliveryRecord(record)
    const pushStarted = performance.now()
    const result = await runAdminPush(holder.path, {
      expectedSource: record.landedSha,
      expectedRepository: {
        host: expectedDestination.host,
        owner: expectedDestination.owner,
        repo: expectedDestination.repo,
        branch: route.defaultBranch,
      },
    })
    record.timings['push'] = performance.now() - pushStarted
    recordDeliveryPushTimings(record, result.timings)
    record.delivered = result.commitDelivered === 'delivered'
    record.protectionsRestored = result.protectionsRestored
    record.pushAttempts = result.pushAttempts
    if (record.delivered && record.qualityFollowup) {
      record.qualityFollowup.status = 'pending'
    }
    writeDeliveryRecord(record)
    if (!record.delivered || !record.protectionsRestored) {
      throw new Error(
        result.error ??
          'Admin push requires recovery. Fix: resume this delivery to reconcile the push and protections.',
      )
    }
    return
  }
}

function recordDeliveryPushTimings(
  record: DeliveryRecord,
  timings: Record<string, number> | undefined,
): void {
  for (const entry of Object.entries(timings ?? {})) {
    const { 0: name, 1: duration } = entry
    record.timings[`push:${name}`] = duration
  }
}

export async function publishPrDelivery(record: DeliveryRecord): Promise<void> {
  const { repoRoot, route, committedSha } = record
  if (!committedSha) {
    throw new Error('Delivery has no commit. Fix: resume the commit phase.')
  }
  const started = performance.now()
  if (route.route !== 'pr') {
    throw new Error(
      'No writable delivery route. Fix: restore branch push access.',
    )
  }
  await validateLandCandidate(repoRoot, record.initialHead, committedSha)
  record.verification = 'passed'
  record.timings['verify'] = performance.now() - started
  const destination = readAdminPushDestination(repoRoot)
  const remoteRef = `refs/heads/${route.sourceBranch}`
  const pushStarted = performance.now()
  let remote = readDeliveryRemote(repoRoot, destination.pushUrl, remoteRef)
  if (remote !== committedSha) {
    if (remote && !isDeliveryAncestor(repoRoot, remote, record.initialHead)) {
      throw new Error(
        'PR head moved. Where: remote topic. Saw: concurrent commits; wanted the captured parent. Fix: reconcile the branch before delivery.',
      )
    }
    const sshUrl = `git@${destination.host}:${destination.owner}/${destination.repo}.git`
    const pushErrors: Error[] = []
    for (const pushUrl of [sshUrl, destination.pushUrl]) {
      try {
        const result = await spawn(
          'git',
          ['push', '--porcelain', pushUrl, `${committedSha}:${remoteRef}`],
          {
            cwd: repoRoot,
            stdio: 'pipe',
            stdioString: true,
            throws: false,
            timeout: 600_000,
          },
        )
        if (result.code === 0) {
          break
        }
        pushErrors.push(
          new Error(
            `${deliveryTransportLabel(pushUrl, sshUrl)} push failed: ${String(result.stderr ?? '').trim() || `git exit ${result.code}`}`,
          ),
        )
      } catch (error) {
        pushErrors.push(
          new Error(`${deliveryTransportLabel(pushUrl, sshUrl)} push failed`, {
            cause: error,
          }),
        )
      }
    }
    remote = readDeliveryRemote(repoRoot, destination.pushUrl, remoteRef)
    if (remote !== committedSha && pushErrors.length > 0) {
      throw new AggregateError(
        pushErrors,
        'Topic push is unconfirmed. Where: SSH and HTTPS transports. Saw: both push attempts failed. Fix: inspect the branch and resume.',
      )
    }
  }
  if (remote !== committedSha) {
    throw new Error(
      'Topic push is unconfirmed. Where: remote ref. Saw: a different commit; wanted the delivery commit. Fix: inspect the branch and resume.',
    )
  }
  record.timings['push'] = performance.now() - pushStarted
  record.phase = 'open-pr'
  writeDeliveryRecord(record)
  const pr = await ensureDeliveryPr(route, { title: record.message, body: '' })
  if (pr.headSha !== committedSha) {
    throw new Error(
      'PR head moved after push. Fix: inspect the PR before resuming.',
    )
  }
  record.route.prNumber = pr.number
  record.url = pr.url
  record.delivered = true
}

export function deliveryTransportLabel(
  pushUrl: string,
  sshUrl: string,
): 'HTTPS' | 'SSH' {
  return pushUrl === sshUrl ? 'SSH' : 'HTTPS'
}

export function readDeliveryRemote(
  root: string,
  remote: string,
  ref: string,
): string | undefined {
  const output = deliveryGit(root, ['ls-remote', '--heads', remote, ref]).trim()
  if (!output) {
    return undefined
  }
  // ls-remote separates the full object ID and exact ref with a single tab.
  const { 0: sha, 1: name } = output.split('\t')
  if (!isGitObjectId(sha) || name !== ref) {
    throw new Error(
      'Remote delivery receipt is invalid. Fix: inspect the exact remote ref before retrying.',
    )
  }
  return sha
}
