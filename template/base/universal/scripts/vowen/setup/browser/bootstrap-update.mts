import crypto from 'node:crypto'
import { assertBrowserBridgeIdle, assertBrowserBridgePaused } from './idle.mts'
import { reloadChromeBrowserBridge } from './chrome.mts'
import type { BrowserBridgePendingUpdate } from './pending.mts'
import type {
  BrowserBridgeRetryDependencies,
  BrowserBridgeRetryResult,
} from './retry.mts'

export async function resumeBrowserBridgeBootstrap(
  record: BrowserBridgePendingUpdate,
  dependencies: BrowserBridgeRetryDependencies,
): Promise<BrowserBridgeRetryResult> {
  const activeDigest = await dependencies.digest(dependencies.active)
  if (activeDigest !== record.targetReceiptDigest) {
    await dependencies.verify(dependencies.staged, record.targetReceiptDigest)
    await assertBrowserBridgeIdle(record.bootstrapSourceFingerprint)
    if (await dependencies.exists(dependencies.active)) {
      if (
        (await dependencies.exists(dependencies.previous)) ||
        activeDigest !== record.priorReceiptDigest
      ) {
        return 'blocked'
      }
      await dependencies.rename(dependencies.active, dependencies.previous)
    } else if (
      record.priorReceiptDigest &&
      (await dependencies.digest(dependencies.previous)) !==
        record.priorReceiptDigest
    ) {
      return 'blocked'
    }
    await dependencies.rename(dependencies.staged, dependencies.active)
  }
  await dependencies.verify(dependencies.active, record.targetReceiptDigest)
  await dependencies.manifest()
  const status = await dependencies
    .request({
      version: 1,
      requestId: crypto.randomUUID(),
      operation: 'inspect',
    })
    .catch(() => undefined)
  if (
    status?.ok &&
    status.fingerprint === record.targetFingerprint &&
    !status.committed
  ) {
    await dependencies.remove(dependencies.previous)
    await dependencies.remove(dependencies.journal)
    return 'complete'
  }
  let disabled = false
  try {
    await (dependencies.pausedExtension ?? assertBrowserBridgePaused)()
    disabled = true
  } catch {
    disabled = false
  }
  if (disabled) {
    return 'deferred'
  }
  await assertBrowserBridgeIdle(record.bootstrapSourceFingerprint)
  await reloadChromeBrowserBridge()
  return 'deferred'
}
