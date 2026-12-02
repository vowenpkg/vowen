import type { HostMemorySnapshot } from './memory/host.mts'

export const MAX_RESOURCE_PROBE_COUNT = 48
export const MAX_RESOURCE_PROCESS_COUNT = 4096
export const MAX_RESOURCE_CONSUMER_REPORT_COUNT = 10
export const HIGH_RESOURCE_DESCRIPTOR_COUNT = 256
export const MIN_RESOURCE_ORPHAN_AGE_MS = 30 * 60 * 1000
export const MAX_RESOURCE_SWEEP_BUDGET_MS = 60_000

export type ResourceRole =
  | 'chrome-devtools-mcp'
  | 'fff-mcp'
  | 'firewall-child-fixture'
  | 'unknown'

export interface ResourceProcess {
  readonly ageMs: number
  readonly command: string
  readonly cwd?: string | undefined
  readonly pid: number
  readonly ppid: number
  readonly rssKb: number
  readonly startId: string
  readonly state: string
  readonly tty: string
  readonly uid: number
}

export interface ResourceDescriptorProbe {
  readonly alternateTransportDisconnected: boolean
  readonly input: 'connected' | 'disconnected' | 'unknown'
  readonly openFileCount?: number | undefined
  readonly ok: boolean
  readonly outputDisconnected: boolean
}

export interface ResourceClaims {
  readonly ok: boolean
  readonly paths: readonly string[]
}

export interface ResourceInventory {
  readonly activeRuns: ReadonlySet<number>
  readonly activeRunsOk: boolean
  readonly claims: ResourceClaims
  readonly complete: boolean
  readonly descriptors: ReadonlyMap<number, ResourceDescriptorProbe>
  readonly errors: readonly string[]
  readonly host: HostMemorySnapshot
  readonly processes: readonly ResourceProcess[]
  readonly uid: number
}

export interface ResourceProcessReport {
  readonly executable: string
  readonly openFileCount?: number | undefined
  readonly pid: number
  readonly role: ResourceRole
  readonly rssKb: number
  readonly startId: string
}

export interface ResourceProtectedReport extends ResourceProcessReport {
  readonly reason: string
}

export interface ResourceSweepReport {
  candidate: ResourceProcessReport[]
  duplicate: Array<{ count: number; role: ResourceRole }>
  highDescriptorConsumers: ResourceProcessReport[]
  errors: string[]
  exited: ResourceProcessReport[]
  host: HostMemorySnapshot
  largestConsumers: ResourceProcessReport[]
  polls?: number | undefined
  protected: ResourceProtectedReport[]
  protectedWaitExpired?: boolean | undefined
  sampledRssKb: number
  selected: ResourceProcessReport[]
  signalled: Array<{ pid: number; signal: 'SIGKILL' | 'SIGTERM' }>
  survivors: ResourceProcessReport[]
  system: ResourceProcessReport[]
  timedOut: boolean
  unknown: ResourceProcessReport[]
  zombie: ResourceProcessReport[]
}

export interface ResourceSweepOptions {
  readonly budgetMs?: number | undefined
  readonly fix?: boolean | undefined
  readonly repoRoot?: string | undefined
}

export interface ResourceSweepParseResult {
  readonly budgetMs?: number | undefined
  readonly fix: boolean
}

export interface ResourceSweepDependencies {
  readonly now?: (() => number) | undefined
  readonly readInventory?:
    | ((
        repoRoot: string,
        options?: { deadline?: number | undefined } | undefined,
      ) => ResourceInventory)
    | undefined
  readonly signal?:
    | ((pid: number, signal: 'SIGKILL' | 'SIGTERM') => void)
    | undefined
  readonly sleep?: ((ms: number) => Promise<void>) | undefined
}
