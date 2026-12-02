import {
  assertCredentialBinding,
  assertCredentialSegment,
} from './identity.mts'
import type { CredentialAddress, CredentialBinding } from './types.mts'

const ADDRESS_SAFE_CHARACTER_PATTERN = /^[A-Za-z0-9._-]$/u

export function buildCredentialAddress(
  binding: CredentialBinding,
): CredentialAddress {
  assertCredentialBinding(binding)
  return {
    account: binding.subject.account,
    service: [
      binding.localPrincipal.username,
      binding.scope,
      binding.provider,
      binding.realm,
      binding.purpose,
    ]
      .map(encodeCredentialAddressSegment)
      .join('/'),
  }
}

export function decodeCredentialAddressSegment(value: string): string {
  assertCredentialSegment(value, 'address segment')
  try {
    const decoded = decodeURIComponent(value)
    assertCredentialSegment(decoded, 'address segment')
    if (encodeCredentialAddressSegment(decoded) !== value) {
      throw new Error('noncanonical')
    }
    return decoded
  } catch {
    throw new Error(
      'Invalid credential address segment. Where: credential address. Saw a noncanonical escape sequence. Fix: rebuild the address from its credential binding.',
    )
  }
}

export function encodeCredentialAddressSegment(value: string): string {
  assertCredentialSegment(value, 'address segment')
  return [...new TextEncoder().encode(value)]
    .map(byte => {
      const character = String.fromCharCode(byte)
      return ADDRESS_SAFE_CHARACTER_PATTERN.test(character)
        ? character
        : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
    })
    .join('')
}
