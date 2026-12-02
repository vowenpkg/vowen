/**
 * @file Canonical npm registry endpoints. VLT's public upstream mirror handles
 *   npm + pnpm package installs; direct metadata/provenance reads and all
 *   publication use npmjs.org. Keep each purpose explicit so a mirror is not
 *   mistaken for the authoritative publishing registry.
 */

// The canonical public npm registry. Direct metadata/provenance reads and
// publication checks should observe npm itself.
export const NPM_REGISTRY_URL = 'https://registry.npmjs.org'
export const NPM_REGISTRY = `${NPM_REGISTRY_URL}/`

// VLT's public read-only upstream mirror, used for dependency installs.
export const NPM_MIRROR_REGISTRY_URL = 'https://registry.vlt.io/upstream/npm'
export const NPM_MIRROR_REGISTRY = `${NPM_MIRROR_REGISTRY_URL}/`

// Writes always go directly to npm. The VLT upstream endpoint is read-only.
export const NPM_PUBLISH_REGISTRY = NPM_REGISTRY
