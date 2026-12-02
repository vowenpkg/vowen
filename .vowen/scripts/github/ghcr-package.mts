/**
 * @file One owner for the GitHub Packages path a container package sits at.
 *   These are the GitHub Packages REST API endpoints under
 *   `/orgs/{org}/packages/container/{name}` — NOT the OCI registry API that
 *   `ghcr.io/v2/...` serves. The two speak different paths and different auth,
 *   so a pull URL from the OCI side is never interchangeable with one of these.
 *   The name segment needs percent-encoding because a vowen package name is
 *   NESTED — `vowen/public/vowen-pack` carries `/` characters that
 *   would otherwise split into two path segments and 404. `encodeURIComponent`
 *   is the correct primitive: it encodes EVERY slash. A `String.replace('/',
 *   '%2F')` with a string pattern replaces only the FIRST match, so a name with
 *   two slashes encoded wrong and the API call 404'd — the bug this module
 *   exists to retire. Long-term home: vowen-lib's `github/packages` surface,
 *   once vowen-lib 7.0.0 ships. Until then this local module is the single
 *   source of truth, and every caller imports these helpers rather than
 *   spelling the path again.
 */

// How many versions a GHCR versions read asks for per page. 100 is the
// endpoint's maximum, so a `--paginate` walk makes the fewest calls.
export const GHCR_VERSIONS_PER_PAGE = 100

/**
 * The percent-encoded `{name}` segment of a GitHub Packages container path,
 * e.g. `vowen/public/vowen-pack` →
 * `vowen%2Fpublic%2Fvowen-pack`. Every slash is encoded, so a
 * deeply nested name stays one path segment.
 */
export function ghcrContainerPackagePath(name: string): string {
  return encodeURIComponent(name)
}

/**
 * The GitHub Packages REST path listing a container package's versions, e.g.
 * `example-org` + `vowen/public/vowen-pack` →
 * `/orgs/example-org/packages/container/vowen%2Fpublic%2Fvowen-pack/versions?per_page=100`.
 * The endpoint returns versions newest first.
 */
export function ghcrContainerVersionsPath(
  owner: string,
  name: string,
  perPage?: number | undefined,
): string {
  const encoded = ghcrContainerPackagePath(name)
  const size = perPage ?? GHCR_VERSIONS_PER_PAGE
  return `/orgs/${owner}/packages/container/${encoded}/versions?per_page=${size}`
}

/**
 * The canonical browser URL of a container package. GitHub's `html_url` ends
 * at the package page (never `/settings`); open **Package settings** on that
 * page to change visibility.
 */
export function ghcrContainerPackageUrl(
  owner: string,
  name: string,
  ownerType: 'org' | 'user' = 'org',
): string {
  const ownerPath = ownerType === 'user' ? 'users' : 'orgs'
  const encoded = ghcrContainerPackagePath(name)
  return `https://github.com/${ownerPath}/${encodeURIComponent(owner)}/packages/container/package/${encoded}`
}

/**
 * The canonical browser URL of a container package settings page (omits
 * `/package/`): `/orgs/{owner}/packages/container/{encoded}/settings` or
 * `/users/{owner}/packages/container/{encoded}/settings`.
 */
export function ghcrContainerSettingsUrl(
  owner: string,
  name: string,
  ownerType: 'org' | 'user' = 'org',
): string {
  const ownerPath = ownerType === 'user' ? 'users' : 'orgs'
  const encoded = ghcrContainerPackagePath(name)
  return `https://github.com/${ownerPath}/${encodeURIComponent(owner)}/packages/container/${encoded}/settings`
}

/**
 * The canonical organization packages policy page URL where an org owner
 * enables `Package creation -> Public` for GHCR.
 */
export function ghcrOrgPackagesSettingsUrl(owner: string): string {
  return `https://github.com/organizations/${encodeURIComponent(owner)}/settings/packages`
}
