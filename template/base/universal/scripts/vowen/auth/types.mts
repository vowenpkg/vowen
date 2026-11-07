export const CREDENTIAL_PROFILE_SCHEMA_VERSION = 1 as const

export type CredentialScope = 'personal' | 'keel-security'

export type CredentialStorageKind =
  | 'managed-keychain'
  | 'sockeye'
  | (string & {})

export type CredentialSubjectKind = 'application' | 'service-account' | 'user'

export type CredentialVerificationState =
  | 'consumer-verified'
  | 'identity-verified'
  | 'selected'
  | 'stored'

export interface CredentialLocalPrincipal {
  readonly id: string
  readonly username: string
}

export interface CredentialSubject {
  readonly account: string
  readonly id?: string | undefined
  readonly kind: CredentialSubjectKind
}

export interface CredentialBinding {
  readonly definitionId: string
  readonly localPrincipal: CredentialLocalPrincipal
  readonly provider: string
  readonly purpose: string
  readonly realm: string
  readonly scope: CredentialScope
  readonly storage: CredentialStorageKind
  readonly subject: CredentialSubject
}

export interface CredentialAddress {
  readonly account: string
  readonly service: string
}

export interface CredentialIdentity {
  readonly provider: string
  readonly subject: CredentialSubject
  readonly verifiedAt?: string | undefined
}

export interface CredentialBindingRecord {
  readonly binding: CredentialBinding
  readonly bindingId: string
  readonly referenceRecordId?: string | undefined
  readonly state: CredentialVerificationState
}

export interface CredentialSelection {
  readonly bindingId: string
  readonly definitionId: string
}

export interface CredentialProfile {
  readonly bindings: readonly CredentialBindingRecord[]
  readonly identities: readonly CredentialIdentity[]
  readonly localPrincipal: CredentialLocalPrincipal
  readonly revision: number
  readonly schemaVersion: typeof CREDENTIAL_PROFILE_SCHEMA_VERSION
  readonly selections: readonly CredentialSelection[]
}

export interface CredentialProfileActivation {
  readonly bindings?: readonly CredentialBindingRecord[] | undefined
  readonly expectedRevision: number
  readonly identities?: readonly CredentialIdentity[] | undefined
  readonly localPrincipal?: CredentialLocalPrincipal | undefined
  readonly selections: readonly CredentialSelection[]
}

export interface CredentialProfileReadOptions {
  readonly profilePath?: string | undefined
}

export interface CredentialProfileWriteConfig extends CredentialProfileReadOptions {
  readonly expectedRevision: number
}
