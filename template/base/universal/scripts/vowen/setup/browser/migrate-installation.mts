import crypto from 'node:crypto'
import { mkdtemp, rename } from 'node:fs/promises'
import path from 'node:path'

import { verifyBrowserBridgeArtifact } from '../../ai/browser/bridge/installation.mts'
import { requestBrowserMaintenance } from '../../ai/browser/bridge/maintenance/client.mts'
import type {
  BrowserMaintenanceRequest,
  BrowserMaintenanceResponse,
} from '../../ai/browser/bridge/maintenance/protocol.mts'
import {
  BROWSER_BRIDGE_LOCAL_ACTIVE,
  BROWSER_BRIDGE_LOCAL_ROOT,
  BROWSER_BRIDGE_RUNTIME_DIR,
} from '../../paths/ai/browser/bridge/runtime.mts'
import {
  BROWSER_BRIDGE_PENDING_ACTIVE,
  BROWSER_BRIDGE_PENDING_ROOT,
} from '../../paths/setup/browser/update.mts'
import { assertNoActiveBrowserBridgeTasks } from './activity.mts'
import { acquireBrowserBridgeSetupLock } from './lock.mts'
import { browserBridgePathStat } from './manifest.mts'
import {
  browserBridgeArtifactReceiptDigest,
  readBrowserBridgePendingUpdate,
  verifyBrowserBridgeUpdateArtifact,
} from './pending.mts'
import type { BrowserBridgePendingUpdate } from './pending.mts'
import { verifyBrowserBridgeArchiveArtifact } from './archive-artifact.mts'

export interface BrowserBridgeMigrationDependencies {
  read: () => Promise<BrowserBridgePendingUpdate | undefined>
  canonicalExists: () => Promise<boolean>
  digest: () => Promise<string | undefined>
  verifyPrior: (digest: string) => Promise<string | undefined>
  verifyTarget: (digest: string) => Promise<void>
  noTasks: () => Promise<void>
  request: (
    request: BrowserMaintenanceRequest,
  ) => Promise<BrowserMaintenanceResponse>
  archive: () => Promise<string>
  lock: () => Promise<() => void>
}

function browserBridgeMigrationDependencies(): BrowserBridgeMigrationDependencies {
  const legacyRoot = path.join(BROWSER_BRIDGE_RUNTIME_DIR, 'installed')
  const legacyActive = path.join(legacyRoot, 'active')
  return {
    read: readBrowserBridgePendingUpdate,
    canonicalExists: async () =>
      Boolean(await browserBridgePathStat(BROWSER_BRIDGE_LOCAL_ACTIVE)),
    digest: () => browserBridgeArtifactReceiptDigest(legacyActive),
    verifyPrior: async digest => {
      await verifyBrowserBridgeUpdateArtifact(legacyActive, digest)
      const artifact = await verifyBrowserBridgeArtifact({
        app: path.join(legacyActive, 'Keel Browser Bridge.app'),
        extensionPath: path.join(legacyActive, 'extension'),
        receipt: path.join(legacyActive, 'bridge-build.json'),
      })
      return artifact.valid ? artifact.fingerprint : undefined
    },
    verifyTarget: digest =>
      verifyBrowserBridgeArchiveArtifact(BROWSER_BRIDGE_PENDING_ACTIVE, digest),
    noTasks: assertNoActiveBrowserBridgeTasks,
    request: requestBrowserMaintenance,
    archive: async () => {
      const destination = await mkdtemp(
        path.join(BROWSER_BRIDGE_RUNTIME_DIR, 'migration-recovery-'),
      )
      await rename(
        BROWSER_BRIDGE_PENDING_ROOT,
        path.join(destination, 'pending'),
      )
      return destination
    },
    lock: async () => {
      const releaseCanonical = await acquireBrowserBridgeSetupLock(
        BROWSER_BRIDGE_LOCAL_ROOT,
        { retries: 0 },
      )
      try {
        const releaseLegacy = await acquireBrowserBridgeSetupLock(legacyRoot, {
          retries: 0,
        })
        return () => {
          releaseLegacy()
          releaseCanonical()
        }
      } catch (error) {
        releaseCanonical()
        throw error
      }
    },
  }
}

export async function repairBrowserBridgePathMigration(
  overrides?: BrowserBridgeMigrationDependencies,
): Promise<string | undefined> {
  const dependencies = overrides ?? browserBridgeMigrationDependencies()
  const candidate = await dependencies.read()
  if (
    candidate?.phase !== 'blocked' ||
    candidate.lastFailureCode !== 'AMBIGUOUS_ACTIVATION'
  )
    return undefined
  const release = await dependencies.lock()
  try {
    const record = await dependencies.read()
    if (
      !record ||
      record.phase !== 'blocked' ||
      record.lastFailureCode !== 'AMBIGUOUS_ACTIVATION' ||
      !record.lease ||
      !record.priorReceiptDigest ||
      (await dependencies.canonicalExists())
    ) {
      return undefined
    }
    if ((await dependencies.digest()) !== record.priorReceiptDigest)
      return undefined
    const fingerprint = await dependencies.verifyPrior(
      record.priorReceiptDigest,
    )
    if (!fingerprint) return undefined
    await dependencies.verifyTarget(record.targetReceiptDigest)
    await dependencies.noTasks()
    const status = await dependencies.request({
      version: 1,
      requestId: crypto.randomUUID(),
      operation: 'inspect',
    })
    if (
      !status.ok ||
      status.browserId !== record.lease.browserId ||
      status.fingerprint !== fingerprint
    )
      return undefined
    const alreadyRecovered = !status.committed && !status.leaseId && status.safe
    if (
      !alreadyRecovered &&
      (!status.committed || status.leaseId !== record.lease.leaseId)
    )
      return undefined
    if (
      (await dependencies.digest()) !== record.priorReceiptDigest ||
      (await dependencies.canonicalExists())
    )
      return undefined
    await dependencies.noTasks()
    if (alreadyRecovered) return await dependencies.archive()
    const recovered = await dependencies.request({
      version: 1,
      requestId: crypto.randomUUID(),
      operation: 'recover',
      ownerNonce: record.lease.ownerNonce,
      leaseId: record.lease.leaseId,
      targetFingerprint: record.targetFingerprint,
      workerGeneration: status.workerGeneration,
      verifiedFingerprint: fingerprint,
    })
    if (!recovered.ok) return undefined
    return await dependencies.archive()
  } finally {
    release()
  }
}
