import path from 'node:path'
import {
  BROWSER_BRIDGE_LOCAL_ACTIVE,
  BROWSER_BRIDGE_LOCAL_EXTENSION,
  BROWSER_BRIDGE_LOCAL_ROOT,
} from '../../paths/ai/browser/bridge/runtime.mts'
import { browserBridgePathStat } from './manifest.mts'
import {
  browserBridgeArtifactReceiptDigest,
  readBrowserBridgePendingUpdate,
  writeBrowserBridgePendingUpdate,
} from './pending.mts'
import { retryBrowserBridgePendingUpdate } from './retry.mts'
import { verifyBrowserBridgeInstallation } from '../../ai/browser/bridge/installation.mts'
import { assertNoActiveBrowserBridgeTasks } from './activity.mts'
import {
  enableChromeBrowserBridge,
  reloadChromeBrowserBridge,
} from './chrome.mts'
import type { ChromeBrowserBridgeState } from './chrome.mts'
import { assertBrowserBridgeIdle } from './idle.mts'
import { acquireBrowserBridgeSetupLock } from './lock.mts'

export async function reloadBrowserBridgeWhenIdle(): Promise<ChromeBrowserBridgeState> {
  let release: (() => void) | undefined
  try {
    release = await acquireBrowserBridgeSetupLock(BROWSER_BRIDGE_LOCAL_ROOT, {
      retries: 0,
    })
    await assertNoActiveBrowserBridgeTasks()
    const installed = await verifyBrowserBridgeInstallation()
    if (!installed.valid) {
      return {
        available: true,
        errors: ['BUNDLE_INVALID'],
        loaded: false,
        reloaded: false,
      }
    }
    if (
      await browserBridgePathStat(
        path.join(BROWSER_BRIDGE_LOCAL_EXTENSION, 'maintenance-version.json'),
      )
    ) {
      const pending = await readBrowserBridgePendingUpdate()
      if (!pending) {
        const digest = await browserBridgeArtifactReceiptDigest(
          BROWSER_BRIDGE_LOCAL_ACTIVE,
        )
        if (!digest || !installed.fingerprint || !installed.sourceFingerprint) {
          throw new Error('BROWSER_ARTIFACT_UNVERIFIED')
        }
        await writeBrowserBridgePendingUpdate({
          version: 1,
          phase: 'queued',
          targetFingerprint: installed.fingerprint,
          sourceFingerprint: installed.sourceFingerprint,
          targetReceiptDigest: digest,
          priorReceiptDigest: digest,
          nextAttemptAt: 0,
        })
      }
      release()
      release = undefined
      const outcome = await retryBrowserBridgePendingUpdate()
      return {
        available: true,
        loaded: true,
        reloaded: outcome === 'complete',
        errors: outcome === 'complete' ? [] : ['ACTIVATION_DEFERRED'],
      }
    }
    await assertBrowserBridgeIdle(installed.sourceFingerprint)
    const reloaded = await reloadChromeBrowserBridge()
    if (reloaded.errors.includes('EXTENSION_NOT_ENABLED')) {
      return await enableChromeBrowserBridge()
    }
    return reloaded
  } catch {
    return {
      available: true,
      errors: ['ACTIVATION_DEFERRED'],
      loaded: true,
      reloaded: false,
    }
  } finally {
    release?.()
  }
}

export async function reloadDisconnectedBrowserBridgeFromProfile(): Promise<ChromeBrowserBridgeState> {
  let release: (() => void) | undefined
  try {
    release = await acquireBrowserBridgeSetupLock(BROWSER_BRIDGE_LOCAL_ROOT, {
      retries: 0,
    })
    await assertNoActiveBrowserBridgeTasks()
    const installed = await verifyBrowserBridgeInstallation()
    if (!installed.valid) {
      return {
        available: true,
        errors: ['BUNDLE_INVALID'],
        loaded: false,
        reloaded: false,
      }
    }
    const reloaded = await reloadChromeBrowserBridge()
    if (reloaded.errors.includes('EXTENSION_NOT_ENABLED')) {
      return await enableChromeBrowserBridge()
    }
    return reloaded
  } catch {
    return {
      available: true,
      errors: ['ACTIVATION_DEFERRED'],
      loaded: true,
      reloaded: false,
    }
  } finally {
    release?.()
  }
}
