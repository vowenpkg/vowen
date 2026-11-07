import type { BrowserBridgeChrome, BrowserBridgeTab } from '../chrome.mts'
import type { BrowserBridgeActionResult } from '../types.mts'
import type { NpmContextDocument } from './context/types.mts'
import { captureNpmDocument, npmContextRoute } from './context/capture.mts'
import {
  inventoryPrincipal,
  projectInventoryContext,
} from '../../../../../registry/npm/account/inventory/projection.mts'
import { inventoryOwnValue } from '../../../../../registry/npm/account/inventory/redaction.mts'

export interface NpmIdentity {
  principal: string
  document: NpmContextDocument
  context: Record<string, unknown>
}
export interface NpmMenuIdentity extends BrowserBridgeActionResult {
  state: string
  principal?: string | undefined
  profilePath?: string | undefined
  route?: string | undefined
  advanced?: boolean | undefined
  challenge?: string | undefined
}

export function sampleNpmIdentityMenu(
  options: {
    prepare?: boolean | undefined
    expectedAccount?: string | undefined
  } = {},
): NpmMenuIdentity {
  const { prepare = false, expectedAccount = '' } = options
  const unavailable = { __proto__: null, state: 'unavailable' }
  function findMenu() {
    const buttons = document.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Profile menu"]',
    )
    if (buttons.length !== 1) {
      return undefined
    }
    const button = buttons[0]!
    const nav = button.closest('nav')
    if (
      !nav ||
      button.closest('main,article,[role="main"]') ||
      !button.getClientRects().length
    ) {
      return undefined
    }
    return { __proto__: null, button, nav }
  }
  function readChoice(nav: Element) {
    const anchors = nav.querySelectorAll<HTMLAnchorElement>('a[href]')
    if (anchors.length > 32) {
      return undefined
    }
    function links(label: string) {
      return [...anchors].filter(
        anchor =>
          anchor.textContent?.trim() === label &&
          anchor.getClientRects().length > 0,
      )
    }
    function route(anchor: HTMLAnchorElement) {
      const target = new URL(anchor.href, location.href)
      return target.origin === location.origin &&
        !target.username &&
        !target.password &&
        !target.search &&
        !target.hash
        ? target.pathname
        : ''
    }
    const accounts = links('Account')
    const profiles = links('Profile')
    const signouts = links('Sign Out')
    if (
      accounts.length !== 1 ||
      profiles.length !== 1 ||
      signouts.length !== 1
    ) {
      return undefined
    }
    const match = /^\/settings\/([a-z0-9][a-z0-9._-]{0,213})\/profile$/i.exec(
      route(accounts[0]!),
    )
    const principal = match?.[1]
    if (
      !principal ||
      principal === 'self' ||
      route(profiles[0]!) !== `/~${principal}` ||
      route(signouts[0]!) !== '/logout'
    ) {
      return undefined
    }
    return {
      __proto__: null,
      principal,
      profilePath: route(accounts[0]!),
      accountLink: accounts[0]!,
    }
  }
  if (location.origin !== 'https://www.npmjs.com') {
    return unavailable
  }
  const menu = findMenu()
  if (!menu) {
    return unavailable
  }
  if (menu.button.getAttribute('aria-expanded') !== 'true') {
    if (!prepare) {
      return unavailable
    }
    menu.button.click()
    return { __proto__: null, state: 'preparing', advanced: true }
  }
  const choice = readChoice(menu.nav)
  if (!choice) {
    return unavailable
  }
  if (expectedAccount && choice.principal !== expectedAccount) {
    return { __proto__: null, state: 'mismatch', challenge: 'ambiguity' }
  }
  const route = `${location.pathname}${new URL(location.href).searchParams.get('activeTab') === 'versions' ? '?activeTab=versions' : ''}`
  return {
    __proto__: null,
    state: 'identified',
    principal: choice.principal,
    profilePath: choice.profilePath,
    route,
  }
}

export function npmIdentityMatches(
  before: NpmIdentity | undefined,
  after: NpmIdentity | undefined,
): boolean {
  return Boolean(
    before &&
    after &&
    inventoryPrincipal(before.principal) &&
    before.document.documentId &&
    before.principal === after.principal &&
    before.document.documentId === after.document.documentId &&
    before.document.tabId === after.document.tabId &&
    before.document.windowId === after.document.windowId &&
    before.document.route === after.document.route,
  )
}

interface NpmMenuObservation {
  documentId?: string | undefined
  result: NpmMenuIdentity
}
function npmMenuObservationValid(
  observation: NpmMenuObservation,
  expectedDocumentId?: string | undefined,
): boolean {
  return Boolean(
    observation.documentId &&
    (!expectedDocumentId || observation.documentId === expectedDocumentId) &&
    observation.result.state === 'identified' &&
    inventoryPrincipal(observation.result.principal) &&
    observation.result.profilePath &&
    observation.result.route,
  )
}
function npmIdentityTabMatches(
  initial: BrowserBridgeTab,
  current: BrowserBridgeTab,
  document: NpmContextDocument,
): boolean {
  return Boolean(
    current.url &&
    !current.incognito &&
    current.windowId === initial.windowId &&
    current.url === initial.url &&
    npmContextRoute(current.url) === document.route,
  )
}

function npmIdentityTabValid(tab: BrowserBridgeTab): boolean {
  return Boolean(
    !tab.incognito &&
    !tab.pendingUrl &&
    tab.url &&
    new URL(tab.url).origin === 'https://www.npmjs.com',
  )
}

export async function readNpmIdentity(
  chrome: BrowserBridgeChrome,
  tabId: number,
  options: {
    expectedDocumentId?: string | undefined
    expectedAccount?: string | undefined
  } = {},
): Promise<NpmIdentity | undefined> {
  const { expectedDocumentId, expectedAccount } = options
  try {
    const tab = await chrome.tabs.get(tabId)
    if (!npmIdentityTabValid(tab)) {
      return undefined
    }
    const { 0: before } = await chrome.scripting.executeScript({
      args: [{ expectedAccount }],
      func: sampleNpmIdentityMenu,
      target: {
        tabId,
        ...(expectedDocumentId ? { documentIds: [expectedDocumentId] } : {}),
      },
      world: 'ISOLATED',
    })
    if (!npmMenuObservationValid(before, expectedDocumentId)) {
      return undefined
    }
    const document = {
      documentId: before.documentId!,
      route: before.result.route!,
      tabId,
      windowId: tab.windowId,
    }
    const sampled = await captureNpmDocument(chrome, document)
    if (!sampled?.available || sampled.truncated) {
      return undefined
    }
    const projection = projectInventoryContext('profile', sampled.context)
    const principal = inventoryPrincipal(
      inventoryOwnValue(projection.context['user'], 'name'),
    )
    if (!principal || principal !== before.result.principal) {
      return undefined
    }
    const { 0: after } = await chrome.scripting.executeScript({
      args: [{ expectedAccount }],
      func: sampleNpmIdentityMenu,
      target: { tabId, documentIds: [document.documentId] },
      world: 'ISOLATED',
    })
    if (
      !npmMenuObservationValid(after, document.documentId) ||
      after.result.principal !== principal ||
      after.result.route !== document.route
    ) {
      return undefined
    }
    if (!npmIdentityTabMatches(tab, await chrome.tabs.get(tabId), document)) {
      return undefined
    }
    const identity = {
      __proto__: null,
      principal,
      document,
      context: projection.context,
    }
    return identity
  } catch {
    return undefined
  }
}

export function npmIdentityHasOrganization(
  identity: NpmIdentity,
  organization: string,
): boolean {
  if (!inventoryPrincipal(organization)) {
    return false
  }
  const projection = projectInventoryContext('profile', {
    memberships: identity.context['memberships'],
  })
  const memberships = inventoryOwnValue(
    projection.context['memberships'],
    'objects',
  )
  return (
    projection.complete &&
    Array.isArray(memberships) &&
    memberships.some(
      membership =>
        inventoryOwnValue(inventoryOwnValue(membership, 'org'), 'name') ===
        organization,
    )
  )
}
