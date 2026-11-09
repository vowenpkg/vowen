import { createRequire } from 'node:module'
import process from 'node:process'

import type { CredentialAddress } from '../types.mts'

export interface KeychainAddon {
  del?(service: string, account: string): boolean
  get(service: string, account: string): string | undefined
  set?(service: string, account: string, value: string): void
}

let cached: KeychainAddon | undefined
let probed = false

export function getKeychainAddon(): KeychainAddon | undefined {
  if (!probed) {
    probed = true
    cached = loadKeychainAddon()
  }
  return cached
}

export function loadKeychainAddon(): KeychainAddon | undefined {
  if (process.platform !== 'darwin') {
    return undefined
  }
  const require_ = createRequire(import.meta.url)
  const override = process.env['SOCKET_KEYCHAIN_ADDON_PATH']
  const candidates = override
    ? [override]
    : [
        `@socketsecurity/sockeye-${process.platform}-${process.arch}`,
        '@socketsecurity/sockeye',
        `@socketaddon/keychain-${process.platform}-${process.arch}`,
        '@socketaddon/keychain',
      ]
  for (const candidate of candidates) {
    try {
      const addon = require_(candidate) as KeychainAddon
      if (typeof addon?.get === 'function') {
        return addon
      }
    } catch {}
  }
  return undefined
}

export function setKeychainAddon(
  addon: KeychainAddon | undefined,
  options: { probe?: boolean | undefined } = {},
): void {
  cached = addon
  probed = !(options.probe ?? false)
}

export function readSecretBiometric(
  address: CredentialAddress,
): string | undefined {
  try {
    const value = getKeychainAddon()?.get(address.service, address.account)
    return typeof value === 'string' && value.length > 0 ? value : undefined
  } catch {
    return undefined
  }
}

export function writeSecretBiometric(
  address: CredentialAddress,
  value: string,
): boolean {
  try {
    const addon = getKeychainAddon()
    if (!addon) {
      return false
    }
    if (!addon.set) {
      return false
    }
    addon.set(address.service, address.account, value)
    return true
  } catch {
    return false
  }
}
