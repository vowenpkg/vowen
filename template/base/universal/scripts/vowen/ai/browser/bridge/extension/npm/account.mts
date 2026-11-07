import type { BrowserBridgeInput, BrowserBridgeSession } from '../types.mts'
import { extensionChrome } from '../chrome.mts'
import { ownedTab } from '../state.mts'
import { SETTINGS_PAGES } from '../../../../../registry/npm/account/inventory.mts'
import {
  inventoryPrincipal,
  projectInventoryContext,
} from '../../../../../registry/npm/account/inventory/projection.mts'
import { createNpmContextTransport } from './context/transport.mts'
import { readNpmIdentity } from './identity.mts'
import type { InventoryResponse } from '../../../../../registry/npm/account/inventory/types.mts'

function projectAccountResponse(
  response: InventoryResponse,
  account: string,
  principal: string,
  pageId: string,
) {
  if (response.state !== 'ok') {
    return { __proto__: null, ...response, account }
  }
  if (response.principal && response.principal !== principal) {
    return { __proto__: null, state: 'auth', status: response.status }
  }
  const projection = projectInventoryContext(pageId, response.context)
  return {
    __proto__: null,
    ...response,
    ...projection,
    complete: projection.complete && response.principal === principal,
    authenticatedAccount: principal,
    account,
  }
}

export async function npmAccountReadPage(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  const tab = await ownedTab(session)
  if (!tab.url || new URL(tab.url).origin !== 'https://www.npmjs.com') {
    return { __proto__: null, state: 'error', status: 0 }
  }
  const page = SETTINGS_PAGES.find(candidate => candidate.id === input.pageId)
  if (!page) {
    return { __proto__: null, state: 'error', status: 0 }
  }
  const identity = await readNpmIdentity(extensionChrome, session.tabId)
  if (!identity) {
    return { __proto__: null, state: 'auth', status: 0 }
  }
  const principal = identity.principal
  const account =
    input.account === 'self' ? principal : inventoryPrincipal(input.account)
  if (!principal || !account) {
    return { __proto__: null, state: 'auth', status: 0 }
  }
  if (page.scope === 'user' && account !== principal) {
    return { __proto__: null, state: 'auth', status: 0 }
  }
  const transport = createNpmContextTransport(
    extensionChrome,
    identity.document,
    () => session.state !== 'active',
  )
  const response = await transport.transport({ pageId: page.id, account })
  await ownedTab(session)
  return projectAccountResponse(response, account, principal, page.id)
}
