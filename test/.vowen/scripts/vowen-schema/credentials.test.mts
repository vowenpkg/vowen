import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Value } from '@sinclair/typebox/value'

import { CredentialsSchema } from '../../../../.vowen/scripts/vowen-schema/credentials.mts'

describe('CredentialsSchema', () => {
  it('accepts empty object and all valid secretResolvers', () => {
    assert.equal(Value.Check(CredentialsSchema, {}), true)
    assert.equal(
      Value.Check(CredentialsSchema, {
        secretResolvers: [
          'one-password',
          'bitwarden',
          'vault',
          'aws-secrets-manager',
        ],
      }),
      true,
    )
  })

  it('rejects unknown resolvers and non-array values', () => {
    assert.equal(
      Value.Check(CredentialsSchema, { secretResolvers: ['env'] }),
      false,
    )
    assert.equal(
      Value.Check(CredentialsSchema, { secretResolvers: 'one-password' }),
      false,
    )
  })
})
