import { MILLISECONDS_PER_SECOND } from '@fleet/lib-stable/constants/time'
import { extensionChrome } from '../chrome.mts'
import { mutationReceiptsBlockSession } from '../mutation-receipts.mts'
import type { BrowserBridgeSession } from '../types.mts'
import { browserSessionActionIsPending } from './actions.mts'

export const browserIdKey = 'keelBrowserId'
const reconciliationTimeoutMs = 2 * MILLISECONDS_PER_SECOND

interface RestoredBrowserSession {
  session: BrowserBridgeSession
  browserId: string
  revision: number
  state: string
  tabId: number
  windowId: number
}

interface BrowserSessionReconciliation {
  cleanup: 'confirmed' | 'pending'
  pruned: number
}

interface BrowserSessionReconcilerConfig {
  sessions: Map<string, BrowserBridgeSession>
  hasPendingHelp: (sessionId: string) => boolean
  saveSessions: () => Promise<void>
}

function reconciliationAttempt(attempt: number, remembered: number) {
  return {
    __proto__: null,
    attempt,
    remembered,
    candidates: 0,
    pruned: 0,
    overlappingSkipCounts: {
      changedRecord: 0,
      inactiveState: 0,
      helpMarker: 0,
      pendingAction: 0,
      pendingHelp: 0,
      browserMismatch: 0,
      tabPresent: 0,
      unknownReceipts: 0,
      snapshotUnavailable: 0,
      persistenceUncertain: 0,
    },
  }
}

function countReconciliationRecordSkips(
  restoredSessions: Map<string, RestoredBrowserSession>,
  config: BrowserSessionReconcilerConfig,
  diagnostics: ReturnType<typeof reconciliationAttempt>,
) {
  const counts = diagnostics.overlappingSkipCounts
  counts.changedRecord = 0
  counts.inactiveState = 0
  counts.helpMarker = 0
  counts.pendingAction = 0
  counts.pendingHelp = 0
  for (const [sessionId, restored] of restoredSessions) {
    const { session } = restored
    counts.changedRecord += Number(
      config.sessions.get(sessionId) !== session ||
        session.sessionId !== sessionId ||
        session.browserId !== restored.browserId ||
        session.tabId !== restored.tabId ||
        session.windowId !== restored.windowId ||
        session.revision !== restored.revision ||
        session.state !== restored.state,
    )
    counts.inactiveState += Number(
      !['active', 'cleanup_pending'].includes(session.state),
    )
    counts.helpMarker += Number(Boolean(session.helpId))
    counts.pendingAction += Number(browserSessionActionIsPending(sessionId))
    counts.pendingHelp += Number(config.hasPendingHelp(sessionId))
  }
}

async function readBrowserSessionSnapshot(): Promise<
  { browserId: string; tabIds: Set<number> } | undefined
> {
  return await new Promise(resolve => {
    const timer = setTimeout(() => resolve(undefined), reconciliationTimeoutMs)
    void Promise.resolve()
      .then(async () => {
        const { 0: stored, 1: tabs } = await Promise.all([
          extensionChrome.storage.local.get(browserIdKey),
          extensionChrome.tabs.query({}),
        ])
        const browserId = stored[browserIdKey]
        if (
          typeof browserId !== 'string' ||
          browserId.length === 0 ||
          !Array.isArray(tabs) ||
          tabs.some(
            tab =>
              !tab ||
              !Number.isSafeInteger(tab.id) ||
              tab.id! < 0 ||
              !Number.isSafeInteger(tab.windowId) ||
              tab.windowId < 0,
          )
        ) {
          return undefined
        }
        const tabIds = new Set(tabs.map(tab => tab.id!))
        return tabIds.size === tabs.length ? { browserId, tabIds } : undefined
      })
      .then(
        snapshot => {
          clearTimeout(timer)
          resolve(snapshot)
        },
        () => {
          clearTimeout(timer)
          resolve(undefined)
        },
      )
  })
}

function restoredBrowserSessionIsCurrent(
  sessionId: string,
  restored: RestoredBrowserSession,
  config: BrowserSessionReconcilerConfig,
): boolean {
  const { session } = restored
  return (
    config.sessions.get(sessionId) === session &&
    session.sessionId === sessionId &&
    session.browserId === restored.browserId &&
    session.tabId === restored.tabId &&
    session.windowId === restored.windowId &&
    session.revision === restored.revision &&
    session.state === restored.state &&
    ['active', 'cleanup_pending'].includes(session.state) &&
    !session.helpId &&
    !browserSessionActionIsPending(sessionId) &&
    !config.hasPendingHelp(sessionId)
  )
}

export function createBrowserSessionReconciler(
  config: BrowserSessionReconcilerConfig,
) {
  const restoredSessions = new Map<string, RestoredBrowserSession>()
  let pending: Promise<BrowserSessionReconciliation> | undefined
  let persistenceUncertain = false
  let lastCompletedAttempt = reconciliationAttempt(0, 0)

  function remember(session: BrowserBridgeSession): void {
    restoredSessions.set(session.sessionId, {
      session,
      browserId: session.browserId,
      revision: session.revision,
      state: session.state,
      tabId: session.tabId,
      windowId: session.windowId,
    })
  }

  async function persistReconciliation(
    rollback?: (() => void) | undefined,
  ): Promise<boolean> {
    try {
      await config.saveSessions()
      persistenceUncertain = false
      return true
    } catch {
      persistenceUncertain = true
      rollback?.()
      return false
    }
  }

  async function finishWithoutPruning(): Promise<BrowserSessionReconciliation> {
    return {
      cleanup:
        persistenceUncertain && !(await persistReconciliation())
          ? 'pending'
          : 'confirmed',
      pruned: 0,
    }
  }

  async function reconcileSnapshot(
    diagnostics: ReturnType<typeof reconciliationAttempt>,
  ): Promise<BrowserSessionReconciliation> {
    const eligible = [...restoredSessions].filter(([sessionId, restored]) =>
      restoredBrowserSessionIsCurrent(sessionId, restored, config),
    )
    const blockedSessionIds = new Set<string>()
    const candidates = eligible.filter(([sessionId]) => {
      const blocked = mutationReceiptsBlockSession(sessionId)
      if (blocked) {
        blockedSessionIds.add(sessionId)
      }
      return !blocked
    })
    diagnostics.candidates = eligible.length
    diagnostics.overlappingSkipCounts.unknownReceipts = blockedSessionIds.size
    countReconciliationRecordSkips(restoredSessions, config, diagnostics)
    if (candidates.length === 0) {
      return blockedSessionIds.size > 0
        ? { cleanup: 'pending', pruned: 0 }
        : await finishWithoutPruning()
    }
    const snapshot = await readBrowserSessionSnapshot()
    if (!snapshot) {
      diagnostics.overlappingSkipCounts.snapshotUnavailable = candidates.length
      return { cleanup: 'pending', pruned: 0 }
    }
    const currentCandidates = candidates.filter(([sessionId]) => {
      const blocked = mutationReceiptsBlockSession(sessionId)
      if (blocked) {
        blockedSessionIds.add(sessionId)
      }
      return !blocked
    })
    diagnostics.overlappingSkipCounts.unknownReceipts = blockedSessionIds.size
    countReconciliationRecordSkips(restoredSessions, config, diagnostics)
    for (const [, restored] of currentCandidates) {
      diagnostics.overlappingSkipCounts.browserMismatch += Number(
        restored.browserId !== snapshot.browserId,
      )
      diagnostics.overlappingSkipCounts.tabPresent += Number(
        snapshot.tabIds.has(restored.tabId),
      )
    }
    const absent = currentCandidates.filter(
      ([sessionId, restored]) =>
        restored.browserId === snapshot.browserId &&
        !snapshot.tabIds.has(restored.tabId) &&
        restoredBrowserSessionIsCurrent(sessionId, restored, config),
    )
    if (absent.length === 0) {
      return blockedSessionIds.size > 0
        ? { cleanup: 'pending', pruned: 0 }
        : await finishWithoutPruning()
    }
    const pruneable = absent.filter(([sessionId, restored]) => {
      const blocked = mutationReceiptsBlockSession(sessionId)
      if (blocked) {
        blockedSessionIds.add(sessionId)
      }
      return (
        !blocked && restoredBrowserSessionIsCurrent(sessionId, restored, config)
      )
    })
    diagnostics.overlappingSkipCounts.unknownReceipts = blockedSessionIds.size
    if (pruneable.length === 0) {
      return { cleanup: 'pending', pruned: 0 }
    }
    for (const [sessionId] of pruneable) {
      config.sessions.delete(sessionId)
    }
    const persisted = await persistReconciliation(() => {
      for (const [sessionId, restored] of pruneable) {
        if (!config.sessions.has(sessionId)) {
          config.sessions.set(sessionId, restored.session)
        }
      }
    })
    if (!persisted) {
      return { cleanup: 'pending', pruned: 0 }
    }
    for (const [sessionId] of pruneable) {
      restoredSessions.delete(sessionId)
    }
    return {
      cleanup: blockedSessionIds.size > 0 ? 'pending' : 'confirmed',
      pruned: pruneable.length,
    }
  }

  function reconcile(): Promise<BrowserSessionReconciliation> {
    pending ??= runReconciliation().finally(() => {
      pending = undefined
    })
    return pending
  }

  async function runReconciliation(): Promise<BrowserSessionReconciliation> {
    const diagnostics = reconciliationAttempt(
      lastCompletedAttempt.attempt + 1,
      restoredSessions.size,
    )
    try {
      const result = await reconcileSnapshot(diagnostics)
      diagnostics.pruned = result.pruned
      return result
    } finally {
      diagnostics.overlappingSkipCounts.persistenceUncertain =
        persistenceUncertain ? config.sessions.size : 0
      lastCompletedAttempt = diagnostics
    }
  }

  return {
    __proto__: null,
    remember,
    reconcile,
    diagnostics() {
      return {
        __proto__: null,
        inProgress: pending !== undefined,
        persistenceUncertain,
        lastCompletedAttempt: {
          ...lastCompletedAttempt,
          overlappingSkipCounts: {
            ...lastCompletedAttempt.overlappingSkipCounts,
          },
        },
      }
    },
    get unsafe(): boolean {
      return pending !== undefined || persistenceUncertain
    },
  }
}
