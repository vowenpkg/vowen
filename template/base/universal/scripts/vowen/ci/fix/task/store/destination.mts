import type { CiFixGithubStoreConfig } from './types.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

export function isValidCiFixGithubDestination(
  config: CiFixGithubStoreConfig,
): boolean {
  return (
    validRepository(config.repository) &&
    validBranch(config.branch) &&
    validPath(config.path)
  )
}

export function ciFixGithubRefEndpoint(config: CiFixGithubStoreConfig): string {
  return `/repos/${config.repository}/git/ref/heads/${encodeURIComponent(config.branch)}`
}

export function ciFixGithubContentsEndpoint(
  config: CiFixGithubStoreConfig,
  options: { ref?: string | undefined } = {},
): string {
  const { ref } = options
  const path = normalizePath(config.path)
  if (path !== config.path) {
    throw new TypeError('GitHub content path is not canonical')
  }
  const encodedPath = path.split('/').map(encodeURIComponent).join('/')
  const endpoint = `/repos/${config.repository}/contents/${encodedPath}`
  return ref === undefined
    ? endpoint
    : `${endpoint}?ref=${encodeURIComponent(ref)}`
}

function validRepository(repository: string): boolean {
  if (typeof repository !== 'string') {
    return false
  }
  // Owner and repository names start and end with alphanumerics and cap at 39 characters.
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/u.test(
    repository,
  )
}

function validBranch(branch: string): boolean {
  if (
    typeof branch !== 'string' ||
    branch.length === 0 ||
    branch.length > 200 ||
    branch.startsWith('/') ||
    branch.endsWith('/') ||
    branch.includes('//') ||
    branch.includes('..') ||
    branch.includes('@{') ||
    branch.endsWith('.') ||
    branch
      .split('/')
      .some(part => part.startsWith('.') || part.endsWith('.lock'))
  ) {
    return false
  }
  // Git refs reject controls, spaces, and metacharacters used by ref syntax.
  return !/[\u0000-\u0020\u007f~^:?*[\\]/u.test(branch)
}

function validPath(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > 500) {
    return false
  }
  // Reject ASCII controls before normalization or destination construction.
  if (/[\u0000-\u001f\u007f]/u.test(value)) {
    return false
  }
  const path = normalizePath(value)
  return (
    path === value &&
    !path.startsWith('/') &&
    !path.includes('\\') &&
    path
      .split('/')
      .every(part => part.length > 0 && part !== '.' && part !== '..')
  )
}
