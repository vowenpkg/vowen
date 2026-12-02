export type CredentialOperationCode =
  | 'keychain-write-failed'
  | 'native-keychain-unavailable'
  | 'source-command-failed'
  | 'source-timeout'
  | 'source-value-invalid'
  | 'one-password-auth-pending'

export class CredentialOperationError extends Error {
  readonly code: CredentialOperationCode
  constructor(code: CredentialOperationCode) {
    super(`Credential operation failed: ${code}`)
    this.code = code
  }
}
