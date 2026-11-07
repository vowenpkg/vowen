import { extensionChrome } from '../chrome.mts'
import { mutationReceiptsContainUnknown } from '../mutation-receipts.mts'
import {
  browserMaintenanceReadiness,
  browserSessionReconciliationDiagnostics,
  saveSessions,
  sessions,
} from '../state.mts'
import { browserSessionsKey } from './storage.mts'

const sessionPreservationKey = 'keelBrowserPreservedSessions'

interface BrowserSessionPreservationMarker {
  sourceFingerprint: string
  sourceWorkerGeneration: string
  sessionIds: string[]
  version: 1
}

function isBrowserSessionPreservationMarker(
  value: unknown,
): value is BrowserSessionPreservationMarker {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const marker = value as Record<string, unknown>
  const sessionIds = marker['sessionIds']
  return (
    marker['version'] === 1 &&
    /^[a-f\d]{64}$/u.test(String(marker['sourceFingerprint'])) &&
    typeof marker['sourceWorkerGeneration'] === 'string' &&
    /^[\w.-]{16,256}$/u.test(marker['sourceWorkerGeneration']) &&
    Array.isArray(sessionIds) &&
    sessionIds.length <= 512 &&
    sessionIds.every(
      (sessionId: unknown) =>
        typeof sessionId === 'string' && sessionId.length > 0,
    ) &&
    new Set(sessionIds).size === sessionIds.length
  )
}

export async function readBrowserSessionPreservationMarker(): Promise<
  BrowserSessionPreservationMarker | undefined
> {
  const stored = await extensionChrome.storage.local.get(sessionPreservationKey)
  const marker = stored[sessionPreservationKey]
  if (marker === undefined) {
    return undefined
  }
  if (!isBrowserSessionPreservationMarker(marker)) {
    throw new Error('BROWSER_SESSION_PRESERVATION_MARKER_CORRUPT')
  }
  return marker
}

export async function recordBrowserSessionPreservation(
  sourceFingerprint: string,
  sourceWorkerGeneration: string,
): Promise<void> {
  if (
    !/^[a-f\d]{64}$/u.test(sourceFingerprint) ||
    !/^[\w.-]{16,256}$/u.test(sourceWorkerGeneration)
  ) {
    throw new Error('BROWSER_SESSION_PRESERVATION_SOURCE_INVALID')
  }
  await saveSessions()
  const existing = await extensionChrome.storage.local.get(browserSessionsKey)
  const existingSessions = existing[browserSessionsKey]
  if (!Array.isArray(existingSessions)) {
    throw new Error('BROWSER_SESSION_PRESERVATION_SESSIONS_UNAVAILABLE')
  }
  const previous = await readBrowserSessionPreservationMarker()
  const sessionIds = new Set(previous?.sessionIds ?? [])
  for (const session of existingSessions) {
    if (session && typeof session.sessionId === 'string') {
      sessionIds.add(session.sessionId)
    }
  }
  if (sessionIds.size > 512) {
    throw new Error('BROWSER_SESSION_PRESERVATION_CAPACITY_EXCEEDED')
  }
  await extensionChrome.storage.local.set({
    [sessionPreservationKey]: {
      version: 1,
      sourceFingerprint,
      sourceWorkerGeneration,
      sessionIds: [...sessionIds].toSorted(),
    } satisfies BrowserSessionPreservationMarker,
  })
}

export async function hasBrowserSessionPreservationMarker(): Promise<boolean> {
  return (await readBrowserSessionPreservationMarker()) !== undefined
}

export async function completeBrowserSessionPreservation(): Promise<void> {
  const marker = await readBrowserSessionPreservationMarker()
  const diagnostics = browserSessionReconciliationDiagnostics()
  if (
    !marker ||
    !browserMaintenanceReadiness().safe ||
    mutationReceiptsContainUnknown() ||
    diagnostics.lastCompletedAttempt.overlappingSkipCounts
      .persistenceUncertain > 0 ||
    diagnostics.lastCompletedAttempt.overlappingSkipCounts.snapshotUnavailable >
      0 ||
    marker.sessionIds.some(sessionId => sessions.has(sessionId))
  ) {
    return
  }
  await extensionChrome.storage.local.remove(sessionPreservationKey)
}
