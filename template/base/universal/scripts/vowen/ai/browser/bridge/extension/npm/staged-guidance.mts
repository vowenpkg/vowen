import { extensionChrome } from '../chrome.mts'
import { fetchNpmContextPage } from './context/transport.mts'
import { npmIdentityMatches, readNpmIdentity } from './identity.mts'
import { projectInventoryContext } from '../../../../../registry/npm/account/inventory/projection.mts'
import type { BrowserBridgeSession } from '../types.mts'
import type { InventoryResponse } from '../../../../../registry/npm/account/inventory/types.mts'

type StagedGuidanceSession = Pick<
  BrowserBridgeSession,
  'tabId' | 'windowId' | 'target' | 'stagedApproval'
>

function stagedRouteMatches(url: string | undefined, target: URL): boolean {
  if (!url) {
    return false
  }
  const current = new URL(url)
  return (
    current.origin === 'https://www.npmjs.com' &&
    current.origin === target.origin &&
    current.pathname === target.pathname
  )
}

async function stagedGuidanceRead(
  session: StagedGuidanceSession,
  pathname: string,
): Promise<InventoryResponse | undefined> {
  const documentId = session.stagedApproval?.documentId
  if (!documentId) {
    return undefined
  }
  const { 0: observation } = await extensionChrome.scripting.executeScript({
    args: [pathname],
    func: fetchNpmContextPage,
    target: { tabId: session.tabId, documentIds: [documentId] },
    world: 'ISOLATED',
  })
  return observation?.documentId === documentId &&
    observation.result.state === 'ok'
    ? observation.result
    : undefined
}

function stagedReceiptMatches(context: unknown, stageId: string): boolean {
  const projected = projectInventoryContext('staged-packages', context)
  return (
    projected.recognized &&
    projected.diagnostics.every(
      diagnostic => diagnostic === 'staged-pagination-unproven',
    ) &&
    projected.context['approvedStageId'] === stageId &&
    projected.context['failedApproveStageId'] !== stageId
  )
}

export async function npmStagedApprovalConfirmed(
  session: StagedGuidanceSession,
): Promise<boolean> {
  const expected = session.stagedApproval
  if (!expected?.documentId) {
    return false
  }
  const target = new URL(session.target)
  const tab = await extensionChrome.tabs.get(session.tabId)
  if (
    tab.pendingUrl ||
    tab.windowId !== session.windowId ||
    !stagedRouteMatches(tab.url, target)
  ) {
    return false
  }
  const identity = await readNpmIdentity(extensionChrome, session.tabId, {
    expectedDocumentId: expected.documentId,
    expectedAccount: expected.account,
  })
  if (identity?.principal !== expected.account) {
    return false
  }
  const result = await stagedGuidanceRead(session, target.pathname)
  if (!result) {
    return false
  }
  const currentTab = await extensionChrome.tabs.get(session.tabId)
  if (
    currentTab.pendingUrl ||
    currentTab.windowId !== tab.windowId ||
    currentTab.url !== tab.url
  ) {
    return false
  }
  const finalIdentity = await readNpmIdentity(extensionChrome, session.tabId, {
    expectedDocumentId: expected.documentId,
    expectedAccount: expected.account,
  })
  return (
    npmIdentityMatches(identity, finalIdentity) &&
    stagedReceiptMatches(result.context, expected.stageId)
  )
}
