import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { BROWSER_BRIDGE_COMPATIBILITY } from '../compatibility.mts'
import { extensionChrome } from './chrome.mts'
import { handleBrowserBridgeRequest } from './dispatch.mts'
import { browserId, ensureBrowserSessionsRestored, hostName } from './state.mts'
import { browserWorkerSourceFingerprint } from './worker-identity.mts'
import { isBrowserBridgeKeepaliveAck } from '../native/protocol.mts'
import type { BrowserBridgePort, BrowserBridgeRecord } from './chrome.mts'
import type { BrowserBridgeRequest } from './types.mts'

const logger = getDefaultLogger()
const BROWSER_BRIDGE_HEARTBEAT_INTERVAL = 20_000
const BROWSER_BRIDGE_HEARTBEAT_TIMEOUT = 5000
const BROWSER_BRIDGE_INITIALIZATION_TIMEOUT = 10_000

function postBrowserNativeMessage(
  port: BrowserBridgePort,
  message: BrowserBridgeRecord,
): void {
  port.postMessage(message)
}

export const BROWSER_BRIDGE_RECONNECT_ALARM = 'keelBrowserReconnect'

export function browserBridgeReconnectDelay(attempt: number): number {
  return attempt > 5
    ? 30_000
    : Math.min(250 * 2 ** Math.min(Math.max(0, attempt - 1), 4), 4000)
}

export function startBrowserBridgeConnection(): {
  restoreSessions(): Promise<void>
  stop(): void
} {
  let attempt = 0
  let connecting = false
  let generation = 0
  let stopped = false
  let port: BrowserBridgePort | undefined
  let restorationPending = false
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let initializationTimer: ReturnType<typeof setTimeout> | undefined
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined
  let acknowledgementTimer: ReturnType<typeof setTimeout> | undefined
  let acknowledgementNonce: string | undefined
  let acknowledgementWaiter: (() => void) | undefined
  let disconnectListener: (() => void) | undefined
  let messageListener: ((message: BrowserBridgeRecord) => void) | undefined
  let desiredStatus:
    | 'CONNECTED'
    | 'DISCONNECTED'
    | 'NATIVE_HOST_UNAVAILABLE'
    | undefined
  let statusVersion = 0
  let unavailableStatusWritten = false

  function reportFailure(error: unknown): void {
    logger.fail(
      'Browser bridge connection failed. Where: extension worker. ' +
        `Saw: ${String(error)}. Wanted: a ready native channel. Fix: run browser bridge doctor.`,
    )
  }

  function ownsPort(
    current: BrowserBridgePort,
    activeGeneration: number,
  ): boolean {
    return !stopped && port === current && generation === activeGeneration
  }

  function canStartConnection(): boolean {
    return !connecting && !port && !restorationPending && !stopped
  }

  function isKeepaliveAckControl(message: unknown): boolean {
    return (
      message !== null &&
      typeof message === 'object' &&
      !Array.isArray(message) &&
      (message as Record<string, unknown>)['kind'] === 'browser.keepalive.ack'
    )
  }

  function clearPortTimers(): void {
    clearTimeout(initializationTimer)
    initializationTimer = undefined
    clearInterval(heartbeatTimer)
    heartbeatTimer = undefined
    clearTimeout(acknowledgementTimer)
    acknowledgementTimer = undefined
    acknowledgementNonce = undefined
  }

  function releasePort(
    owned: BrowserBridgePort,
    disconnect = true,
  ): number | undefined {
    if (port !== owned) {
      return undefined
    }
    port = undefined
    generation += 1
    const releasedGeneration = generation
    connecting = false
    clearPortTimers()
    acknowledgementWaiter?.()
    acknowledgementWaiter = undefined
    try {
      if (disconnectListener) {
        owned.onDisconnect.removeListener(disconnectListener)
        disconnectListener = undefined
      }
      if (messageListener) {
        owned.onMessage.removeListener(messageListener)
        messageListener = undefined
      }
    } catch (error) {
      reportFailure(error)
    }
    if (disconnect) {
      try {
        owned.disconnect()
      } catch (error) {
        reportFailure(error)
      }
    }
    writeDisconnected(releasedGeneration, stopped)
    return releasedGeneration
  }

  function retryConnect(): void {
    if (stopped || reconnectTimer !== undefined) {
      return
    }
    attempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      void connect()
    }, browserBridgeReconnectDelay(attempt))
    if (attempt >= 5 && !unavailableStatusWritten) {
      unavailableStatusWritten = true
      const statusGeneration = generation
      void writeStatus('NATIVE_HOST_UNAVAILABLE', statusGeneration).catch(
        error => {
          if (!stopped && generation === statusGeneration) {
            reportFailure(error)
          }
        },
      )
    }
  }

  function writeDisconnected(
    activeGeneration: number,
    allowStopped = false,
  ): void {
    void writeStatus('DISCONNECTED', activeGeneration, allowStopped).catch(
      error => {
        if (generation === activeGeneration && (!stopped || allowStopped)) {
          reportFailure(error)
        }
      },
    )
  }

  function writeStatus(
    state: 'CONNECTED' | 'DISCONNECTED' | 'NATIVE_HOST_UNAVAILABLE',
    activeGeneration: number,
    allowStopped = false,
  ): Promise<void> {
    if ((stopped && !allowStopped) || generation !== activeGeneration) {
      return Promise.resolve()
    }
    desiredStatus = state
    const version = ++statusVersion
    return persistStatus(state, version)
  }

  function persistStatus(
    state: 'CONNECTED' | 'DISCONNECTED' | 'NATIVE_HOST_UNAVAILABLE',
    version: number,
  ): Promise<void> {
    let write: Promise<void>
    try {
      write = extensionChrome.storage.local.set({
        keelBrowserConnection: { state },
      })
    } catch (error) {
      write = Promise.reject(error)
    }
    return write.then(
      () => {
        if (version !== statusVersion && desiredStatus !== undefined) {
          return persistStatus(desiredStatus, statusVersion)
        }
      },
      error => {
        if (version !== statusVersion && desiredStatus !== undefined) {
          return persistStatus(desiredStatus, statusVersion)
        }
        throw error
      },
    )
  }

  function writeConnected(activeGeneration: number): Promise<void> {
    return writeStatus('CONNECTED', activeGeneration)
  }

  async function ensureSessionsRestored(): Promise<void> {
    try {
      await ensureBrowserSessionsRestored()
    } catch (error) {
      throw error
    }
  }

  async function restoreConnectionSessions(
    activeGeneration: number,
  ): Promise<void> {
    restorationPending = true
    try {
      await ensureSessionsRestored()
    } finally {
      restorationPending = false
      if (generation !== activeGeneration && !stopped) {
        retryConnect()
      }
    }
  }

  function startHeartbeat(
    current: BrowserBridgePort,
    activeGeneration: number,
  ): void {
    const nonce = globalThis.crypto.randomUUID()
    acknowledgementNonce = nonce
    acknowledgementTimer = setTimeout(() => {
      if (
        stopped ||
        port !== current ||
        generation !== activeGeneration ||
        acknowledgementNonce !== nonce
      ) {
        return
      }
      acknowledgementTimer = undefined
      acknowledgementWaiter?.()
      acknowledgementWaiter = undefined
      releasePort(current)
      retryConnect()
    }, BROWSER_BRIDGE_HEARTBEAT_TIMEOUT)
    try {
      postBrowserNativeMessage(current, {
        kind: 'browser.keepalive',
        nonce,
      })
    } catch (error) {
      if (ownsPort(current, activeGeneration)) {
        reportFailure(error)
      }
      releasePort(current)
      retryConnect()
      return
    }
  }

  function handlePortDisconnect(
    current: BrowserBridgePort,
    activeGeneration: number,
  ): void {
    if (!ownsPort(current, activeGeneration)) {
      return
    }
    const disconnectError = extensionChrome.runtime.lastError
    releasePort(current, false)
    if (disconnectError?.message) {
      logger.warn(`Native host disconnected. Saw: ${disconnectError.message}`)
    }
    retryConnect()
  }

  function acknowledgeKeepalive(
    current: BrowserBridgePort,
    activeGeneration: number,
    message: BrowserBridgeRecord,
  ): boolean {
    if (!isKeepaliveAckControl(message)) {
      return false
    }
    if (
      isBrowserBridgeKeepaliveAck(message) &&
      ownsPort(current, activeGeneration) &&
      message['nonce'] === acknowledgementNonce
    ) {
      clearTimeout(acknowledgementTimer)
      acknowledgementTimer = undefined
      acknowledgementNonce = undefined
      acknowledgementWaiter?.()
      acknowledgementWaiter = undefined
      attempt = 0
      unavailableStatusWritten = false
    }
    return true
  }

  async function handleBrowserBridgeMessage(
    current: BrowserBridgePort,
    activeGeneration: number,
    message: BrowserBridgeRecord,
  ): Promise<void> {
    if (acknowledgeKeepalive(current, activeGeneration, message)) {
      return
    }
    if (
      !ownsPort(current, activeGeneration) ||
      message === null ||
      typeof message !== 'object' ||
      Array.isArray(message) ||
      typeof message['ok'] === 'boolean'
    ) {
      return
    }
    try {
      const response = await handleBrowserBridgeRequest(
        message as unknown as BrowserBridgeRequest,
      )
      if (ownsPort(current, activeGeneration)) {
        try {
          postBrowserNativeMessage(
            current,
            response as unknown as BrowserBridgeRecord,
          )
        } catch {
          releasePort(current)
          retryConnect()
        }
      }
    } catch (error) {
      if (ownsPort(current, activeGeneration)) {
        reportFailure(error)
        releasePort(current)
        retryConnect()
      }
    }
  }

  async function connect(): Promise<void> {
    if (!canStartConnection()) {
      return
    }
    connecting = true
    const activeGeneration = ++generation
    let owned: BrowserBridgePort | undefined
    const watchdog = setTimeout(() => {
      if (stopped || generation !== activeGeneration) {
        return
      }
      initializationTimer = undefined
      if (owned) {
        releasePort(owned)
      } else {
        generation += 1
        connecting = false
        acknowledgementWaiter?.()
        acknowledgementWaiter = undefined
      }
      retryConnect()
    }, BROWSER_BRIDGE_INITIALIZATION_TIMEOUT)
    initializationTimer = watchdog
    try {
      await restoreConnectionSessions(activeGeneration)
      if (stopped || generation !== activeGeneration) {
        return
      }
      owned = extensionChrome.runtime.connectNative(hostName)
      port = owned
      const current = owned
      const firstAcknowledgement = Promise.withResolvers<void>()
      acknowledgementWaiter = firstAcknowledgement.resolve
      const onDisconnect = (): void =>
        handlePortDisconnect(current, activeGeneration)
      const onMessage = (message: BrowserBridgeRecord): Promise<void> =>
        handleBrowserBridgeMessage(current, activeGeneration, message)
      disconnectListener = onDisconnect
      messageListener = onMessage
      current.onDisconnect.addListener(onDisconnect)
      current.onMessage.addListener(onMessage)
      const id = await browserId()
      if (!ownsPort(current, activeGeneration)) {
        return
      }
      try {
        postBrowserNativeMessage(current, {
          browserId: id,
          fingerprint: extensionChrome.runtime.getManifest().version_name,
          workerSourceFingerprint: browserWorkerSourceFingerprint(),
          kind: 'browser.ready',
          compatibility: BROWSER_BRIDGE_COMPATIBILITY,
          protocolVersion: 1,
        })
      } catch {
        releasePort(current)
        retryConnect()
        return
      }
      startHeartbeat(current, activeGeneration)
      await firstAcknowledgement.promise
      if (!ownsPort(current, activeGeneration)) {
        return
      }
      await writeConnected(activeGeneration)
      if (!ownsPort(current, activeGeneration)) {
        return
      }
      unavailableStatusWritten = false
      clearTimeout(watchdog)
      if (initializationTimer === watchdog) {
        initializationTimer = undefined
      }
      heartbeatTimer = setInterval(() => {
        if (
          stopped ||
          port !== current ||
          generation !== activeGeneration ||
          acknowledgementNonce !== undefined
        ) {
          return
        }
        startHeartbeat(current, activeGeneration)
      }, BROWSER_BRIDGE_HEARTBEAT_INTERVAL)
    } catch {
      if (generation === activeGeneration) {
        if (owned) {
          releasePort(owned)
        }
        retryConnect()
      }
    } finally {
      clearTimeout(watchdog)
      if (initializationTimer === watchdog) {
        initializationTimer = undefined
      }
      if (generation === activeGeneration) {
        connecting = false
      }
    }
  }

  function wake(alarm: { name: string }): void {
    if (stopped || alarm.name !== BROWSER_BRIDGE_RECONNECT_ALARM) {
      return
    }
    clearTimeout(reconnectTimer)
    reconnectTimer = undefined
    if (!canStartConnection()) {
      return
    }
    void connect()
  }

  extensionChrome.alarms?.onAlarm.addListener(wake)
  try {
    void Promise.resolve(
      extensionChrome.alarms?.create(BROWSER_BRIDGE_RECONNECT_ALARM, {
        periodInMinutes: 1,
      }),
    ).catch(reportFailure)
  } catch (error) {
    reportFailure(error)
  }
  void connect()

  function stop(): void {
    if (stopped) {
      return
    }
    stopped = true
    generation += 1
    clearTimeout(initializationTimer)
    initializationTimer = undefined
    clearTimeout(reconnectTimer)
    reconnectTimer = undefined
    if (port) {
      releasePort(port)
    }
    acknowledgementWaiter?.()
    acknowledgementWaiter = undefined
    extensionChrome.alarms?.onAlarm.removeListener(wake)
    try {
      void extensionChrome.alarms
        ?.clear(BROWSER_BRIDGE_RECONNECT_ALARM)
        .catch(reportFailure)
    } catch (error) {
      reportFailure(error)
    }
  }

  return { restoreSessions: ensureSessionsRestored, stop }
}
