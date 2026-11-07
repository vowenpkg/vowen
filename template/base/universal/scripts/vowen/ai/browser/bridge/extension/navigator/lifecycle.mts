import { extensionChrome } from '../chrome.mts'
import { mutateBrowserHelpRecord } from '../help-records.mts'
import { pendingHelpForTab, pendingHelpSession } from '../state.mts'

export function recordNavigatorHelpView(
  helpId: string,
  viewKind: 'panel' | 'tab',
  documentId: string,
) {
  return mutateBrowserHelpRecord(helpId, record => {
    if (record['state'] !== 'waiting') {
      return { __proto__: null, code: 'HELP_VIEW_UNAVAILABLE', ok: false }
    }
    const documents = Array.isArray(record['registeredDocumentIds'])
      ? (record['registeredDocumentIds'] as string[])
      : []
    if (!documents.includes(documentId)) {
      documents.push(documentId)
    }
    const registeredViewKind =
      record['registeredViewKind'] === 'panel' || viewKind === 'panel'
        ? 'panel'
        : 'tab'
    record['registeredViewKind'] = registeredViewKind
    record['registeredDocumentIds'] = documents
    record['viewRegistrationCount'] = documents.length
    record['panelLifecycleSupported'] = Boolean(
      extensionChrome.sidePanel?.onOpened,
    )
    return {
      __proto__: null,
      ok: true,
      panelLifecycleSupported: record['panelLifecycleSupported'],
      registeredViewKind,
      viewRegistrationCount: documents.length,
    }
  }).then(
    result =>
      result ?? { __proto__: null, code: 'HELP_VIEW_UNAVAILABLE', ok: false },
  )
}

function navigatorInstanceId(instanceId: unknown): string | undefined {
  return typeof instanceId === 'string' &&
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/iu.test(
      instanceId,
    )
    ? instanceId
    : undefined
}

async function navigatorPanelDocumentIdentity(
  sender: {
    documentId?: string | undefined
    tab?: unknown | undefined
    url?: string | undefined
  },
  instanceId: unknown,
): Promise<string | undefined> {
  if (!sender.url) {
    return undefined
  }
  const contexts = await extensionChrome.runtime.getContexts?.({
    contextTypes: ['SIDE_PANEL'],
  })
  const matchingContexts = contexts?.filter(
    context =>
      context.contextType === 'SIDE_PANEL' &&
      context.documentUrl === sender.url,
  )
  if (
    sender.documentId &&
    matchingContexts?.some(context => context.documentId === sender.documentId)
  ) {
    return sender.documentId
  }
  return !sender.tab && matchingContexts?.length === 1
    ? navigatorInstanceId(instanceId)
    : undefined
}

export async function navigatorViewDocumentIdentity(
  viewKind: 'panel' | 'tab',
  sender: {
    documentId?: string | undefined
    tab?: unknown | undefined
    url?: string | undefined
  },
  instanceId: unknown,
): Promise<string | undefined> {
  if (viewKind === 'panel') {
    return navigatorPanelDocumentIdentity(sender, instanceId)
  }
  return typeof sender.documentId === 'string' && sender.documentId
    ? sender.documentId
    : navigatorInstanceId(instanceId)
}

function recordNavigatorPanelOpen(helpId: string) {
  return mutateBrowserHelpRecord(helpId, record => {
    if (record['state'] !== 'waiting') {
      return { __proto__: null, code: 'HELP_VIEW_UNAVAILABLE', ok: false }
    }
    const panelOpenCount =
      typeof record['panelOpenCount'] === 'number' &&
      Number.isSafeInteger(record['panelOpenCount']) &&
      record['panelOpenCount'] >= 0
        ? record['panelOpenCount'] + 1
        : 1
    record['panelLifecycleSupported'] = true
    record['panelOpenCount'] = panelOpenCount
    return { __proto__: null, ok: true, panelOpenCount }
  }).then(
    result =>
      result ?? { __proto__: null, code: 'HELP_VIEW_UNAVAILABLE', ok: false },
  )
}

function navigatorPanelRoute(path: string) {
  try {
    const expected = new URL(extensionChrome.runtime.getURL('panel.html'))
    const actual = new URL(path, expected)
    const helpIds = actual.searchParams.getAll('helpId')
    if (
      actual.protocol !== expected.protocol ||
      actual.host !== expected.host ||
      actual.pathname !== expected.pathname ||
      actual.hash ||
      actual.searchParams.size > 1 ||
      helpIds.length > 1 ||
      (actual.searchParams.size === 1 && helpIds.length !== 1) ||
      (helpIds.length === 1 && !helpIds[0])
    ) {
      return undefined
    }
    return { __proto__: null, helpId: helpIds[0] }
  } catch {
    return undefined
  }
}

export async function handleNavigatorPanelOpened(
  info: {
    path: string
    tabId?: number | undefined
    windowId: number
  },
  currentPendingHelpId: () => Promise<string | undefined>,
  hideHelpLauncher: (helpId: string) => Promise<void>,
) {
  const route = navigatorPanelRoute(info.path)
  if (!route || typeof info.windowId !== 'number') {
    return
  }
  let helpId = route.helpId
  if (!helpId && typeof info.tabId === 'number') {
    helpId = pendingHelpForTab(info.tabId)?.helpId
  }
  helpId ||= await currentPendingHelpId()
  if (!helpId) {
    return
  }
  const session = pendingHelpSession(helpId)
  if (
    typeof session?.tabId !== 'number' ||
    session.windowId !== info.windowId ||
    (typeof info.tabId === 'number' && session.tabId !== info.tabId)
  ) {
    return
  }
  const recorded = await recordNavigatorPanelOpen(helpId)
  if (recorded.ok !== true) {
    return
  }
  void hideHelpLauncher(helpId)
  if (route.helpId) {
    return
  }
  await extensionChrome.sidePanel!.setOptions({
    enabled: true,
    path: `panel.html?helpId=${encodeURIComponent(helpId)}`,
    tabId: session.tabId,
  })
  await extensionChrome.runtime
    .sendMessage({ helpId, operation: 'help.navigator.route' })
    .catch(() => undefined)
}
