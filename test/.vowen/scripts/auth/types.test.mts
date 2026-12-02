import assert from 'node:assert/strict'
import test from 'node:test'

import { CREDENTIAL_PROFILE_SCHEMA_VERSION } from '../../../../.vowen/scripts/auth/types.mts'
import type {
  CredentialAddress,
  CredentialBinding,
  CredentialBindingRecord,
  CredentialIdentity,
  CredentialLocalPrincipal,
  CredentialProfile,
  CredentialProfileActivation,
  CredentialProfileReadOptions,
  CredentialProfileWriteConfig,
  CredentialScope,
  CredentialSelection,
  CredentialStorageKind,
  CredentialSubject,
  CredentialSubjectKind,
  CredentialVerificationState,
} from '../../../../.vowen/scripts/auth/types.mts'

test('CREDENTIAL_PROFILE_SCHEMA_VERSION and auth type shapes match contract', () => {
  assert.equal(CREDENTIAL_PROFILE_SCHEMA_VERSION, 1)

  const scope: CredentialScope = 'vowen-security'
  const storage: CredentialStorageKind = 'managed-keychain'
  const customStorage: CredentialStorageKind = 'fnox'
  const subjectKind: CredentialSubjectKind = 'user'
  const state: CredentialVerificationState = 'stored'

  const localPrincipal: CredentialLocalPrincipal = {
    id: 'uid:1000',
    username: 'alice',
  }
  const subject: CredentialSubject = {
    account: 'alice@example.com',
    id: 'sub-1',
    kind: subjectKind,
  }
  const binding: CredentialBinding = {
    definitionId: 'socket-api-token',
    localPrincipal,
    provider: 'socket',
    purpose: 'api-token',
    realm: 'example-org',
    scope,
    storage,
    subject,
  }
  const address: CredentialAddress = {
    account: 'alice@example.com',
    service: 'alice/vowen-security/socket/example-org/api-token',
  }
  const identity: CredentialIdentity = {
    provider: 'socket',
    subject,
    verifiedAt: '2026-01-01T00:00:00.000Z',
  }
  const record: CredentialBindingRecord = {
    binding,
    bindingId: 'a'.repeat(64),
    referenceRecordId: 'ref-1',
    state,
  }
  const selection: CredentialSelection = {
    bindingId: record.bindingId,
    definitionId: 'socket-api-token',
  }
  const profile: CredentialProfile = {
    bindings: [record],
    identities: [identity],
    localPrincipal,
    revision: 1,
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    selections: [selection],
  }
  const activation: CredentialProfileActivation = {
    bindings: [record],
    expectedRevision: 0,
    identities: [identity],
    localPrincipal,
    selections: [selection],
  }
  const readOptions: CredentialProfileReadOptions = {
    profilePath: '/tmp/profile.json',
  }
  const writeConfig: CredentialProfileWriteConfig = {
    expectedRevision: 1,
    profilePath: '/tmp/profile.json',
  }

  assert.equal(customStorage, 'fnox')
  assert.equal(address.account, subject.account)
  assert.equal(profile.schemaVersion, CREDENTIAL_PROFILE_SCHEMA_VERSION)
  assert.equal(activation.expectedRevision, 0)
  assert.equal(readOptions.profilePath, writeConfig.profilePath)
  assert.equal(writeConfig.expectedRevision, 1)
})
