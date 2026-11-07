import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import {
  assertCredentialBinding,
  assertCredentialCatalogKey,
  assertCredentialSegment,
  assertCredentialSubject,
  credentialBindingId,
} from '../identity.mts'
import { buildCredentialAddress } from '../binding.mts'
import { CREDENTIAL_PROFILE_SCHEMA_VERSION } from '../types.mts'
import type {
  CredentialBinding,
  CredentialBindingRecord,
  CredentialIdentity,
  CredentialLocalPrincipal,
  CredentialProfile,
  CredentialSelection,
  CredentialSubject,
  CredentialVerificationState,
} from '../types.mts'

export function parseCredentialProfile(value: unknown): CredentialProfile {
  if (!isPlainObject(value)) {
    throwProfileSchemaError('root')
  }
  requireObjectKeys(value, [
    'bindings',
    'identities',
    'localPrincipal',
    'revision',
    'schemaVersion',
    'selections',
  ])
  const profile: CredentialProfile = {
    bindings: parseBindingRecords(value['bindings']),
    identities: parseIdentities(value['identities']),
    localPrincipal: parseLocalPrincipal(value['localPrincipal']),
    revision: parseRevision(value['revision']),
    schemaVersion: parseSchemaVersion(value['schemaVersion']),
    selections: parseSelections(value['selections']),
  }
  validateCredentialProfile(profile)
  return profile
}

export function validateCredentialProfile(profile: CredentialProfile): void {
  if (profile.schemaVersion !== CREDENTIAL_PROFILE_SCHEMA_VERSION) {
    throwProfileSchemaError('schema version')
  }
  if (!Number.isSafeInteger(profile.revision) || profile.revision < 0) {
    throwProfileSchemaError('revision')
  }
  assertCredentialSegment(profile.localPrincipal.id, 'local principal ID')
  assertCredentialSegment(
    profile.localPrincipal.username,
    'local principal username',
  )
  const bindingIds = new Set<string>()
  const managedAddresses = new Set<string>()
  for (const record of profile.bindings) {
    validateBindingRecord(record, profile.localPrincipal, bindingIds)
    if (record.binding.storage === 'managed-keychain') {
      const address = buildCredentialAddress(record.binding)
      const addressKey = `${address.service}\u0000${address.account}`
      if (managedAddresses.has(addressKey)) {
        throw new Error(
          'Credential managed address is duplicated. Where: credential profile. Saw two bindings for one Keychain service and account. Fix: keep one active binding for the physical credential slot.',
        )
      }
      managedAddresses.add(addressKey)
    }
  }
  validateIdentities(profile.identities)
  validateSelections(profile.selections, profile.bindings, bindingIds)
}

function parseBindingRecords(value: unknown): CredentialBindingRecord[] {
  if (!Array.isArray(value)) {
    throwProfileSchemaError('bindings')
  }
  return value.map(entry => {
    const object = requireObject(entry, 'binding record')
    requireObjectKeys(object, [
      'binding',
      'bindingId',
      'referenceRecordId',
      'state',
    ])
    return {
      __proto__: null,
      binding: parseBinding(object['binding']),
      bindingId: parseString(object['bindingId'], 'binding ID'),
      ...(object['referenceRecordId'] === undefined
        ? {}
        : {
            referenceRecordId: parseString(
              object['referenceRecordId'],
              'reference record ID',
            ),
          }),
      state: parseVerificationState(object['state']),
    }
  })
}

function parseBinding(value: unknown): CredentialBinding {
  const object = requireObject(value, 'binding')
  requireObjectKeys(object, [
    'definitionId',
    'localPrincipal',
    'provider',
    'purpose',
    'realm',
    'scope',
    'storage',
    'subject',
  ])
  return {
    __proto__: null,
    definitionId: parseString(object['definitionId'], 'definition ID'),
    localPrincipal: parseLocalPrincipal(object['localPrincipal']),
    provider: parseString(object['provider'], 'provider'),
    purpose: parseString(object['purpose'], 'purpose'),
    realm: parseString(object['realm'], 'realm'),
    scope: parseScope(object['scope']),
    storage: parseString(object['storage'], 'storage'),
    subject: parseSubject(object['subject']),
  } as unknown as CredentialBinding
}

function parseIdentities(value: unknown): CredentialIdentity[] {
  if (!Array.isArray(value)) {
    throwProfileSchemaError('identities')
  }
  return value.map(entry => {
    const object = requireObject(entry, 'identity')
    requireObjectKeys(object, ['provider', 'subject', 'verifiedAt'])
    return {
      __proto__: null,
      provider: parseString(object['provider'], 'identity provider'),
      subject: parseSubject(object['subject']),
      ...(object['verifiedAt'] === undefined
        ? {}
        : {
            verifiedAt: parseString(
              object['verifiedAt'],
              'identity verification time',
            ),
          }),
    }
  })
}

function parseLocalPrincipal(value: unknown): CredentialLocalPrincipal {
  const object = requireObject(value, 'local principal')
  requireObjectKeys(object, ['id', 'username'])
  return {
    __proto__: null,
    id: parseString(object['id'], 'local principal ID'),
    username: parseString(object['username'], 'local principal username'),
  } as unknown as CredentialLocalPrincipal
}

function parseRevision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throwProfileSchemaError('revision')
  }
  return value
}

function parseSchemaVersion(
  value: unknown,
): typeof CREDENTIAL_PROFILE_SCHEMA_VERSION {
  if (value !== CREDENTIAL_PROFILE_SCHEMA_VERSION) {
    throwProfileSchemaError('schema version')
  }
  return CREDENTIAL_PROFILE_SCHEMA_VERSION
}

function parseSelections(value: unknown): CredentialSelection[] {
  if (!Array.isArray(value)) {
    throwProfileSchemaError('selections')
  }
  return value.map(entry => {
    const object = requireObject(entry, 'selection')
    requireObjectKeys(object, ['bindingId', 'definitionId'])
    return {
      __proto__: null,
      bindingId: parseString(object['bindingId'], 'selection binding ID'),
      definitionId: parseString(
        object['definitionId'],
        'selection definition ID',
      ),
    }
  })
}

function parseScope(value: unknown): 'personal' | 'keel-security' {
  if (value !== 'personal' && value !== 'keel-security') {
    throwProfileSchemaError('scope')
  }
  return value
}

function parseSubject(value: unknown): CredentialSubject {
  const object = requireObject(value, 'subject')
  requireObjectKeys(object, ['account', 'id', 'kind'])
  return {
    account: parseString(object['account'], 'subject account'),
    ...(object['id'] === undefined
      ? {}
      : { id: parseString(object['id'], 'subject ID') }),
    kind: parseSubjectKind(object['kind']),
  }
}

function parseSubjectKind(value: unknown): CredentialSubject['kind'] {
  if (
    value !== 'application' &&
    value !== 'service-account' &&
    value !== 'user'
  ) {
    throwProfileSchemaError('subject kind')
  }
  return value
}

function parseVerificationState(value: unknown): CredentialVerificationState {
  if (
    value !== 'consumer-verified' &&
    value !== 'identity-verified' &&
    value !== 'selected' &&
    value !== 'stored'
  ) {
    throwProfileSchemaError('binding state')
  }
  return value
}

function requireObject(value: unknown, field: string): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throwProfileSchemaError(field)
  }
  return value
}

function requireObjectKeys(
  object: Record<string, unknown>,
  allowed: readonly string[],
): void {
  if (Object.keys(object).some(key => !allowed.includes(key))) {
    throwProfileSchemaError('object keys')
  }
}

function parseString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throwProfileSchemaError(field)
  }
  return value
}

function validateBindingRecord(
  record: CredentialBindingRecord,
  principal: CredentialLocalPrincipal,
  ids: Set<string>,
): void {
  assertCredentialBinding(record.binding)
  if (
    record.binding.localPrincipal.id !== principal.id ||
    record.binding.localPrincipal.username !== principal.username
  ) {
    throw new Error(
      'Credential profile owner is inconsistent. Where: credential binding. Saw a binding for another local principal. Fix: remove the copied binding and set up this profile again.',
    )
  }
  if (
    record.bindingId !== credentialBindingId(record.binding) ||
    ids.has(record.bindingId)
  ) {
    throw new Error(
      'Credential binding ID is invalid. Where: credential profile. Saw an incorrect or duplicate binding ID. Fix: restore the profile from a trusted setup operation.',
    )
  }
  if (record.referenceRecordId !== undefined) {
    assertCredentialSegment(record.referenceRecordId, 'reference record ID')
  }
  ids.add(record.bindingId)
}

function validateIdentities(identities: readonly CredentialIdentity[]): void {
  const keys = new Set<string>()
  for (const identity of identities) {
    assertCredentialCatalogKey(identity.provider, 'identity provider')
    assertCredentialSubject(identity.subject)
    if (
      identity.verifiedAt !== undefined &&
      Number.isNaN(Date.parse(identity.verifiedAt))
    ) {
      throwProfileSchemaError('identity verification time')
    }
    const key = `${identity.provider}\u0000${identity.subject.kind}\u0000${identity.subject.id ?? identity.subject.account}`
    if (keys.has(key)) {
      throwProfileSchemaError('duplicate identity')
    }
    keys.add(key)
  }
}

function validateSelections(
  selections: readonly CredentialSelection[],
  bindings: readonly CredentialBindingRecord[],
  ids: ReadonlySet<string>,
): void {
  const definitions = new Set<string>()
  for (const selection of selections) {
    assertCredentialCatalogKey(
      selection.definitionId,
      'selection definition ID',
    )
    const binding = bindings.find(
      candidate => candidate.bindingId === selection.bindingId,
    )
    if (
      definitions.has(selection.definitionId) ||
      !ids.has(selection.bindingId) ||
      binding?.binding.definitionId !== selection.definitionId
    ) {
      throw new Error(
        'Credential selection is invalid. Where: credential profile. Saw a duplicate definition or mismatched binding. Fix: select one matching stored binding for each credential definition.',
      )
    }
    definitions.add(selection.definitionId)
  }
}

function throwProfileSchemaError(field: string): never {
  throw new Error(
    `Credential profile schema is invalid. Where: credential profile ${field}. Saw an unsupported value. Fix: restore the profile from a trusted setup operation.`,
  )
}
