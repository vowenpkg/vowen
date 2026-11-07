// MIT licensed. See LICENSE in the generated library.

/**
 * @file Upstream TruffleHog release asset-name mapping per `platform-arch`.
 *   TruffleHog publishes a single tar.gz per platform-arch under
 *   https://github.com/trufflesecurity/trufflehog/releases/download/v<X.Y.Z>/.
 *   Asset names follow `trufflehog_<X.Y.Z>_<os>_<arch>.tar.gz`.
 */

import { ObjectFreeze } from '../../primordials/object.mjs'

export const TRUFFLEHOG_ASSET_MAP = ObjectFreeze({
  __proto__: null,
  'darwin-arm64': ObjectFreeze({
    __proto__: null,
    suffix: 'darwin_arm64.tar.gz',
  }),
  'darwin-x64': ObjectFreeze({
    __proto__: null,
    suffix: 'darwin_amd64.tar.gz',
  }),
  'linux-arm64': ObjectFreeze({
    __proto__: null,
    suffix: 'linux_arm64.tar.gz',
  }),
  'linux-x64': ObjectFreeze({
    __proto__: null,
    suffix: 'linux_amd64.tar.gz',
  }),
  'win-arm64': ObjectFreeze({
    __proto__: null,
    suffix: 'windows_arm64.tar.gz',
  }),
  'win-x64': ObjectFreeze({
    __proto__: null,
    suffix: 'windows_amd64.tar.gz',
  }),
  // Rationale: frozen asset table
})

/**
 * @unused No internal or Socket consumers; exercised only by its unit tests.
 */
export function getTrufflehogAssetEntry(platformArch) {
  return TRUFFLEHOG_ASSET_MAP[platformArch]
}

/**
 * Build the GitHub release-asset download URL for an upstream TruffleHog
 * binary. Returns `undefined` when no entry exists for the requested
 * platform-arch.
 *
 * Reference: https://github.com/trufflesecurity/trufflehog/releases.
 */
export function getTrufflehogDownloadUrl(options) {
  const { platformArch, version } = {
    __proto__: null,
    ...options,
  }
  const entry = TRUFFLEHOG_ASSET_MAP[platformArch]
  if (!entry) {
    return undefined
  }
  return (
    `https://github.com/trufflesecurity/trufflehog/releases/download/v${version}/` +
    `trufflehog_${version}_${entry.suffix}`
  )
}
