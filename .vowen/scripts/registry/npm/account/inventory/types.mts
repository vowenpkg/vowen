import type { AccountPosture } from '../inventory.mts'

export interface InventoryRequest {
  pageId: string
  account: string
}

export interface InventoryResponse {
  state: 'ok' | 'auth' | 'challenge' | 'error' | 'rate-limited'
  status: number
  context?: unknown | undefined
  principal?: string | undefined
  authenticatedAccount?: string | undefined
  complete?: boolean | undefined
  recognized?: boolean | undefined
}

export interface InventoryProjection {
  context: Record<string, unknown>
  recognized: boolean
  complete: boolean
  diagnostics: string[]
}

export interface CollectedInventoryPage extends InventoryProjection {
  id: string
  account: string
  principal?: string | undefined
  status: number
  url: string
  error?: string | undefined
}

export interface InventoryCursor {
  account: string
  entries: CollectedInventoryPage[]
  pending: InventoryRequest[]
  startedAt: number
}

export interface NpmInventoryResult extends InventoryCursor {
  collectedAt: string
  state:
    | 'complete'
    | 'partial'
    | 'auth'
    | 'challenge'
    | 'error'
    | 'rate-limited'
    | 'cancelled'
  posture: AccountPosture | undefined
  findings: string[]
}

export interface InventoryCollectorConfig {
  transport: (request: InventoryRequest) => Promise<InventoryResponse>
  identity: () => Promise<string | undefined>
  now: () => number
  cancelled?: (() => boolean) | undefined
  progress?: ((cursor: InventoryCursor) => Promise<void> | void) | undefined
  cursor?: InventoryCursor | undefined
  maxPages?: number | undefined
  maxDurationMs?: number | undefined
}
