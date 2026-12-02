import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import os from 'node:os'
import process from 'node:process'

import type {
  CredentialBinding,
  CredentialLocalPrincipal,
  CredentialProfile,
  CredentialSubject,
} from './types.mts'

const CATALOG_KEY_PATTERN = /^[a-z][a-z0-9-]*$/u
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f]/u

export function assertCredentialCatalogKey(value: string, field: string): void {
  if (!CATALOG_KEY_PATTERN.test(value)) {
    throw new Error(
      `Invalid credential ${field}. Where: credential binding. Saw an invalid catalog key. Fix: use lowercase letters, digits, and hyphens.`,
    )
  }
}

export function assertCredentialSegment(value: string, field: string): void {
  if (!value || CONTROL_CHARACTER_PATTERN.test(value)) {
    throw new Error(
      `Invalid credential ${field}. Where: credential binding. Saw an empty value or control character. Fix: provide one printable identity value.`,
    )
  }
}

export function assertCredentialProfileOwner(
  profile: CredentialProfile,
  principal: CredentialLocalPrincipal,
): void {
  if (
    profile.localPrincipal.id !== principal.id ||
    profile.localPrincipal.username !== principal.username
  ) {
    throw new Error(
      'Credential owner mismatch. Where: local credential profile. Saw another OS identity; wanted the current user. Fix: reconcile the profile through attended setup.',
    )
  }
}

export function currentLocalPrincipal(): CredentialLocalPrincipal {
  const username = os.userInfo().username
  assertCredentialSegment(username, 'local principal username')
  const uid =
    typeof process.getuid === 'function' ? process.getuid() : undefined
  return {
    id: uid === undefined ? `username:${username}` : `uid:${uid}`,
    username,
  }
}

export function credentialBindingId(binding: CredentialBinding): string {
  assertCredentialBinding(binding)
  return crypto
    .createHash('sha256')
    .update(canonicalCredentialBinding(binding), 'utf8')
    .digest('hex')
}

export function credentialCacheKey(
  binding: CredentialBinding,
  storageVersion: string,
): string {
  assertCredentialSegment(storageVersion, 'storage version')
  return crypto
    .createHash('sha256')
    .update(
      `cache-v1${canonicalField(storageVersion)}${canonicalCredentialBinding(binding)}`,
      'utf8',
    )
    .digest('hex')
}

export function canonicalCredentialBinding(binding: CredentialBinding): string {
  assertCredentialBinding(binding)
  return [
    'credential-binding-v1',
    binding.definitionId,
    binding.localPrincipal.id,
    binding.localPrincipal.username,
    binding.scope,
    binding.provider,
    binding.realm,
    binding.subject.kind,
    binding.subject.account,
    binding.subject.id ?? '',
    binding.purpose,
    binding.storage,
  ]
    .map(canonicalField)
    .join('')
}

export function credentialBindingsEqual(
  left: CredentialBinding,
  right: CredentialBinding,
): boolean {
  return canonicalCredentialBinding(left) === canonicalCredentialBinding(right)
}

export function assertCredentialBinding(binding: CredentialBinding): void {
  assertCredentialCatalogKey(binding.definitionId, 'definition ID')
  assertCredentialSegment(binding.localPrincipal.id, 'local principal ID')
  assertCredentialSegment(
    binding.localPrincipal.username,
    'local principal username',
  )
  assertCredentialCatalogKey(binding.provider, 'provider')
  assertCredentialCatalogKey(binding.purpose, 'purpose')
  assertCredentialSegment(binding.realm, 'realm')
  assertCredentialSegment(binding.storage, 'storage')
  assertCredentialSubject(binding.subject)
  if (binding.scope !== 'personal' && binding.scope !== 'vowen-security') {
    throw new Error(
      'Invalid credential scope. Where: credential binding. Saw an unsupported scope. Fix: select personal or vowen-security.',
    )
  }
}

export function assertCredentialSubject(subject: CredentialSubject): void {
  assertCredentialSegment(subject.account, 'subject account')
  if (subject.id !== undefined) {
    assertCredentialSegment(subject.id, 'subject ID')
  }
  if (
    subject.kind !== 'application' &&
    subject.kind !== 'service-account' &&
    subject.kind !== 'user'
  ) {
    throw new Error(
      'Invalid credential subject kind. Where: credential binding. Saw an unsupported subject kind. Fix: select user, application, or service-account.',
    )
  }
}

function canonicalField(value: string): string {
  return `${Buffer.byteLength(value, 'utf8')}:${value}`
}
