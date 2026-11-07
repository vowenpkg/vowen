// MIT licensed. See LICENSE in the generated library.

/**
 * @file Upstream janus release asset-name mapping per `platform-arch`. janus
 *   publishes per-platform tarballs under
 *   https://github.com/divmain/janus/releases/download/v<X.Y.Z>/. At v1.22.0
 *   only darwin-arm64 is shipped; this map will expand as upstream adds builds.
 *   Callers receive `undefined` for unsupported platforms — surface that as an
 *   actionable "janus is mac-arm64 only" error rather than blindly fetching a
 *   404.
 */

import { ObjectFreeze, ObjectKeys } from '../../primordials/object.mjs'

// Rationale: frozen asset table
export const JANUS_ASSET_MAP = ObjectFreeze({
  __proto__: null,
  'darwin-arm64': ObjectFreeze({
    __proto__: null,
    asset: 'janus-aarch64-apple-darwin.tar.gz',
  }),
  // Rationale: frozen
})

/**
 * Single source of truth for the platform-arch tokens janus ships. Derived from
 * JANUS_ASSET_MAP keys so adding a new asset entry automatically updates the
 * supported set. Use this from `from-download.ts` to throw a helpful error
 * rather than letting the URL builder silently return undefined.
 */
export const JANUS_SUPPORTED_PLATFORM_ARCHES = ObjectFreeze(
  ObjectKeys(JANUS_ASSET_MAP),
)

/**
 * @unused No internal or Socket consumers; exercised only by its unit tests.
 */
export function getJanusAssetEntry(platformArch) {
  return JANUS_ASSET_MAP[platformArch]
}

/**
 * Build the GitHub release-asset download URL for an upstream janus binary.
 * Returns `undefined` when no entry exists for the requested platform-arch.
 *
 * Reference: https://github.com/divmain/janus/releases.
 */
export function getJanusDownloadUrl(options) {
  const { platformArch, version } = {
    __proto__: null,
    ...options,
  }
  const entry = JANUS_ASSET_MAP[platformArch]
  if (!entry) {
    return undefined
  }
  return (
    `https://github.com/divmain/janus/releases/download/v${version}/` +
    entry.asset
  )
}
