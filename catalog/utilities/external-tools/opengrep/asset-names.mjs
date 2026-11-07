// MIT licensed. See LICENSE in the generated library.

/**
 * @file Upstream OpenGrep release asset-name mapping per `platform-arch`.
 *   OpenGrep publishes raw binaries with no archive wrapper for macOS and
 *   Linux, and a zipped binary (`opengrep-core_windows_x86.zip` containing
 *   `opengrep-core.exe`) for Windows. The `isArchive` flag tells the download
 *   helper whether to extract or copy as-is.
 */

import { ObjectFreeze } from '../../primordials/object.mjs'

// Rationale: frozen asset table
export const OPENGREP_ASSET_MAP = ObjectFreeze({
  __proto__: null,
  'darwin-arm64': ObjectFreeze({
    __proto__: null,
    asset: 'opengrep_osx_arm64',
    isArchive: false,
    binaryInArchive: undefined,
  }),
  'darwin-x64': ObjectFreeze({
    __proto__: null,
    asset: 'opengrep_osx_x86',
    isArchive: false,
    binaryInArchive: undefined,
  }),
  'linux-arm64': ObjectFreeze({
    __proto__: null,
    asset: 'opengrep_manylinux_aarch64',
    isArchive: false,
    binaryInArchive: undefined,
  }),
  'linux-x64': ObjectFreeze({
    __proto__: null,
    asset: 'opengrep_manylinux_x86',
    isArchive: false,
    binaryInArchive: undefined,
  }),
  'win-x64': ObjectFreeze({
    __proto__: null,
    asset: 'opengrep-core_windows_x86.zip',
    isArchive: true,
    binaryInArchive: 'opengrep-core.exe',
  }),
  // Rationale: frozen
})

export function getOpengrepAssetEntry(platformArch) {
  return OPENGREP_ASSET_MAP[platformArch]
}

/**
 * Build the GitHub release-asset download URL for an upstream OpenGrep binary.
 * Returns `undefined` when no entry exists for the requested platform-arch.
 *
 * Reference: https://github.com/opengrep/opengrep/releases.
 */
export function getOpengrepDownloadUrl(options) {
  const { platformArch, version } = {
    __proto__: null,
    ...options,
  }
  const entry = OPENGREP_ASSET_MAP[platformArch]
  if (!entry) {
    return undefined
  }
  return (
    `https://github.com/opengrep/opengrep/releases/download/v${version}/` +
    entry.asset
  )
}
