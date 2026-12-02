import type { CiFixAggregateSnapshot } from '../snapshot.mts'

export interface CiFixStoredSnapshot {
  readonly blobSha: string
  readonly snapshot: CiFixAggregateSnapshot
}

export interface CiFixStoreOperation {
  readonly operationId: string
  readonly requestDigest: string
}

export interface CiFixGithubStoreConfig {
  readonly repository: string
  readonly repositoryId: number
  readonly branch: string
  readonly path: string
  readonly controllerAppId: number
  readonly controllerInstallationId: number
}

export interface CiFixGithubIdentity {
  readonly repository: string
  readonly repositoryId: number
  readonly appId: number
  readonly installationId: number
}

export interface CiFixGithubRequest {
  readonly method: 'GET' | 'PUT'
  readonly endpoint: string
  readonly body?: unknown | undefined
}

export interface CiFixGithubResponse {
  readonly status: number
  readonly data: unknown
}

export interface CiFixGithubTransport {
  identity(): Promise<CiFixGithubIdentity>
  request(request: CiFixGithubRequest): Promise<CiFixGithubResponse>
}

export type CiFixStoreResult =
  | {
      readonly status: 'committed'
      readonly value: CiFixStoredSnapshot
      readonly reconciled: boolean
    }
  | { readonly status: 'conflict' }
  | { readonly status: 'unknown' }
  | { readonly status: 'rejected'; readonly reason: string }
