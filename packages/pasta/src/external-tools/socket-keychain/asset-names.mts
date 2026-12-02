// MIT licensed. See LICENSE in the generated library.

/**
 * @file GitHub Release names for the standalone socket-keychain executable.
 */

import { ObjectFreeze, ObjectKeys } from '../../primordials/object.mts'

export const SOCKET_KEYCHAIN_ASSET_MAP = ObjectFreeze({
  __proto__: null,
  'darwin-arm64': ObjectFreeze({
    __proto__: null,
    asset: 'socket-keychain-{version}-darwin-arm64',
    binary: 'socket-keychain',
  }),
  'darwin-x64': ObjectFreeze({
    __proto__: null,
    asset: 'socket-keychain-{version}-darwin-x64',
    binary: 'socket-keychain',
  }),
  'linux-arm64': ObjectFreeze({
    __proto__: null,
    asset: 'socket-keychain-{version}-linux-arm64',
    binary: 'socket-keychain',
  }),
  'linux-x64': ObjectFreeze({
    __proto__: null,
    asset: 'socket-keychain-{version}-linux-x64',
    binary: 'socket-keychain',
  }),
  'win32-x64': ObjectFreeze({
    __proto__: null,
    asset: 'socket-keychain-{version}-win32-x64.exe',
    binary: 'socket-keychain.exe',
  }),
  // Rationale: frozen asset table
})

export const SOCKET_KEYCHAIN_SUPPORTED_PLATFORM_ARCHES = ObjectFreeze(
  ObjectKeys(SOCKET_KEYCHAIN_ASSET_MAP),
)

export function getSocketKeychainAssetEntry(platformArch, version) {
  const template = SOCKET_KEYCHAIN_ASSET_MAP[platformArch]
  if (!template) {
    return undefined
  }
  return {
    asset: template.asset.replace('{version}', () => version),
    binary: template.binary,
  }
}

export function getSocketKeychainDownloadUrl(options) {
  const { platformArch, version, releaseBaseUrl } = {
    __proto__: null,
    ...options,
  }
  const entry = getSocketKeychainAssetEntry(platformArch, version)
  if (!entry || !releaseBaseUrl) {
    return undefined
  }
  return (
    `${releaseBaseUrl.replace(/\/$/, '')}/` +
    `socket-keychain-v${version}/${entry.asset}`
  )
}
