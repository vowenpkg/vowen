// MIT licensed. See LICENSE in the generated library.

/**
 * @file Upstream Trivy release asset-name mapping per `platform-arch`. Trivy
 *   publishes per-platform archives under
 *   https://github.com/aquasecurity/trivy/releases/download/v<X.Y.Z>/. Asset
 *   names follow `trivy_<X.Y.Z>_<OS>-<Arch>.{tar.gz,zip}` where `<OS>` is
 *   `macOS` / `Linux` / `windows` and `<Arch>` is `ARM64` / `64bit`.
 *   Capitalization matters.
 */

import { ObjectFreeze } from '../../primordials/object.mjs'

// Rationale: frozen asset table
export const TRIVY_ASSET_MAP = ObjectFreeze({
  __proto__: null,
  'darwin-arm64': ObjectFreeze({
    __proto__: null,
    suffix: 'macOS-ARM64.tar.gz',
  }),
  'darwin-x64': ObjectFreeze({
    __proto__: null,
    suffix: 'macOS-64bit.tar.gz',
  }),
  'linux-arm64': ObjectFreeze({
    __proto__: null,
    suffix: 'Linux-ARM64.tar.gz',
  }),
  'linux-x64': ObjectFreeze({
    __proto__: null,
    suffix: 'Linux-64bit.tar.gz',
  }),
  'win-x64': ObjectFreeze({
    __proto__: null,
    suffix: 'windows-64bit.zip',
  }),
  // Rationale: frozen
})

export function getTrivyAssetEntry(platformArch) {
  return TRIVY_ASSET_MAP[platformArch]
}

/**
 * Build the GitHub release-asset download URL for an upstream Trivy binary.
 * Returns `undefined` when no entry exists for the requested platform-arch.
 *
 * Reference: https://github.com/aquasecurity/trivy/releases.
 */
export function getTrivyDownloadUrl(options) {
  const { platformArch, version } = {
    __proto__: null,
    ...options,
  }
  const entry = TRIVY_ASSET_MAP[platformArch]
  if (!entry) {
    return undefined
  }
  return (
    `https://github.com/aquasecurity/trivy/releases/download/v${version}/` +
    `trivy_${version}_${entry.suffix}`
  )
}
