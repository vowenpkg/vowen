import { extensionChrome } from '../chrome.mts'
import { inspectMutationReceipts } from '../mutation-receipts.mts'
import {
  browserSessionReconciliationDiagnostics,
  helpKey,
  pendingHelp,
  sessions,
} from '../state.mts'

export async function inspectNavigatorRoutes() {
  const contexts = await extensionChrome.runtime.getContexts?.({
    contextTypes: ['SIDE_PANEL'],
  })
  const stored = await extensionChrome.storage.local.get(helpKey)
  const records = stored[helpKey]
  return {
    __proto__: null,
    reconciliation: browserSessionReconciliationDiagnostics(),
    mutationReceipts: inspectMutationReceipts(),
    pendingRouteCount: pendingHelp.size,
    panelOpenCounts:
      records !== null && typeof records === 'object'
        ? Object.values(records).map(record =>
            record !== null && typeof record === 'object'
              ? ((record as { panelOpenCount?: number | undefined })
                  .panelOpenCount ?? 0)
              : 0,
          )
        : [],
    storedRouteIds:
      records !== null && typeof records === 'object'
        ? Object.keys(records)
        : [],
    registeredViewCounts:
      records !== null && typeof records === 'object'
        ? Object.values(records).map(record =>
            record !== null && typeof record === 'object'
              ? ((record as { viewRegistrationCount?: number | undefined })
                  .viewRegistrationCount ?? 0)
              : 0,
          )
        : [],
    panels: (contexts ?? []).map(context => ({
      __proto__: null,
      routeId: context.documentUrl
        ? new URL(context.documentUrl).searchParams.get('helpId')
        : undefined,
      tabId: context.tabId,
      windowId: context.windowId,
    })),
    sessions: [...sessions.values()].map(session => ({
      __proto__: null,
      state: session.state,
      tabId: session.tabId,
      windowId: session.windowId,
    })),
  }
}
