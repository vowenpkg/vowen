import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import {
  BROWSER_MAINTENANCE_MAX_FRAME_BYTES,
  BROWSER_MAINTENANCE_NATIVE_HOST,
} from '../maintenance/protocol.mts'
import { browserId } from './state.mts'
import { extensionChrome } from './chrome.mts'
import type { BrowserBridgePort, BrowserBridgeRecord } from './chrome.mts'
import {
  browserMaintenanceFingerprint,
  browserMaintenanceWorkerGeneration,
  expireBrowserMaintenanceLease,
  handleBrowserMaintenanceRequest,
  initializeBrowserMaintenanceFence,
} from './maintenance.mts'

export const BROWSER_MAINTENANCE_RECONNECT_ALARM =
  'keelBrowserMaintenanceReconnect'
const heartbeatIntervalMs = 10_000
const heartbeatTimeoutMs = 5000
const logger = getDefaultLogger()

export function browserMaintenanceReconnectDelay(attempt: number): number {
  return attempt > 6
    ? 30_000
    : Math.min(250 * 2 ** Math.min(Math.max(attempt - 1, 0), 5), 8000)
}

function postBrowserMaintenanceMessage(
  port: BrowserBridgePort,
  message: BrowserBridgeRecord,
): void {
  port.postMessage(message)
}

export function startBrowserMaintenanceConnection(): { stop(): void } {
  let stopped = false
  let port: BrowserBridgePort | undefined
  let attempt = 0
  let connecting = false
  let connectionGeneration = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined
  let heartbeatTimeout: ReturnType<typeof setTimeout> | undefined
  let heartbeatNonce: string | undefined
  let listeners:
    | {
        message: (message: BrowserBridgeRecord) => void
        disconnect: () => void
      }
    | undefined

  function disconnect(current: BrowserBridgePort): void {
    if (port !== current) {
      return
    }
    port = undefined
    connectionGeneration += 1
    connecting = false
    clearInterval(heartbeatTimer)
    heartbeatTimer = undefined
    clearTimeout(heartbeatTimeout)
    heartbeatTimeout = undefined
    heartbeatNonce = undefined
    if (listeners) {
      current.onMessage.removeListener(listeners.message)
      current.onDisconnect.removeListener(listeners.disconnect)
      listeners = undefined
    }
    try {
      current.disconnect()
    } catch {}
    scheduleReconnect()
  }

  function scheduleReconnect(): void {
    if (stopped || retryTimer !== undefined) {
      return
    }
    attempt += 1
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      void connect()
    }, browserMaintenanceReconnectDelay(attempt))
  }

  async function handleMessage(
    current: BrowserBridgePort,
    message: BrowserBridgeRecord,
  ): Promise<void> {
    if (port !== current || !isPlainObject(message)) {
      return
    }
    let size: number
    try {
      size = new TextEncoder().encode(JSON.stringify(message)).byteLength
    } catch {
      return
    }
    if (size > BROWSER_MAINTENANCE_MAX_FRAME_BYTES) {
      return
    }
    if (
      Object.keys(message).toSorted().join(',') === 'kind,nonce' &&
      message['kind'] === 'browser.maintenance.ack' &&
      message['nonce'] === heartbeatNonce
    ) {
      clearTimeout(heartbeatTimeout)
      heartbeatTimeout = undefined
      heartbeatNonce = undefined
      return
    }
    try {
      const answer = await handleBrowserMaintenanceRequest(message as never)
      if (port === current) {
        try {
          postBrowserMaintenanceMessage(
            current,
            answer as unknown as BrowserBridgeRecord,
          )
        } catch {
          disconnect(current)
        }
      }
    } catch {
      disconnect(current)
    }
  }

  async function connect(): Promise<void> {
    if (connecting || port || stopped) {
      return
    }
    connecting = true
    const activeGeneration = ++connectionGeneration
    try {
      await initializeBrowserMaintenanceFence()
      if (stopped || activeGeneration !== connectionGeneration) {
        return
      }
      const current = extensionChrome.runtime.connectNative(
        BROWSER_MAINTENANCE_NATIVE_HOST,
      )
      port = current
      const message = (value: BrowserBridgeRecord) => {
        void handleMessage(current, value)
      }
      const onDisconnect = () => disconnect(current)
      listeners = { message, disconnect: onDisconnect }
      current.onMessage.addListener(message)
      current.onDisconnect.addListener(onDisconnect)
      const id = await browserId()
      if (
        stopped ||
        activeGeneration !== connectionGeneration ||
        port !== current
      ) {
        return
      }
      try {
        postBrowserMaintenanceMessage(current, {
          kind: 'browser.maintenance.ready',
          version: 1,
          browserId: id,
          workerGeneration: browserMaintenanceWorkerGeneration(),
          fingerprint: browserMaintenanceFingerprint(),
        })
      } catch {
        disconnect(current)
        return
      }
      attempt = 0
      heartbeatTimer = setInterval(() => {
        if (port !== current || heartbeatNonce !== undefined) {
          return
        }
        heartbeatNonce = crypto.randomUUID()
        try {
          postBrowserMaintenanceMessage(current, {
            kind: 'browser.maintenance.ping',
            nonce: heartbeatNonce,
          })
        } catch {
          disconnect(current)
          return
        }
        heartbeatTimeout = setTimeout(
          () => disconnect(current),
          heartbeatTimeoutMs,
        )
      }, heartbeatIntervalMs)
    } catch {
      if (port) {
        disconnect(port)
      } else {
        scheduleReconnect()
      }
    } finally {
      if (activeGeneration === connectionGeneration) {
        connecting = false
      }
    }
  }

  function reportAlarmFailure(error: unknown): void {
    logger.warn(
      'Browser maintenance reconnect alarm creation failed. ' +
        `Where: extension worker startup. Saw: ${String(error)}. ` +
        'Wanted: a periodic maintenance wake-up. ' +
        'Fix: check extension alarm support and restart the worker.',
    )
  }
  try {
    void Promise.resolve(
      extensionChrome.alarms?.create(BROWSER_MAINTENANCE_RECONNECT_ALARM, {
        periodInMinutes: 1,
      }),
    ).catch(reportAlarmFailure)
  } catch (error) {
    reportAlarmFailure(error)
  }
  const alarmListener = (alarm: { name: string }) => {
    if (alarm.name === BROWSER_MAINTENANCE_RECONNECT_ALARM) {
      void expireBrowserMaintenanceLease().catch(() => undefined)
      if (!port) {
        void connect()
      }
    }
  }
  extensionChrome.alarms?.onAlarm.addListener(alarmListener)
  void connect()
  return {
    stop() {
      stopped = true
      connectionGeneration += 1
      connecting = false
      clearTimeout(retryTimer)
      retryTimer = undefined
      clearInterval(heartbeatTimer)
      heartbeatTimer = undefined
      clearTimeout(heartbeatTimeout)
      heartbeatTimeout = undefined
      heartbeatNonce = undefined
      extensionChrome.alarms?.onAlarm.removeListener(alarmListener)
      if (port) {
        disconnect(port)
      }
    },
  }
}
