import type { BrowserBridgeInput, BrowserBridgeSession } from '../types.mts'
import { extensionChrome } from '../chrome.mts'
import type { BrowserBridgeTab } from '../chrome.mts'
import { ownedTab } from '../state.mts'
import type { NpmIdentity } from './identity.mts'
import { npmStagedRead } from './read.mts'
import {
  npmIdentityMatches,
  readNpmIdentity,
  sampleNpmIdentityMenu,
} from './identity.mts'

export function clickExactStagedApproveControl(target: {
  account: string
  packageName: string
  singleStage: boolean
  version: string
}) {
  if (
    location.origin !== 'https://www.npmjs.com' ||
    location.pathname !==
      `/settings/${encodeURIComponent(target.account)}/staged-packages`
  ) {
    return { __proto__: null, state: 'wrong-page' }
  }
  const visible = (element: Element) => element.getClientRects().length > 0
  const controls = [
    ...document.querySelectorAll<HTMLElement>(
      'button,[role="button"],input[type="submit"]',
    ),
  ].filter(element => {
    const label =
      element.getAttribute('aria-label') ||
      (element instanceof HTMLInputElement
        ? element.value
        : element.textContent) ||
      ''
    return (
      visible(element) &&
      !element.hasAttribute('disabled') &&
      label.trim().toLowerCase() === 'approve'
    )
  })
  const scoped = controls.filter(control => {
    const row = control.closest('tr,[role="row"],li,article,section')
    const text = row?.textContent ?? ''
    return text.includes(target.packageName) && text.includes(target.version)
  })
  const matching =
    scoped.length > 0 ? scoped : target.singleStage ? controls : []
  if (matching.length !== 1) {
    return {
      __proto__: null,
      state: matching.length > 1 ? 'ambiguous' : 'unsupported',
    }
  }
  matching[0]!.click()
  return { __proto__: null, state: 'clicked' }
}

function recordStagedApproval(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
  result:
    | {
        documentId?: string | undefined
        result?: { state?: string | undefined } | undefined
      }
    | undefined,
): void {
  if (
    result?.result?.state === 'clicked' &&
    result.documentId &&
    input.stageId
  ) {
    session.stagedApproval = {
      account: input.account,
      documentId: result.documentId,
      stageId: input.stageId,
    }
  }
}

export async function npmStagedApprove(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  const tab = await ownedTab(session)
  const target = {
    account: input.account,
    packageName: input.packageName,
    version: input.version ?? '',
  }
  if (!stagedApprovalPageValid(tab, session.target, target.account)) {
    return { __proto__: null, state: 'wrong-page' }
  }
  const identity = await prepareStagedIdentity(session, target.account)
  if (!identity || identity.document.windowId !== session.windowId) {
    return { __proto__: null, state: 'auth' }
  }
  const listing = await npmStagedRead(session, {
    packageFilter: '',
  } as BrowserBridgeInput)
  if (
    listing?.state !== 'ok' ||
    listing.scope !== target.account ||
    !Array.isArray(listing.tarballs)
  ) {
    return { __proto__: null, state: listing?.state ?? 'auth' }
  }
  const matches = listing.tarballs.filter(
    entry =>
      entry.id === input.stageId &&
      entry.packageName === target.packageName &&
      entry.version === target.version &&
      entry.shasum?.toLowerCase() === input.shasum?.toLowerCase(),
  )
  const sameVersion = listing.tarballs.filter(
    entry =>
      entry.packageName === target.packageName &&
      entry.version === target.version,
  )
  if (matches.length !== 1 || sameVersion.length !== 1) {
    return { __proto__: null, state: 'stage-mismatch' }
  }
  return executeStagedApproval(session, input, identity, {
    ...target,
    singleStage: listing.tarballs.length === 1 && listing.total === 1,
  })
}

function stagedApprovalPageValid(
  tab: BrowserBridgeTab,
  fallback: string,
  account: string,
): boolean {
  const page = new URL(tab.url ?? fallback)
  return (
    !tab.pendingUrl &&
    page.origin === 'https://www.npmjs.com' &&
    page.pathname === `/settings/${encodeURIComponent(account)}/staged-packages`
  )
}

async function executeStagedApproval(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
  identity: NpmIdentity,
  target: {
    account: string
    packageName: string
    version: string
    singleStage: boolean
  },
) {
  await ownedTab(session)
  const finalIdentity = await readNpmIdentity(extensionChrome, session.tabId, {
    expectedDocumentId: identity.document.documentId,
    expectedAccount: target.account,
  })
  if (!npmIdentityMatches(identity, finalIdentity)) {
    return { __proto__: null, state: 'auth' }
  }
  const { 0: result } = await extensionChrome.scripting.executeScript({
    args: [target],
    target: {
      tabId: session.tabId,
      documentIds: [identity.document.documentId],
    },
    func: clickExactStagedApproveControl,
  })
  recordStagedApproval(session, input, result)
  return result?.result ?? { __proto__: null, state: 'unsupported' }
}

async function prepareStagedIdentity(
  session: BrowserBridgeSession,
  account: string,
) {
  const { 0: preparation } = await extensionChrome.scripting.executeScript({
    args: [{ prepare: true, expectedAccount: account }],
    func: sampleNpmIdentityMenu,
    target: { tabId: session.tabId },
    world: 'ISOLATED',
  })
  if (!preparation?.documentId) {
    return undefined
  }
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const identity = await readNpmIdentity(extensionChrome, session.tabId, {
      expectedDocumentId: preparation.documentId,
      expectedAccount: account,
    })
    if (identity) {
      return identity
    }
    if (attempt < 3) {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  return undefined
}
