export const BROWSER_JEV_OPERATIONS = [
  'CLICK',
  'TYPE_TEXT',
  'SELECT',
  'CHECK',
  'UNCHECK',
  'SCROLL',
  'WAIT',
  'DONE',
  'BLOCKED',
] as const

export type BrowserJevOperation = (typeof BROWSER_JEV_OPERATIONS)[number]
export type BrowserJevMode = 'off' | 'manual' | 'shadow' | 'advisory'

export interface BrowserJevCapabilities {
  readonly frames: boolean
  readonly keyboardWidgets: boolean
  readonly nestedScrolling: boolean
  readonly popups: boolean
  readonly shadowRoots: boolean
  readonly uploads: boolean
}

export interface BrowserJevGeometry {
  readonly height: number
  readonly width: number
  readonly x: number
  readonly y: number
}

export interface BrowserJevRawNode {
  readonly enabled: boolean
  readonly fieldType?: string | undefined
  readonly frameId: string
  readonly geometry: BrowserJevGeometry
  readonly hidden?: boolean | undefined
  readonly id: string
  readonly name: string
  readonly occluded?: boolean | undefined
  readonly options?: readonly string[] | undefined
  readonly role: string
  readonly scrollable?: boolean | undefined
  readonly selected?: boolean | undefined
  readonly sensitive?: boolean | undefined
  readonly text?: string | undefined
  readonly value?: string | undefined
}

export interface BrowserJevRawObservation {
  readonly activeTaskTab: boolean
  readonly capabilities: BrowserJevCapabilities
  readonly capturedAtMs: number
  readonly documentId: string
  readonly durationMs: number
  readonly freshnessToken: string
  readonly nodes: readonly BrowserJevRawNode[]
  readonly sessionId: string
  readonly sessionRevision: number
  readonly surface: 'browser-chrome' | 'extension' | 'page'
  readonly unsupported: readonly string[]
}

export interface BrowserJevNode {
  readonly enabled: boolean
  readonly frameId: string
  readonly geometry: BrowserJevGeometry
  readonly id: string
  readonly name: string
  readonly occluded: boolean
  readonly options: readonly string[]
  readonly role: string
  readonly scrollable: boolean
  readonly selected?: boolean | undefined
  readonly text?: string | undefined
  readonly value?: string | undefined
}

export interface BrowserJevObservation extends Omit<
  BrowserJevRawObservation,
  'nodes'
> {
  readonly excludedNodes: number
  readonly nodes: readonly BrowserJevNode[]
}

export interface BrowserJevPolicy {
  readonly confidenceThreshold: number
  readonly marginThreshold: number
  readonly maxElements: number
  readonly maxObservationBytes: number
  readonly maxObservationAgeMs: number
  readonly maxObservationMs: number
  readonly maxStringCharacters: number
  readonly maxTextCharacters: number
  readonly mode: BrowserJevMode
}

export interface BrowserJevSelection {
  readonly confidence: number
  readonly distribution: Readonly<Record<string, number>>
  readonly margin: number
  readonly operation?: BrowserJevOperation | undefined
  readonly reason: string
  readonly status: 'advice' | 'blocked' | 'manual-review' | 'unavailable'
  readonly targetId?: string | undefined
  readonly targetDistribution?: Readonly<Record<string, number>> | undefined
}

export interface BrowserJevPreparedAction {
  readonly documentId: string
  readonly freshnessToken: string
  readonly operation: BrowserJevOperation
  readonly sessionId: string
  readonly sessionRevision: number
  readonly targetId?: string | undefined
  readonly targetFrameId?: string | undefined
  readonly text?: string | undefined
}
