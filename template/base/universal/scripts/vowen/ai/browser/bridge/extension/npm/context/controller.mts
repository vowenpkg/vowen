import type { BrowserBridgeChrome } from '../../chrome.mts'
import { extensionChrome } from '../../chrome.mts'
import {
  browserActivationEnabled,
  initializeBrowserActivation,
  onBrowserActivationChange,
} from '../../activation.mts'
import { collectNpmInventory } from '../../../../../../registry/npm/account/inventory/collect.mts'
import { projectInventoryContext } from '../../../../../../registry/npm/account/inventory/projection.mts'
import {
  captureNpmDocument,
  npmContextRoute,
  validateNpmContextSender,
} from './capture.mts'
import { createNpmContextStore } from './store.mts'
import { createNpmContextTransport } from './transport.mts'
import { NPM_CONTEXT_LIMITS } from './types.mts'
import type {
  NpmContextDocument,
  NpmContextObservation,
  NpmContextSender,
} from './types.mts'

export function npmContextPageId(route: string): string | undefined {
  const settings =
    /^\/settings\/[^/]+\/(billing|profile|staged-packages|teams)$/.exec(route)
  if (settings) {
    return settings[1] === 'teams' ? 'org-teams' : settings[1]
  }
  if (/^\/package\/(?:@[^/]+\/)?[^/]+\/access$/.test(route)) {
    return 'access'
  }
  if (
    // A scoped or unscoped package route ending in a versions path or tab.
    /^\/package\/(?:@[^/]+\/)?[^/]+(?:\/versions|\?activeTab=versions)$/.test(
      route,
    )
  ) {
    return 'versions'
  }
  return undefined
}

export function createNpmContextController(
  chrome: BrowserBridgeChrome,
  activation: {
    enabled?: (() => boolean) | undefined
    initialize?: (() => Promise<boolean>) | undefined
    subscribe?: ((listener: (enabled: boolean) => void) => void) | undefined
  } = {},
) {
  const activationEnabled = activation.enabled ?? (() => true)
  const store = createNpmContextStore(chrome.storage.session)
  const ready = store.initialize()
  const documents = new Map<number, NpmContextDocument>()
  const deduplication = new Set<string>()
  let queue: Promise<unknown> = ready
  let cancelledRevision = 0

  async function live(document: NpmContextDocument) {
    const current = documents.get(document.tabId)
    if (
      current?.documentId !== document.documentId ||
      current.route !== document.route
    ) {
      return false
    }
    try {
      const tab = await chrome.tabs.get(document.tabId)
      return !tab.incognito && npmContextRoute(tab.url) === document.route
    } catch {
      return false
    }
  }

  async function capturePage(
    document: NpmContextDocument,
    pageId: string,
    token: ReturnType<typeof store.token>,
    cancelled: () => boolean,
  ) {
    let sampled = await captureNpmDocument(chrome, document)
    for (
      let attempt = 0;
      !sampled?.available && attempt < 2 && !cancelled();
      attempt += 1
    ) {
      await new Promise<void>(resolve => setTimeout(resolve, 250))
      sampled = await captureNpmDocument(chrome, document)
    }
    if (cancelled() || !(await live(document))) {
      return false
    }
    const projection = projectInventoryContext(pageId, sampled?.context)
    await store.update(token, value => {
      value.records = value.records.filter(
        record => record.document?.tabId !== document.tabId,
      )
      value.records.push({
        complete: false,
        context: projection.context,
        diagnostics: projection.diagnostics,
        document,
        epoch: token.epoch,
        observedAt: Date.now(),
        pageId,
        recognized:
          sampled?.available === true &&
          !sampled.truncated &&
          projection.recognized,
        resource: document.route,
        source: 'page',
      })
      if (!sampled?.available) {
        value.lastError ??= 'context-unavailable'
      } else if (sampled.truncated) {
        value.lastError ??= 'projection-budget'
      }
    })
    return true
  }

  async function capture(
    document: NpmContextDocument,
    { refresh, revision }: { refresh: boolean; revision: number },
  ) {
    if (!activationEnabled()) {
      return
    }
    await ready
    if (!activationEnabled()) {
      return
    }
    await store.read()
    if (!activationEnabled()) {
      return
    }
    let token = store.token()
    function cancelled() {
      return (
        !activationEnabled() ||
        revision !== cancelledRevision ||
        !store.current(token) ||
        documents.get(document.tabId) !== document
      )
    }
    if (cancelled() || !(await live(document))) {
      return
    }
    const transport = createNpmContextTransport(
      chrome,
      document,
      () =>
        revision !== cancelledRevision ||
        documents.get(document.tabId) !== document,
    )
    const account = await transport.identity()
    if (cancelled() || !(await live(document))) {
      return
    }
    if (!account) {
      await store.invalidate()
      await store.update(store.token(), value => {
        value.lastError = 'identity-unavailable'
        value.state = 'error'
      })
    }
    token = account ? await store.bind(account) : store.token()
    const pageId = npmContextPageId(document.route)
    if (pageId) {
      if (!(await capturePage(document, pageId, token, cancelled))) {
        return
      }
    }
    if (!account) {
      return
    }
    const bound = token
    await collectCatalog()
    async function collectCatalog() {
      const previous = await store.read()
      if (!refresh && reusePrevious(previous)) {
        return
      }
      const cursor =
        previous.cursor &&
        previous.cursor.account === account &&
        previous.cursor.pending.length
          ? previous.cursor
          : undefined
      const result = await collectNpmInventory({
        ...transport,
        cancelled: () =>
          !activationEnabled() ||
          revision !== cancelledRevision ||
          !store.current(bound) ||
          documents.get(document.tabId) !== document,
        cursor,
        now: Date.now,
        progress: async checkpoint => {
          await store.update(bound, value => {
            if (
              revision !== cancelledRevision ||
              documents.get(document.tabId) !== document
            ) {
              return
            }
            value.cursor = checkpoint
            value.collectionDocument = document
            value.state = 'collecting'
          })
        },
      })
      if (
        result.state === 'cancelled' ||
        revision !== cancelledRevision ||
        !store.current(bound) ||
        !(await live(document))
      ) {
        return
      }
      if (result.state === 'auth') {
        await store.invalidate()
        await store.update(store.token(), value => {
          value.lastError = 'authentication-changed'
          value.state = 'error'
        })
        return
      }
      await store.update(bound, value => {
        value.cursor = result
        value.collectionDocument =
          result.state === 'complete' ? undefined : document
        value.observedAt = Date.now()
        value.state = result.state === 'complete' ? 'complete' : 'partial'
        value.lastError =
          result.state === 'complete' || result.state === 'partial'
            ? undefined
            : result.state
        value.records = value.records.filter(record => record.document)
        for (const entry of result.entries) {
          value.records.push({
            account: entry.principal,
            complete: entry.complete && entry.principal === account,
            context: entry.context,
            diagnostics: entry.diagnostics,
            epoch: bound.epoch,
            observedAt: value.observedAt,
            pageId: entry.id,
            recognized: entry.recognized,
            resource: entry.account,
            source: 'catalog',
            ...(result.state === 'complete' ? {} : { document }),
          })
        }
      })
    }
  }

  function reusePrevious(previous: Awaited<ReturnType<typeof store.read>>) {
    if (
      previous.lastError &&
      previous.lastError !== 'context-unavailable' &&
      previous.lastError !== 'projection-budget'
    ) {
      return true
    }
    return (
      previous.observedAt &&
      Date.now() - previous.observedAt < NPM_CONTEXT_LIMITS.freshnessMs
    )
  }

  function enqueue(document: NpmContextDocument, refresh = false) {
    const revision = cancelledRevision
    const key = `${document.tabId}:${document.documentId}:${document.route}:${revision}`
    if (!refresh && deduplication.has(key)) {
      return queue
    }
    documents.set(document.tabId, document)
    deduplication.add(key)
    if (deduplication.size > 128) {
      deduplication.delete(deduplication.values().next().value!)
    }
    queue = queue
      .then(() => capture(document, { refresh, revision }))
      .catch(async () => {
        if (
          revision !== cancelledRevision ||
          documents.get(document.tabId) !== document
        ) {
          return
        }
        await store
          .update(store.token(), value => {
            value.state = 'error'
            value.lastError = 'capture-failed'
          })
          .catch(() => undefined)
      })
    return queue
  }

  async function visit(sender: NpmContextSender) {
    if (!activationEnabled()) {
      return
    }
    const revision = cancelledRevision
    const document = await validateNpmContextSender(chrome, sender)
    if (document && revision === cancelledRevision && activationEnabled()) {
      await enqueue(document)
    }
  }

  async function tabVisit(tabId: number, refresh = false, wait = true) {
    if (!activationEnabled()) {
      if (refresh) {
        throw new Error('BROWSER_BRIDGE_DISABLED')
      }
      return
    }
    const revision = cancelledRevision
    const tab = await chrome.tabs.get(tabId)
    if (!activationEnabled()) {
      return
    }
    const route = npmContextRoute(tab.url)
    if (!route || tab.incognito) {
      return
    }
    const { 0: injection } = await chrome.scripting.executeScript({
      func: () => location.href,
      target: { tabId },
      world: 'ISOLATED',
    })
    if (
      revision !== cancelledRevision ||
      !activationEnabled() ||
      !injection.documentId ||
      npmContextRoute(injection.result) !== route
    ) {
      return
    }
    const queued = enqueue(
      {
        documentId: injection.documentId,
        route,
        tabId,
        windowId: tab.windowId,
      },
      refresh,
    )
    if (wait) {
      await queued
    }
  }

  async function removeTab(tabId: number) {
    if (!activationEnabled()) {
      return
    }
    documents.delete(tabId)
    for (const key of deduplication) {
      if (key.startsWith(`${tabId}:`)) {
        deduplication.delete(key)
      }
    }
    await ready
    await store.removeDocument(tabId)
  }

  async function clear() {
    if (!activationEnabled()) {
      throw new Error('BROWSER_BRIDGE_DISABLED')
    }
    cancelledRevision += 1
    deduplication.clear()
    await ready
    await store.invalidate()
    return read()
  }

  async function read() {
    await ready
    const session = await store.read()
    const { collectionDocument, cursor, records, ...sessionStatus } = session
    const selected: NpmContextObservation[] = []
    let bytes = 0
    for (const record of records) {
      bytes += new TextEncoder().encode(JSON.stringify(record)).byteLength
      if (bytes > 192 * 1024) {
        break
      }
      selected.push(record)
    }
    return {
      __proto__: null,
      ...sessionStatus,
      freshness:
        !session.lastError &&
        session.observedAt &&
        Date.now() - session.observedAt < NPM_CONTEXT_LIMITS.freshnessMs
          ? 'fresh'
          : 'stale',
      pending: cursor?.pending.length ?? 0,
      records: selected,
      source: 'session',
      tabId: collectionDocument?.tabId,
      truncated: selected.length !== records.length,
    }
  }

  async function status() {
    const { records, ...summary } = await read()
    return {
      ...summary,
      __proto__: null,
      recordCount: records.length,
      stale: summary.freshness === 'stale',
      tabId: documents.keys().next().value as number | undefined,
    }
  }

  function register() {
    async function enumerateOpenTabs() {
      const startupRevision = cancelledRevision
      await ready
      await (activation.initialize ?? (async () => activationEnabled()))()
      if (!activationEnabled()) {
        return
      }
      const tabs = await chrome.tabs.query({
        url: ['https://www.npmjs.com/*'],
      })
      for (const tab of tabs) {
        if (!activationEnabled() || startupRevision !== cancelledRevision) {
          break
        }
        if (typeof tab.id === 'number' && !tab.incognito) {
          await tabVisit(tab.id)
        }
      }
    }
    chrome.runtime.onMessage.addListener((message, sender) => {
      if (message['type'] === 'npm-context-visit') {
        void visit(sender).catch(() => undefined)
      }
    })
    chrome.tabs.onUpdated.addListener((tabId, change) => {
      if (change.url || change.status === 'complete') {
        void removeTab(tabId)
          .then(() => tabVisit(tabId))
          .catch(() => undefined)
      }
    })
    chrome.tabs.onRemoved.addListener(tabId => {
      void removeTab(tabId).catch(() => undefined)
    })
    activation.subscribe?.(enabled => {
      if (enabled) {
        void enumerateOpenTabs().catch(() => undefined)
      } else {
        cancelledRevision += 1
        documents.clear()
        deduplication.clear()
      }
    })
    void enumerateOpenTabs().catch(() => undefined)
  }
  return {
    __proto__: null,
    clear,
    read,
    register,
    removeTab,
    status,
    tabVisit,
    visit,
  }
}

let activeController: ReturnType<typeof createNpmContextController> | undefined

export function registerNpmContextCapture(
  options?:
    | {
        activation?:
          | {
              enabled: () => boolean
              initialize: () => Promise<boolean>
              subscribe?:
                | ((listener: (enabled: boolean) => void) => void)
                | undefined
            }
          | undefined
        chrome?: BrowserBridgeChrome | undefined
      }
    | undefined,
) {
  const opts = { __proto__: null, ...options }
  if (!activeController) {
    activeController = createNpmContextController(
      opts.chrome ?? extensionChrome,
      opts.activation ?? {
        enabled: browserActivationEnabled,
        initialize: initializeBrowserActivation,
        subscribe: onBrowserActivationChange,
      },
    )
    activeController.register()
  }
  return activeController
}

export async function readNpmContext() {
  return registerNpmContextCapture().read()
}

export async function statusNpmContext() {
  return registerNpmContextCapture().status()
}

export async function clearNpmContext() {
  return registerNpmContextCapture().clear()
}

export async function refreshNpmContext(tabId: number) {
  const controller = registerNpmContextCapture()
  await controller.tabVisit(tabId, true, false)
  return controller.status()
}
