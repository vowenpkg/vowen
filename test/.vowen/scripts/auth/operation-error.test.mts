import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CredentialOperationError,
  type CredentialOperationCode,
} from '../../../../.vowen/scripts/auth/operation-error.mts'

const ALL_CODES: readonly CredentialOperationCode[] = [
  'keychain-write-failed',
  'native-keychain-unavailable',
  'source-command-failed',
  'source-timeout',
  'source-value-invalid',
  'one-password-auth-pending',
]

test('CredentialOperationError sets code and message for every operation code', () => {
  for (const code of ALL_CODES) {
    const error = new CredentialOperationError(code)
    assert.ok(error instanceof Error)
    assert.ok(error instanceof CredentialOperationError)
    assert.equal(error.code, code)
    assert.equal(error.message, `Credential operation failed: ${code}`)
  }
})
