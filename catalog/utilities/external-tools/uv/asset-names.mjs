// MIT licensed. See LICENSE in the generated library.

/**
 * @file Upstream uv release asset-name mapping per `platform-arch`. uv
 *   publishes per-platform archives under
 *   https://github.com/astral-sh/uv/releases/download/<X.Y.Z>/. The release tag
 *   is the bare semver (no `v` prefix), unlike most upstream projects. Each
 *   archive wraps the binary one directory deep (`uv-<triple>/uv[.exe]`), so
 *   callers should pass `strip: 1` to the extractor — or, equivalently, look up
 *   the binary inside the archive's stem directory.
 */

import { ObjectFreeze } from '../../primordials/object.mjs'

// Rationale: frozen asset table
export const UV_ASSET_MAP = ObjectFreeze({
  __proto__: null,
  'darwin-arm64': ObjectFreeze({
    __proto__: null,
    asset: 'uv-aarch64-apple-darwin.tar.gz',
  }),
  'darwin-x64': ObjectFreeze({
    __proto__: null,
    asset: 'uv-x86_64-apple-darwin.tar.gz',
  }),
  'linux-arm64': ObjectFreeze({
    __proto__: null,
    asset: 'uv-aarch64-unknown-linux-gnu.tar.gz',
  }),
  'linux-arm64-musl': ObjectFreeze({
    __proto__: null,
    asset: 'uv-aarch64-unknown-linux-musl.tar.gz',
  }),
  'linux-x64': ObjectFreeze({
    __proto__: null,
    asset: 'uv-x86_64-unknown-linux-gnu.tar.gz',
  }),
  'linux-x64-musl': ObjectFreeze({
    __proto__: null,
    asset: 'uv-x86_64-unknown-linux-musl.tar.gz',
  }),
  'win-arm64': ObjectFreeze({
    __proto__: null,
    asset: 'uv-aarch64-pc-windows-msvc.zip',
  }),
  'win-x64': ObjectFreeze({
    __proto__: null,
    asset: 'uv-x86_64-pc-windows-msvc.zip',
  }),
  // Rationale: frozen
})

export function getUvAssetEntry(platformArch) {
  return UV_ASSET_MAP[platformArch]
}

/**
 * Build the GitHub release-asset download URL for an upstream uv binary.
 * Returns `undefined` when no entry exists for the requested platform-arch.
 *
 * Reference: https://github.com/astral-sh/uv/releases.
 */
export function getUvDownloadUrl(options) {
  const { platformArch, version } = {
    __proto__: null,
    ...options,
  }
  const entry = UV_ASSET_MAP[platformArch]
  if (!entry) {
    return undefined
  }
  return (
    `https://github.com/astral-sh/uv/releases/download/${version}/` +
    entry.asset
  )
}
