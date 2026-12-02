export interface TrustedPublisherPermissionBinding {
  id: string
  provider: 'github'
  repositoryOwner: string
  repositoryName: string
  workflowFilename: string
  environmentName: string
  permissions: readonly string[]
}

export type TrustedPublisherPermissionResult =
  | {
      state: 'verified'
      verified: true
      mutated: boolean
      current: TrustedPublisherPermissionBinding
    }
  | { state: 'blocked'; verified: false; mutated: false; reason: string }
  | { state: 'challenge'; verified: false; mutated: boolean; reason: string }
  | { state: 'unknown'; verified: false; mutated: true; reason: string }
