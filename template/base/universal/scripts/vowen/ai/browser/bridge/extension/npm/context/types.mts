import type { InventoryCursor } from '../../../../../../registry/npm/account/inventory/types.mts'

export const NPM_CONTEXT_KEY = 'keel.npm-context.v1'
export const NPM_CONTEXT_ORIGIN = 'https://www.npmjs.com'
export const NPM_CONTEXT_LIMITS = {
  __proto__: null,
  aggregateBytes: 2 * 1024 * 1024,
  freshnessMs: 5 * 60_000,
  idleMs: 30 * 60_000,
  pageBytes: 128 * 1024,
  records: 128,
}

export interface NpmContextDocument {
  documentId: string
  route: string
  tabId: number
  windowId: number
}

export interface NpmContextObservation {
  account?: string | undefined
  complete: boolean
  context: Record<string, unknown>
  diagnostics?: string[] | undefined
  document?: NpmContextDocument | undefined
  epoch: number
  observedAt: number
  pageId: string
  recognized: boolean
  resource: string
  source?: 'catalog' | 'page' | undefined
}

export interface NpmContextSession {
  account?: string | undefined
  collectionVersion: 1
  collectionDocument?: NpmContextDocument | undefined
  cursor?: InventoryCursor | undefined
  epoch: number
  generation: number
  lastError?: string | undefined
  observedAt: number
  records: NpmContextObservation[]
  revision: number
  schemaVersion: 1
  state:
    | 'empty'
    | 'collecting'
    | 'complete'
    | 'partial'
    | 'interrupted'
    | 'error'
}

export interface NpmContextStorage {
  get(key: string): Promise<Record<string, unknown>>
  getBytesInUse(key: string): Promise<number>
  set(values: Record<string, unknown>): Promise<void>
  setAccessLevel(options: { accessLevel: 'TRUSTED_CONTEXTS' }): Promise<void>
}

export interface NpmContextToken {
  epoch: number
  generation: number
}

export interface NpmContextSender {
  documentId?: string | undefined
  frameId?: number | undefined
  id?: string | undefined
  tab?:
    | {
        id?: number | undefined
        incognito?: boolean | undefined
        url?: string | undefined
        windowId: number
      }
    | undefined
  url?: string | undefined
}
