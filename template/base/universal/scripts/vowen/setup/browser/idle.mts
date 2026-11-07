import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { sendBrowserBridgeRequest } from '../../ai/browser/bridge/transport.mts'
import { assertNoActiveBrowserBridgeTasks } from './activity.mts'
import { inspectChromeBrowserBridge } from './chrome.mts'

export interface BrowserBridgeIdleDependencies {
  chromeRunning: () => Promise<boolean>
  request: typeof sendBrowserBridgeRequest
  inspectExtension?: typeof inspectChromeBrowserBridge | undefined
  assertNoTasks?: typeof assertNoActiveBrowserBridgeTasks | undefined
}

export class BrowserBridgeActivationDeferredError extends Error {
  readonly code = 'BROWSER_BRIDGE_ACTIVATION_DEFERRED'

  constructor() {
    super(
      'Browser bridge activation is deferred. Where: live extension maintenance state. Saw: active or unknown browser work; wanted verified idle state. Fix: finish sign-in and resolve pending mutations, or close Chrome, then retry ai:drive:setup.',
    )
    this.name = 'BrowserBridgeActivationDeferredError'
  }
}

async function chromeIsRunning(): Promise<boolean> {
  const result = await spawn('/usr/bin/pgrep', ['-x', 'Google Chrome'], {
    stdioString: true,
    throws: false,
    timeout: 5000,
  })
  return result.code !== 1
}

function browserMaintenanceIsIdle(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const maintenance = (value as Record<string, unknown>)['maintenance']
  return (
    typeof maintenance === 'object' &&
    maintenance !== null &&
    (maintenance as Record<string, unknown>)['safe'] === true
  )
}

async function disabledBrowserExtensionIsIdle(
  dependencies: Pick<
    BrowserBridgeIdleDependencies,
    'inspectExtension' | 'assertNoTasks'
  >,
): Promise<boolean> {
  if (!dependencies.inspectExtension || !dependencies.assertNoTasks) {
    return false
  }
  const extension = await dependencies.inspectExtension().catch(() => undefined)
  if (
    extension?.available !== true ||
    extension.state !== 'DISABLED' ||
    extension.loaded !== false
  ) {
    return false
  }
  await dependencies.assertNoTasks()
  return true
}

export async function assertBrowserBridgeExtensionDisabled(
  dependencies: Pick<
    BrowserBridgeIdleDependencies,
    'inspectExtension' | 'assertNoTasks'
  > = {
    inspectExtension: inspectChromeBrowserBridge,
    assertNoTasks: assertNoActiveBrowserBridgeTasks,
  },
): Promise<void> {
  if (!(await disabledBrowserExtensionIsIdle(dependencies))) {
    throw new BrowserBridgeActivationDeferredError()
  }
}

export async function assertBrowserBridgePaused(
  dependencies: {
    chromeRunning: () => Promise<boolean>
    assertNoTasks: () => Promise<void>
    inspectExtension?: typeof inspectChromeBrowserBridge | undefined
  } = {
    chromeRunning: chromeIsRunning,
    inspectExtension: inspectChromeBrowserBridge,
    assertNoTasks: assertNoActiveBrowserBridgeTasks,
  },
): Promise<void> {
  await dependencies.assertNoTasks()
  if (!(await dependencies.chromeRunning())) {
    return
  }
  if (await disabledBrowserExtensionIsIdle(dependencies)) {
    return
  }
  throw new BrowserBridgeActivationDeferredError()
}

export async function assertBrowserBridgeIdle(
  sourceFingerprint: string | undefined,
  dependencies: BrowserBridgeIdleDependencies = {
    chromeRunning: chromeIsRunning,
    request: sendBrowserBridgeRequest,
    inspectExtension: inspectChromeBrowserBridge,
    assertNoTasks: assertNoActiveBrowserBridgeTasks,
  },
): Promise<void> {
  if (!(await dependencies.chromeRunning())) {
    return
  }
  let safe = false
  if (sourceFingerprint) {
    try {
      const status = await dependencies.request({
        operation: 'browser.status',
        sourceFingerprint,
        timeoutMs: 1000,
      })
      const ids = status.result?.['browserIds']
      if (
        status.ok &&
        Array.isArray(ids) &&
        ids.length === 1 &&
        typeof ids[0] === 'string'
      ) {
        const readiness = await dependencies.request({
          operation: 'browser.readiness',
          payload: { browserId: ids[0] },
          sourceFingerprint,
          timeoutMs: 1000,
        })
        const value = readiness.result?.['readiness']
        safe = readiness.ok && browserMaintenanceIsIdle(value)
      }
    } catch {
      safe = false
    }
  }
  if (!safe) {
    if (await disabledBrowserExtensionIsIdle(dependencies)) {
      return
    }
    throw new BrowserBridgeActivationDeferredError()
  }
}
