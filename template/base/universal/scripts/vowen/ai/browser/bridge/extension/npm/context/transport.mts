import type { BrowserBridgeChrome } from '../../chrome.mts'
import {
  SETTINGS_PAGES,
  settingsPageUrl,
} from '../../../../../../registry/npm/account/inventory.mts'
import type {
  InventoryRequest,
  InventoryResponse,
} from '../../../../../../registry/npm/account/inventory/types.mts'
import { NPM_CONTEXT_ORIGIN } from './types.mts'
import type { NpmContextDocument } from './types.mts'
import { npmIdentityMatches, readNpmIdentity } from '../identity.mts'

let lastNpmContextRequest = 0

export async function fetchNpmContextPage(
  pathname: string,
): Promise<InventoryResponse> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  let status = 0
  function validEndpoint(expected: URL) {
    return (
      expected.origin === location.origin &&
      !expected.search &&
      !expected.hash &&
      /^\/settings\/[^/]+\/(?:billing|profile|staged-packages|teams)$/.test(
        expected.pathname,
      )
    )
  }
  function parseResponseBody(body: string): InventoryResponse {
    if (/verify you are human|just a moment|cloudflare/i.test(body)) {
      return { state: 'challenge', status }
    }
    const parsed: unknown = JSON.parse(body)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { state: 'error', status }
    }
    const envelope = parsed as Record<string, unknown>
    const context = (envelope['context'] || envelope) as Record<string, unknown>
    return { state: 'ok', status, context }
  }
  try {
    if (location.origin !== 'https://www.npmjs.com') {
      return { state: 'error', status: 0 }
    }
    const expected = new URL(pathname, location.origin)
    if (!validEndpoint(expected)) {
      return { state: 'error', status: 0 }
    }
    // oxlint-disable-next-line keel/no-fetch-prefer-http-request -- signed-in reads require the isolated browser world's cookie transport
    const response = await fetch(expected.href, {
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      headers: { Accept: 'application/json', 'x-spiferack': '1' },
      signal: controller.signal,
    })
    status = response.status
    if (response.url !== expected.href || response.redirected) {
      return { state: 'error', status }
    }
    if (status === 401 || status === 403) {
      return { state: 'auth', status }
    }
    if (status === 429) {
      return { state: 'rate-limited', status }
    }
    if (!response.ok || !response.body) {
      return { state: 'error', status }
    }
    const decoder = new TextDecoder()
    let size = 0
    let body = ''
    // An early return inside `for await` returns the iterator, which
    // cancels the stream — the reader.cancel() call it replaces.
    for await (const chunk of response.body) {
      size += chunk.byteLength
      if (size > 1024 * 1024) {
        controller.abort()
        return { state: 'error', status }
      }
      body += decoder.decode(chunk, { stream: true })
    }
    body += decoder.decode()
    return parseResponseBody(body)
  } catch {
    return { state: 'error', status }
  } finally {
    clearTimeout(timer)
  }
}

export function createNpmContextTransport(
  chrome: BrowserBridgeChrome,
  document: NpmContextDocument,
  cancelled: () => boolean,
) {
  const startedAt = Date.now()
  let requests = 0
  async function request(pathname: string): Promise<InventoryResponse> {
    const delay = Math.min(
      1000,
      Math.max(0, 1000 - (Date.now() - lastNpmContextRequest)),
    )
    if (delay) {
      await new Promise<void>(resolve => setTimeout(resolve, delay))
    }
    if (cancelled() || requests >= 32 || Date.now() - startedAt >= 60_000) {
      return { state: 'error', status: 0 }
    }
    requests += 1
    lastNpmContextRequest = Date.now()
    const before = await readNpmIdentity(chrome, document.tabId, {
      expectedDocumentId: document.documentId,
    })
    if (
      !before ||
      before.document.route !== document.route ||
      before.document.windowId !== document.windowId
    ) {
      return { state: 'auth', status: 0 }
    }
    const { 0: injection } = await chrome.scripting.executeScript({
      args: [pathname],
      func: fetchNpmContextPage,
      target: { tabId: document.tabId, documentIds: [document.documentId] },
      world: 'ISOLATED',
    })
    if (cancelled() || injection.documentId !== document.documentId) {
      return { state: 'error', status: 0 }
    }
    const after = await readNpmIdentity(chrome, document.tabId, {
      expectedDocumentId: document.documentId,
    })
    if (cancelled() || !npmIdentityMatches(before, after)) {
      return { state: 'auth', status: 0 }
    }
    return injection.result.state === 'ok'
      ? { ...injection.result, principal: before.principal }
      : injection.result
  }
  async function identity() {
    if (cancelled() || Date.now() - startedAt >= 60_000) {
      return undefined
    }
    const result = await readNpmIdentity(chrome, document.tabId, {
      expectedDocumentId: document.documentId,
    })
    return !cancelled() &&
      result?.document.route === document.route &&
      result.document.windowId === document.windowId
      ? result.principal
      : undefined
  }
  async function transport(input: InventoryRequest) {
    const page = SETTINGS_PAGES.find(candidate => candidate.id === input.pageId)
    if (!page || !/^[a-z0-9][a-z0-9._-]{0,213}$/i.test(input.account)) {
      return { __proto__: null, state: 'error' as const, status: 0 }
    }
    return request(
      settingsPageUrl(NPM_CONTEXT_ORIGIN, page, input.account).slice(
        NPM_CONTEXT_ORIGIN.length,
      ),
    )
  }
  return { __proto__: null, identity, transport }
}
