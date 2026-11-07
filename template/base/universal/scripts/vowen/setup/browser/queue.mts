import { mkdir, rename } from 'node:fs/promises'
import { safeDelete } from '@fleet/lib-stable/fs/safe'
import {
  BROWSER_BRIDGE_PENDING_ACTIVE,
  BROWSER_BRIDGE_PENDING_ROOT,
} from '../../paths/setup/browser/update.mts'
import { BROWSER_BRIDGE_LOCAL_ACTIVE } from '../../paths/ai/browser/bridge/runtime.mts'
import { assertPrivateDirectory } from './manifest.mts'
import {
  browserBridgeArtifactReceiptDigest,
  readBrowserBridgePendingUpdate,
  verifyBrowserBridgePendingArtifact,
  writeBrowserBridgePendingUpdate,
} from './pending.mts'
import type { BrowserBridgePendingUpdate } from './pending.mts'

export async function reusableBrowserBridgePendingUpdate(
  sourceFingerprint: string,
): Promise<BrowserBridgePendingUpdate | undefined> {
  const pending = await readBrowserBridgePendingUpdate()
  if (!pending) {
    return undefined
  }
  if (pending.phase !== 'queued') {
    return pending
  }
  if (pending.sourceFingerprint !== sourceFingerprint) {
    return undefined
  }
  await verifyBrowserBridgePendingArtifact(pending)
  return pending
}

export async function queueBrowserBridgeArtifact(
  staged: string,
  sourceFingerprint: string,
  targetFingerprint: string,
  options: { bootstrapSourceFingerprint?: string | undefined } = {},
): Promise<BrowserBridgePendingUpdate> {
  const { bootstrapSourceFingerprint } = options
  const pending = await readBrowserBridgePendingUpdate()
  if (pending && pending.phase !== 'queued') {
    throw new Error(
      'Browser update is unresolved. Where: maintenance journal. Saw an active transaction; wanted a queued candidate. Fix: run ai:drive:doctor before staging another update.',
    )
  }
  const targetReceiptDigest = await browserBridgeArtifactReceiptDigest(staged)
  if (!targetReceiptDigest) {
    throw new Error('Browser update receipt is missing.')
  }
  await mkdir(BROWSER_BRIDGE_PENDING_ROOT, { recursive: true, mode: 0o700 })
  await assertPrivateDirectory(BROWSER_BRIDGE_PENDING_ROOT)
  if (pending) {
    await writeBrowserBridgePendingUpdate(undefined)
    await safeDelete(BROWSER_BRIDGE_PENDING_ACTIVE)
  } else {
    // An interrupted queue write owns only this fixed, uncommitted staging path.
    await safeDelete(BROWSER_BRIDGE_PENDING_ACTIVE)
  }
  await rename(staged, BROWSER_BRIDGE_PENDING_ACTIVE)
  const record: BrowserBridgePendingUpdate = {
    version: 1,
    phase: bootstrapSourceFingerprint ? 'bootstrap' : 'queued',
    sourceFingerprint,
    targetFingerprint,
    targetReceiptDigest,
    ...(bootstrapSourceFingerprint ? { bootstrapSourceFingerprint } : {}),
    priorReceiptDigest: await browserBridgeArtifactReceiptDigest(
      BROWSER_BRIDGE_LOCAL_ACTIVE,
    ),
    nextAttemptAt: 0,
  }
  await verifyBrowserBridgePendingArtifact(record)
  await writeBrowserBridgePendingUpdate(record)
  return record
}
