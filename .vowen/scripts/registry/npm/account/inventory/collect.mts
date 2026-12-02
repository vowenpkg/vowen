import {
  hasTotpOnlyRecoveryRisk,
  readAccountPosture,
  SETTINGS_PAGES,
  settingsPageUrl,
} from '../inventory.mts'
import type { AccountPosture } from '../inventory.mts'
import { inventoryPrincipal, projectInventoryContext } from './projection.mts'
import type {
  CollectedInventoryPage,
  InventoryCollectorConfig,
  InventoryCursor,
  InventoryRequest,
  InventoryResponse,
  NpmInventoryResult,
} from './types.mts'

interface InventoryCollectionState extends InventoryCursor {
  state: NpmInventoryResult['state']
}

export function inventoryFindings(posture: AccountPosture): string[] {
  const findings: string[] = []
  if (hasTotpOnlyRecoveryRisk(posture)) {
    findings.push(
      'Two-factor is TOTP-only while npm has closed new TOTP enrollment. Register a WebAuthn key while the option is open.',
    )
  }
  if (posture.auditLogEnabled === false) {
    findings.push(
      'The audit log is off, so a publish or a stage promote leaves no record of who performed it.',
    )
  }
  return findings
}

function inventoryRequestAllowed(
  request: InventoryRequest,
  account: string,
  entries: CollectedInventoryPage[],
): boolean {
  const page = SETTINGS_PAGES.find(candidate => candidate.id === request.pageId)
  if (!page || !inventoryPrincipal(request.account)) {
    return false
  }
  if (page.scope === 'user') {
    return request.account === account
  }
  const profile = entries.find(
    entry =>
      entry.id === 'profile' && entry.account === account && entry.recognized,
  )
  return (
    !!profile &&
    readAccountPosture(profile.context).orgRoles.some(
      role => role.org === request.account,
    )
  )
}

function inventoryCheckpoint(
  collection: InventoryCollectionState,
): InventoryCursor {
  return {
    __proto__: null,
    account: collection.account,
    entries: collection.entries.slice(),
    pending: collection.pending.slice(),
    startedAt: collection.startedAt,
  } as InventoryCursor
}

function inventoryResponseState(
  response: InventoryResponse,
  account: string,
): NpmInventoryResult['state'] | undefined {
  const principal = inventoryPrincipal(response.principal)
  if ((principal && principal !== account) || response.state === 'auth') {
    return 'auth'
  }
  if (response.state !== 'ok') {
    return response.state
  }
  if (
    !Number.isInteger(response.status) ||
    response.status < 200 ||
    response.status >= 300
  ) {
    return 'error'
  }
  return undefined
}

function inventoryResponsePage(
  request: InventoryRequest,
  response: InventoryResponse,
): CollectedInventoryPage {
  const projection = projectInventoryContext(request.pageId, response.context)
  if (response.complete === false || response.recognized === false) {
    projection.complete = false
    if (response.recognized === false) {
      projection.recognized = false
    }
    projection.diagnostics.push('source-projection-incomplete')
  }
  const principal = inventoryPrincipal(response.principal)
  if (!principal) {
    projection.complete = false
    projection.diagnostics.push('identity-unbound')
  }
  const page = SETTINGS_PAGES.find(
    candidate => candidate.id === request.pageId,
  )!
  const id = page.scope === 'user' ? page.id : `${page.id}:${request.account}`
  return {
    __proto__: null,
    ...projection,
    account: request.account,
    id,
    principal,
    status: response.status,
    url: settingsPageUrl('https://www.npmjs.com', page, request.account),
  } as CollectedInventoryPage
}

function expandInventoryOrganizations(
  collection: InventoryCollectionState,
  entry: CollectedInventoryPage,
): void {
  if (
    entry.id !== 'profile' ||
    entry.account !== collection.account ||
    !entry.recognized
  ) {
    return
  }
  for (const role of readAccountPosture(entry.context).orgRoles) {
    if (!inventoryPrincipal(role.org)) {
      continue
    }
    const visited = collection.entries.some(
      existing => existing.id === `org-teams:${role.org}`,
    )
    const pending = collection.pending.some(
      existing =>
        existing.pageId === 'org-teams' && existing.account === role.org,
    )
    if (!visited && !pending) {
      collection.pending.push({ pageId: 'org-teams', account: role.org })
    }
  }
}

async function collectInventoryPage(
  config: InventoryCollectorConfig,
  collection: InventoryCollectionState,
): Promise<void> {
  const opts = { __proto__: null, ...config } as typeof config
  const request = collection.pending[0]!
  if (
    !inventoryRequestAllowed(request, collection.account, collection.entries)
  ) {
    collection.state = 'error'
    return
  }
  await opts.progress?.(inventoryCheckpoint(collection))
  const response = await opts.transport(request)
  if (opts.cancelled?.()) {
    collection.state = 'cancelled'
    return
  }
  const stopped = inventoryResponseState(response, collection.account)
  if (stopped) {
    collection.state = stopped
    return
  }
  const entry = inventoryResponsePage(request, response)
  collection.entries = [
    ...collection.entries.filter(existing => existing.id !== entry.id),
    entry,
  ]
  collection.pending.shift()
  expandInventoryOrganizations(collection, entry)
  await opts.progress?.(inventoryCheckpoint(collection))
}

async function collectInventoryPages(
  config: InventoryCollectorConfig,
  collection: InventoryCollectionState,
): Promise<void> {
  const opts = { __proto__: null, ...config } as typeof config
  const maxPages = Math.min(32, Math.max(0, opts.maxPages ?? 32))
  const duration = Math.min(60_000, Math.max(0, opts.maxDurationMs ?? 60_000))
  for (
    let count = 0;
    collection.pending.length &&
    count < maxPages &&
    opts.now() - collection.startedAt < duration;
    count += 1
  ) {
    if (opts.cancelled?.()) {
      collection.state = 'cancelled'
      return
    }
    await collectInventoryPage(config, collection)
    if (collection.state !== 'partial') {
      return
    }
  }
  if (inventoryPrincipal(await opts.identity()) !== collection.account) {
    collection.state = 'auth'
    return
  }
  if (
    !collection.pending.length &&
    collection.entries.length &&
    collection.entries.every(
      entry => entry.complete && entry.principal === collection.account,
    )
  ) {
    collection.state = 'complete'
  }
}

function collectedAccountPosture(
  collection: InventoryCollectionState,
): AccountPosture | undefined {
  const profile = collection.entries.find(
    entry =>
      entry.id === 'profile' &&
      entry.recognized &&
      entry.principal === collection.account,
  )
  return profile ? readAccountPosture(profile.context) : undefined
}

export async function collectNpmInventory(
  config: InventoryCollectorConfig,
): Promise<NpmInventoryResult> {
  const opts = { __proto__: null, ...config } as typeof config
  const collection: InventoryCollectionState = {
    account: '',
    startedAt: opts.now(),
    state: 'partial',
    entries: [],
    pending: [],
  }
  try {
    collection.account = inventoryPrincipal(await opts.identity()) ?? ''
    if (
      !collection.account ||
      (opts.cursor && opts.cursor.account !== collection.account)
    ) {
      collection.state = 'auth'
    } else {
      collection.entries = opts.cursor?.entries.slice(0, 128) ?? []
      collection.pending =
        opts.cursor?.pending.slice(0, 128) ??
        SETTINGS_PAGES.filter(page => page.scope === 'user').map(page => ({
          __proto__: null,
          pageId: page.id,
          account: collection.account,
        }))
      await collectInventoryPages(config, collection)
    }
  } catch {
    collection.state = 'error'
  }
  if (opts.cancelled?.()) {
    collection.state = 'cancelled'
  }
  if (collection.state === 'auth' || collection.state === 'cancelled') {
    collection.entries = []
    collection.pending = []
  }
  const posture = collectedAccountPosture(collection)
  return {
    __proto__: null,
    ...collection,
    collectedAt: new Date(opts.now()).toISOString(),
    findings: posture ? inventoryFindings(posture) : [],
    posture,
  } as NpmInventoryResult
}
