/**
 * @file Build GitHub Packages API paths and canonical container-package URLs.
 *   A nested package name such as `my-repo/my-pack` must stay one path segment,
 *   so every slash becomes `%2F`. `encodeURIComponent` does this; replacing
 *   only the first slash does not.
 */

/**
 * The `per_page` the versions listing uses when a caller does not choose one.
 */
export const CONTAINER_VERSIONS_PER_PAGE = 100

/**
 * A container package name encoded for use as ONE REST path segment.
 *
 * Safe for a nested name: every slash becomes `%2F`, so the result never adds a
 * path segment no matter how deeply the package is nested.
 */
export function containerPackagePath(name: string): string {
  return encodeURIComponent(name)
}

/**
 * The canonical browser URL of a container package. GitHub's `html_url` ends at
 * the package page; open its Package settings control to change visibility.
 */
export function containerPackageUrl(
  owner: string,
  name: string,
  ownerType: 'org' | 'user' = 'org',
): string {
  const ownerPath = ownerType === 'user' ? 'users' : 'orgs'
  return `https://github.com/${ownerPath}/${encodeURIComponent(owner)}/packages/container/package/${containerPackagePath(name)}`
}

/**
 * The versions-listing path for an org's container package, newest first.
 */
export function containerVersionsPath(
  owner: string,
  name: string,
  perPage?: number | undefined,
): string {
  const size = perPage ?? CONTAINER_VERSIONS_PER_PAGE
  return `/orgs/${encodeURIComponent(owner)}/packages/container/${containerPackagePath(name)}/versions?per_page=${size}`
}
