import crypto from 'node:crypto'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { acquireAdminPushLock } from '../../../github/admin/push/lock.mts'
import { commitPaths } from '../../staged-commit.mts'
import { isGitObjectId } from '../../object-id.mts'
import { captureDeliveryCandidate, deliveryGit } from '../candidate.mts'
import {
  readDeliveryDefaultSha,
  resolveDeliveryPrRoute,
} from '../../../github/pr/run.mts'
import { isDeliveryAncestor, publishDelivery } from '../publish.mts'
import { readDeliveryRecord, writeDeliveryRecord } from '../state.mts'
import type { DeliveryRecord } from '../state.mts'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { createWorktreeCommand } from '../../../worktree/command.mts'
import { inspectLandedWorktree } from '../../../worktree/landed.mts'

const DELIVERY_ANCESTRY_BUDGET_MS = 15_000

export interface DeliveryRunConfig {
  repoRoot: string
  message?: string | undefined
  paths: readonly string[]
  resumeId?: string | undefined
  prNumber?: number | undefined
  targetRepo?: string | undefined
  forcePr?: boolean | undefined
}

export function validateDeliveryId(id: string): void {
  // Delivery IDs are UUIDs; separators and traversal cannot enter the lock filename.
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(id)) {
    throw new Error(
      'Invalid delivery ID. Where: --resume. Saw: non-UUID; wanted the saved delivery ID. Fix: use the ID from git:commit.',
    )
  }
}

export function validateDeliveryMessage(message: string): void {
  // Require a lowercase Conventional Commit subject with an optional scope and breaking marker.
  if (
    !/^[a-z]+(?:\([a-z0-9][a-z0-9./-]*\))?!?: [^\r\n]+$/u.test(message) ||
    message.trim() !== message
  ) {
    throw new Error(
      'Invalid delivery message. Where: --message. Saw: invalid subject; wanted type(scope): description. Fix: supply a Conventional Commit subject.',
    )
  }
}

export function readDeliveryIdentity(
  root: string,
  record: DeliveryRecord,
): { sha: string; tree: string } | undefined {
  const fields = deliveryGit(root, [
    'log',
    '-1',
    '--format=%H%x00%T%x00%P%x00%B',
    'HEAD',
  ]).split('\0')
  const { 0: sha, 1: tree, 2: parent, 3: message } = fields
  if (
    isGitObjectId(sha) &&
    isGitObjectId(tree) &&
    tree === record.candidate &&
    parent === record.initialHead &&
    message?.trimEnd() === record.message
  ) {
    return { sha, tree }
  }
  return undefined
}

async function createDeliveryRecord(
  config: DeliveryRunConfig,
  root: string,
  commonDir: string,
  id: string,
): Promise<DeliveryRecord> {
  const opts = { __proto__: null, ...config } as typeof config
  validateDeliveryMessage(opts.message ?? '')
  const sourceBranch = deliveryGit(root, ['branch', '--show-current']).trim()
  const route = await resolveDeliveryPrRoute({
    cwd: root,
    sourceBranch,
    targetRepo: opts.targetRepo,
    prNumber: opts.prNumber,
    forcePr: opts.forcePr,
  })
  if (
    route.route === 'blocked' ||
    !sourceBranch ||
    sourceBranch === route.defaultBranch
  ) {
    throw new Error(
      'Delivery requires a writable topic branch. Where: source branch. Saw: no authorized topic route. Fix: use a scoped worktree branch with push access.',
    )
  }
  const candidate = captureDeliveryCandidate(root, opts.paths)
  if (route.route === 'admin') {
    const targetRef = `refs/heads/${route.defaultBranch}`
    const targetSha = deliveryGit(root, [
      'rev-parse',
      '--verify',
      `${targetRef}^{commit}`,
    ]).trim()
    if (!isGitObjectId(targetSha)) {
      throw new Error(
        'Delivery target is unavailable. Where: local default branch. Saw an invalid commit ID; wanted a frozen target revision. Fix: refresh the default branch and retry.',
      )
    }
    if (!isDeliveryAncestor(root, candidate.head, targetSha)) {
      const deadline = Date.now() + DELIVERY_ANCESTRY_BUDGET_MS
      const landed = await inspectLandedWorktree({
        deadline,
        head: candidate.head,
        repoRoot: root,
        run: createWorktreeCommand(deadline),
        targetRef: targetSha,
      })
      if (landed !== 'landed') {
        throw new Error(
          'Source has unselected commits. Where: source history. Saw: unlanded or unverified ancestors; wanted a branch based on landed history. Fix: land the earlier work separately or refresh the default branch.',
        )
      }
    }
  }
  if (route.pr && route.pr.headSha !== candidate.head) {
    throw new Error(
      'PR head differs from the source parent. Fix: reconcile the existing PR branch before delivery.',
    )
  }
  if (route.route === 'pr' && !route.pr) {
    const targetSha = await readDeliveryDefaultSha({ route })
    deliveryGit(root, [
      'fetch',
      '--no-tags',
      '--no-write-fetch-head',
      `https://github.com/${route.repo}.git`,
      targetSha,
    ])
    if (!isDeliveryAncestor(root, candidate.head, targetSha)) {
      throw new Error(
        'Source has unselected commits. Where: new PR history. Saw: source parent outside the target default history; wanted only the selected change. Fix: land earlier work separately or start from the target default branch.',
      )
    }
  }
  return {
    id,
    repoRoot: root,
    commonDir,
    message: opts.message!,
    paths: candidate.paths,
    initialHead: candidate.head,
    candidate: candidate.tree,
    route,
    phase: 'captured',
    timings: {},
    verification: 'unknown',
    cleanup: 'pending',
    delivered: false,
  }
}

export async function commitDelivery(
  record: DeliveryRecord,
  root: string,
): Promise<void> {
  const current = deliveryGit(root, ['rev-parse', 'HEAD']).trim()
  if (!record.committedSha && current !== record.initialHead) {
    const recovered = readDeliveryIdentity(root, record)
    if (!recovered) {
      throw new Error(
        'Source changed after capture. Fix: inspect the source commit and start a new delivery for changed content.',
      )
    }
    record.committedSha = recovered.sha
    record.committedTree = recovered.tree
    writeDeliveryRecord(record)
  }
  if (!record.committedSha) {
    record.phase = 'commit'
    writeDeliveryRecord(record)
    const captured = record
    const commit = await commitPaths(root, {
      paths: captured.paths,
      message: captured.message,
      verifyCandidate() {
        const candidate = captureDeliveryCandidate(root, captured.paths)
        if (
          candidate.head !== captured.initialHead ||
          candidate.tree !== captured.candidate
        ) {
          throw new Error(
            'Delivery candidate changed. Fix: review the changed files and start a new delivery.',
          )
        }
      },
    })
    record.timings['commit'] = commit.durationMs
    for (const [phase, duration] of Object.entries(commit.timings)) {
      record.timings[`commit:${phase}`] = duration
    }
    record.committedSha = commit.committedSha
    record.committedTree = commit.committedTree
    writeDeliveryRecord(record)
    if (!commit.committed || !commit.committedSha || !commit.committedTree) {
      throw new Error(
        commit.reason ??
          'Commit identity is unresolved. Fix: resume to reconcile the commit before retrying.',
      )
    }
  }
  if (
    record.committedTree !== record.candidate ||
    deliveryGit(root, ['rev-parse', 'HEAD']).trim() !== record.committedSha ||
    !readDeliveryIdentity(root, record)
  ) {
    throw new Error(
      'Delivery commit differs from the candidate. Fix: review the saved commit before starting a new delivery.',
    )
  }
  deliveryGit(root, ['verify-commit', record.committedSha])
}

export async function runDelivery(
  config: DeliveryRunConfig,
): Promise<DeliveryRecord> {
  const opts = { __proto__: null, ...config } as typeof config
  const started = performance.now()
  const root = realpathSync(
    deliveryGit(opts.repoRoot, ['rev-parse', '--show-toplevel']).trim(),
  )
  const commonDir = realpathSync(
    deliveryGit(root, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ]).trim(),
  )
  const id = opts.resumeId ?? crypto.randomUUID()
  validateDeliveryId(id)
  const lock = acquireAdminPushLock(
    path.join(commonDir, `keel-delivery-${id}.lock`),
  )
  let record: DeliveryRecord | undefined
  try {
    record = opts.resumeId
      ? readDeliveryRecord(id)
      : await createDeliveryRecord(config, root, commonDir, id)
    if (record.repoRoot !== root || record.commonDir !== commonDir) {
      throw new Error(
        'Delivery belongs to a different checkout. Fix: resume from the recorded repository path.',
      )
    }
    if (record.delivered && record.protectionsRestored !== false) {
      return record
    }
    record.error = undefined
    writeDeliveryRecord(record)
    const sourceBranch = deliveryGit(root, ['branch', '--show-current']).trim()
    if (sourceBranch !== record.route.sourceBranch) {
      throw new Error(
        'Delivery source branch changed. Fix: resume in the recorded source worktree.',
      )
    }
    await commitDelivery(record, root)
    record.phase = record.route.route === 'admin' ? 'land' : 'verify'
    writeDeliveryRecord(record)
    await publishDelivery(record)
    record.phase =
      record.route.route === 'admin' ? 'pushed-to-main' : 'pr-delivered'
    return record
  } catch (error) {
    if (!record) {
      throw error
    }
    record.error = errorMessage(error)
    record.phase = record.delivered ? 'recovery-required' : 'failed'
    return record
  } finally {
    try {
      if (record) {
        record.timings['lastAttempt'] = performance.now() - started
        writeDeliveryRecord(record)
      }
    } finally {
      lock.release()
    }
  }
}
