export type ActionsLockVersion = 'v0.0.2' | 'v0.0.3'

export interface ActionsLockDependency {
  readonly key: string
  readonly owner: string
  readonly repository: string
  readonly ref: string
  readonly commit: string
  readonly hostname: string
  readonly ownerId: number
  readonly repositoryId: number
  readonly uses: readonly string[]
}

export interface ActionsLock {
  readonly version: ActionsLockVersion
  readonly workflows: ReadonlyMap<string, readonly string[]>
  readonly dependencies: ReadonlyMap<string, ActionsLockDependency>
}

export type ActionsReferenceKind =
  | 'external-action'
  | 'reusable-workflow'
  | 'same-repository'
  | 'local-reusable-workflow'
  | 'local'
  | 'docker'
  | 'expression'
  | 'invalid'

export interface ActionsReference {
  readonly raw: string
  readonly kind: ActionsReferenceKind
  readonly key?: string | undefined
  readonly owner?: string | undefined
  readonly repository?: string | undefined
  readonly subpath?: string | undefined
  readonly ref?: string | undefined
  readonly reason?: string | undefined
}

export interface CoverageResult {
  readonly covered: boolean
  readonly workflow: string
  readonly missing: readonly string[]
  readonly error?: string | undefined
}
