import crypto from 'node:crypto'
import { rename } from 'node:fs/promises'
import { safeDelete } from '@fleet/lib-stable/fs/safe'
import {
  BROWSER_BRIDGE_LOCAL_ACTIVE,
  BROWSER_BRIDGE_LOCAL_ROOT,
} from '../../paths/ai/browser/bridge/runtime.mts'
import {
  BROWSER_BRIDGE_PENDING_ACTIVE,
  BROWSER_BRIDGE_PENDING_PREVIOUS,
  BROWSER_BRIDGE_PENDING_UPDATE,
} from '../../paths/setup/browser/update.mts'
import { requestBrowserMaintenance } from '../../ai/browser/bridge/maintenance/client.mts'
import type {
  BrowserMaintenanceRequest,
  BrowserMaintenanceResponse,
} from '../../ai/browser/bridge/maintenance/protocol.mts'
import { assertNoActiveBrowserBridgeTasks } from './activity.mts'
import { acquireBrowserBridgeSetupLock } from './lock.mts'
import {
  browserBridgePathStat,
  writeBrowserBridgeLocalManifest,
} from './manifest.mts'
import {
  browserBridgeArtifactReceiptDigest,
  readBrowserBridgePendingUpdate,
  verifyBrowserBridgeUpdateArtifact,
  writeBrowserBridgePendingUpdate,
} from './pending.mts'
import type { BrowserBridgePendingUpdate } from './pending.mts'
import { resumeBrowserBridgeBootstrap } from './bootstrap-update.mts'
import { assertBrowserBridgePaused } from './idle.mts'
import { verifyBrowserBridgeInstallation } from '../../ai/browser/bridge/installation.mts'

export type BrowserBridgeRetryResult =
  | 'none'
  | 'busy'
  | 'deferred'
  | 'complete'
  | 'blocked'

export interface BrowserBridgeRetryDependencies {
  active: string
  staged: string
  previous: string
  journal: string
  lock: () => Promise<() => void>
  noTasks: () => Promise<void>
  read: () => Promise<BrowserBridgePendingUpdate | undefined>
  write: (record: BrowserBridgePendingUpdate) => Promise<void>
  digest: (root: string) => Promise<string | undefined>
  verify: (root: string, digest: string) => Promise<void>
  request: (
    request: BrowserMaintenanceRequest,
  ) => Promise<BrowserMaintenanceResponse>
  rename: (source: string, target: string) => Promise<void>
  exists: (target: string) => Promise<boolean>
  remove: (target: string) => Promise<unknown>
  manifest: () => Promise<void>
  now: () => number
  pausedExtension?: (() => Promise<void>) | undefined
  installedSourceFingerprint?: (() => Promise<string | undefined>) | undefined
}

function browserBridgeRetryDependencies(): BrowserBridgeRetryDependencies {
  return {
    active: BROWSER_BRIDGE_LOCAL_ACTIVE,
    staged: BROWSER_BRIDGE_PENDING_ACTIVE,
    previous: BROWSER_BRIDGE_PENDING_PREVIOUS,
    journal: BROWSER_BRIDGE_PENDING_UPDATE,
    lock: () =>
      acquireBrowserBridgeSetupLock(BROWSER_BRIDGE_LOCAL_ROOT, { retries: 0 }),
    noTasks: assertNoActiveBrowserBridgeTasks,
    read: readBrowserBridgePendingUpdate,
    write: writeBrowserBridgePendingUpdate,
    digest: browserBridgeArtifactReceiptDigest,
    verify: verifyBrowserBridgeUpdateArtifact,
    request: requestBrowserMaintenance,
    rename,
    exists: async target => Boolean(await browserBridgePathStat(target)),
    remove: safeDelete,
    manifest: writeBrowserBridgeLocalManifest,
    now: Date.now,
    pausedExtension: assertBrowserBridgePaused,
    installedSourceFingerprint: async () => {
      const installed = await verifyBrowserBridgeInstallation()
      return installed.valid ? installed.sourceFingerprint : undefined
    },
  }
}

async function browserMaintenanceCall(
  dependencies: BrowserBridgeRetryDependencies,
  fields: Omit<BrowserMaintenanceRequest, 'version' | 'requestId'>,
): Promise<BrowserMaintenanceResponse> {
  return await dependencies.request({
    version: 1,
    requestId: crypto.randomUUID(),
    ...fields,
  })
}

async function finishBrowserBridgeUpdate(
  record: BrowserBridgePendingUpdate,
  status: BrowserMaintenanceResponse,
  dependencies: BrowserBridgeRetryDependencies,
): Promise<BrowserBridgeRetryResult> {
  await dependencies.verify(dependencies.active, record.targetReceiptDigest)
  await dependencies.manifest()
  record.phase = 'awaiting-worker'
  await dependencies.write(record)
  if (!record.lease) {
    return 'deferred'
  }
  const fields = {
    ownerNonce: record.lease.ownerNonce,
    leaseId: record.lease.leaseId,
    targetFingerprint: record.targetFingerprint,
    workerGeneration: status.workerGeneration,
  }
  if (
    status.fingerprint !== record.targetFingerprint ||
    status.workerGeneration === record.lease.workerGeneration
  ) {
    const response = await browserMaintenanceCall(dependencies, {
      ...fields,
      operation: 'reload',
    })
    return response.ok ? 'deferred' : 'blocked'
  }
  if (status.committed) {
    const recovered = await browserMaintenanceCall(dependencies, {
      ...fields,
      operation: 'recover',
      verifiedFingerprint: record.targetFingerprint,
    })
    if (!recovered.ok) {
      return 'deferred'
    }
  }
  await dependencies.remove(dependencies.previous)
  await dependencies.remove(dependencies.staged)
  await dependencies.remove(dependencies.journal)
  return 'complete'
}

export async function resumeBrowserBridgePendingUpdate(
  record: BrowserBridgePendingUpdate,
  dependencies: BrowserBridgeRetryDependencies,
): Promise<BrowserBridgeRetryResult> {
  if (record.phase === 'blocked') {
    return 'blocked'
  }
  if (record.nextAttemptAt > dependencies.now()) {
    return 'deferred'
  }
  await dependencies.noTasks()
  if (record.phase === 'bootstrap') {
    return await resumeBrowserBridgeBootstrap(record, dependencies)
  }
  let status: BrowserMaintenanceResponse
  try {
    status = await browserMaintenanceCall(dependencies, {
      operation: 'inspect',
    })
  } catch {
    return await bootstrapQueuedBrowserBridgeUpdate(record, dependencies)
  }
  if (!status.ok) {
    return await bootstrapQueuedBrowserBridgeUpdate(record, dependencies)
  }
  if (record.lease && record.lease.browserId !== status.browserId) {
    return 'deferred'
  }
  const activeDigest = await dependencies.digest(dependencies.active)
  if (
    activeDigest === record.targetReceiptDigest &&
    record.lease &&
    (status.committed ||
      status.workerGeneration !== record.lease.workerGeneration)
  ) {
    return await finishBrowserBridgeUpdate(record, status, dependencies)
  }
  await dependencies.verify(
    activeDigest === record.targetReceiptDigest
      ? dependencies.active
      : dependencies.staged,
    record.targetReceiptDigest,
  )
  const leased = await ensureBrowserBridgeMaintenanceLease(
    record,
    dependencies,
    activeDigest,
    status,
  )
  if (!leased) {
    return 'deferred'
  }
  if (activeDigest === record.targetReceiptDigest) {
    return await finishBrowserBridgeUpdate(record, leased, dependencies)
  }
  return await replaceBrowserBridgePendingArtifact(
    record,
    dependencies,
    activeDigest,
    leased,
  )
}

async function bootstrapQueuedBrowserBridgeUpdate(
  record: BrowserBridgePendingUpdate,
  dependencies: BrowserBridgeRetryDependencies,
): Promise<BrowserBridgeRetryResult> {
  if (record.phase !== 'queued' || record.lease) {
    return 'deferred'
  }
  await (dependencies.pausedExtension ?? assertBrowserBridgePaused)()
  await dependencies.noTasks()
  const installedSourceFingerprint =
    record.bootstrapSourceFingerprint ??
    (await dependencies.installedSourceFingerprint?.())
  if (!installedSourceFingerprint) {
    return 'deferred'
  }
  const activeDigest = await dependencies.digest(dependencies.active)
  if (
    activeDigest !== record.priorReceiptDigest ||
    !activeDigest ||
    !(await dependencies.exists(dependencies.active))
  ) {
    return 'blocked'
  }
  await dependencies.verify(dependencies.active, activeDigest)
  await dependencies.verify(dependencies.staged, record.targetReceiptDigest)
  if ((await dependencies.digest(dependencies.active)) !== activeDigest) {
    return 'blocked'
  }
  if (await dependencies.exists(dependencies.previous)) {
    return 'blocked'
  }
  await (dependencies.pausedExtension ?? assertBrowserBridgePaused)()
  await dependencies.noTasks()
  if ((await dependencies.digest(dependencies.active)) !== activeDigest) {
    return 'blocked'
  }
  record.bootstrapSourceFingerprint = installedSourceFingerprint
  record.phase = 'bootstrap'
  await dependencies.write(record)
  return await resumeBrowserBridgeBootstrap(record, dependencies)
}

async function ensureBrowserBridgeMaintenanceLease(
  record: BrowserBridgePendingUpdate,
  dependencies: BrowserBridgeRetryDependencies,
  activeDigest: string | undefined,
  status: BrowserMaintenanceResponse,
): Promise<BrowserMaintenanceResponse | undefined> {
  if (record.phase === 'queued' || (!status.committed && !status.leaseId)) {
    if (!status.safe) {
      return undefined
    }
    const ownerNonce = crypto.randomUUID()
    const acquired = await browserMaintenanceCall(dependencies, {
      operation: 'acquire',
      ownerNonce,
      targetFingerprint: record.targetFingerprint,
      workerGeneration: status.workerGeneration,
      ttlMs: 60_000,
    })
    if (!acquired.ok || !acquired.leaseId) {
      return undefined
    }
    record.lease = {
      leaseId: acquired.leaseId,
      ownerNonce,
      workerGeneration: acquired.workerGeneration,
      browserId: acquired.browserId,
    }
    record.priorReceiptDigest ??= activeDigest
    record.phase = 'commit-intent'
    await dependencies.write(record)
    status = acquired
  }
  if (!record.lease || status.leaseId !== record.lease.leaseId) {
    return undefined
  }
  const leaseFields = {
    ownerNonce: record.lease.ownerNonce,
    leaseId: record.lease.leaseId,
    targetFingerprint: record.targetFingerprint,
    workerGeneration: status.workerGeneration,
  }
  if (!status.committed) {
    const committed = await browserMaintenanceCall(dependencies, {
      ...leaseFields,
      operation: 'commit',
    })
    if (!committed.ok) {
      return undefined
    }
    status = committed
  }
  return status
}

async function replaceBrowserBridgePendingArtifact(
  record: BrowserBridgePendingUpdate,
  dependencies: BrowserBridgeRetryDependencies,
  activeDigest: string | undefined,
  status: BrowserMaintenanceResponse,
): Promise<BrowserBridgeRetryResult> {
  record.phase = 'activating'
  await dependencies.write(record)
  await dependencies.noTasks()
  const previousDigest = await dependencies.digest(dependencies.previous)
  if (await dependencies.exists(dependencies.active)) {
    if (
      (await dependencies.exists(dependencies.previous)) ||
      activeDigest !== record.priorReceiptDigest
    ) {
      record.phase = 'blocked'
      record.lastFailureCode = 'AMBIGUOUS_ACTIVATION'
      await dependencies.write(record)
      return 'blocked'
    }
    await dependencies.rename(dependencies.active, dependencies.previous)
  } else if (
    record.priorReceiptDigest &&
    previousDigest !== record.priorReceiptDigest
  ) {
    record.phase = 'blocked'
    record.lastFailureCode = 'PREVIOUS_ARTIFACT_MISMATCH'
    await dependencies.write(record)
    return 'blocked'
  }
  await dependencies.rename(dependencies.staged, dependencies.active)
  return await finishBrowserBridgeUpdate(record, status, dependencies)
}

export async function retryBrowserBridgePendingUpdate(
  options: {
    force?: boolean | undefined
    overrides?: Partial<BrowserBridgeRetryDependencies> | undefined
  } = {},
): Promise<BrowserBridgeRetryResult> {
  const opts = { __proto__: null, ...options }
  const dependencies = {
    ...browserBridgeRetryDependencies(),
    ...opts.overrides,
  }
  let release: () => void
  try {
    release = await dependencies.lock()
  } catch {
    return 'busy'
  }
  try {
    const record = await dependencies.read()
    if (!record) {
      return 'none'
    }
    try {
      if (opts.force && record.nextAttemptAt > dependencies.now()) {
        record.nextAttemptAt = dependencies.now()
        await dependencies.write(record)
      }
      return await resumeBrowserBridgePendingUpdate(record, dependencies)
    } catch (error) {
      record.nextAttemptAt = dependencies.now() + 60_000
      record.lastFailureCode =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof error.code === 'string'
          ? error.code
          : 'UPDATE_RETRY_PENDING'
      await dependencies.write(record)
      return 'deferred'
    }
  } finally {
    release()
  }
}
