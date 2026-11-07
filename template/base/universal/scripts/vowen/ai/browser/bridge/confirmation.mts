import { isBrowserProtocolObject } from './protocol/util.mts'

function canonicalBrowserValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalBrowserValue)
  }
  if (typeof value === 'object' && value !== null) {
    const output: Record<string, unknown> = { __proto__: null }
    const keys = Object.keys(value).toSorted()
    for (let index = 0, { length } = keys; index < length; index += 1) {
      const key = keys[index]!
      output[key] = canonicalBrowserValue(
        (value as Record<string, unknown>)[key],
      )
    }
    return output
  }
  return value
}

function browserNpmPackageMatches(url: URL, packageName: string): boolean {
  const match = /^\/package\/(.+)\/access\/?$/u.exec(url.pathname)
  if (url.origin !== 'https://www.npmjs.com' || !match) {
    return false
  }
  try {
    return decodeURIComponent(match[1]!) === packageName
  } catch {
    return false
  }
}

export function browserMutationResourceMatches(
  action: string,
  input: Record<string, unknown>,
  rawUrl: string,
  options: { expectedTargetUrl?: string | undefined } = {},
): boolean {
  const expectedTargetUrl = options.expectedTargetUrl
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }
  const packageName = input['packageName']
  if (typeof packageName !== 'string') {
    return ![
      'github.ghcr.actions-access.apply',
      'github.ghcr.delete-package',
      'github.ghcr.flip-public',
      'npm.trusted-publisher.apply',
      'npm.trusted-publisher.permissions',
    ].includes(action)
  }
  if (action === 'npm.trusted-publisher.apply') {
    return browserNpmPackageMatches(url, packageName)
  }
  if (action === 'npm.trusted-publisher.permissions') {
    return browserNpmPackageMatches(url, packageName)
  }
  if (
    action === 'github.ghcr.actions-access.apply' ||
    action === 'github.ghcr.delete-package' ||
    action === 'github.ghcr.flip-public'
  ) {
    if (!expectedTargetUrl) {
      return false
    }
    try {
      const expected = new URL(expectedTargetUrl)
      const match =
        /^\/orgs\/[^/]+\/packages\/container\/([^/]+)\/settings\/?$/u.exec(
          url.pathname,
        )
      return (
        url.origin === 'https://github.com' &&
        expected.origin === url.origin &&
        expected.pathname === url.pathname &&
        Boolean(match && decodeURIComponent(match[1]!) === packageName)
      )
    } catch {
      return false
    }
  }
  return true
}

export async function browserMutationDigest(
  action: string,
  input: Record<string, unknown>,
): Promise<string> {
  const bytes = new TextEncoder().encode(
    JSON.stringify(canonicalBrowserValue({ action, input })),
  )
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)]
    .map(value => value.toString(16).padStart(2, '0'))
    .join('')
}

export function browserMutationSummary(
  action: string,
  input: Record<string, unknown>,
): string {
  if (action === 'npm.trusted-publisher.permissions') {
    return trustedPublisherPermissionSummary(input)
  }
  if (action === 'npm.trusted-publisher.apply') {
    return trustedPublisherApplySummary(input)
  }
  return `${action}\n${JSON.stringify(canonicalBrowserValue(input), null, 2)}`
}

function trustedPublisherPermissionSummary(input: Record<string, unknown>) {
  const expected = input['expected']
  if (!isBrowserProtocolObject(expected)) {
    return 'Enable dist-tag management on existing trusted publisher'
  }
  const permissions = Array.isArray(expected['permissions'])
    ? expected['permissions'].filter(
        (value): value is string => typeof value === 'string',
      )
    : []
  return [
    'Enable dist-tag management on existing trusted publisher',
    `Package: ${String(input['packageName'])}`,
    `ID: ${String(expected['id'])}`,
    `Repository: ${String(expected['repositoryOwner'])}/${String(expected['repositoryName'])}`,
    `Workflow: ${String(expected['workflowFilename'])}`,
    `Environment: ${String(expected['environmentName'])}`,
    `Permissions before: ${permissions.toSorted().join(', ') || '(none)'}`,
    `Permissions after: ${[...permissions, 'manageDistTags'].toSorted().join(', ')}`,
  ].join('\n')
}

function trustedPublisherApplySummary(input: Record<string, unknown>) {
  const desired = trustedPublisherBinding(input['desired'])
  const previous = trustedPublisherBinding(input['previous'])
  const packageName = input['packageName']
  if (!desired || typeof packageName !== 'string') {
    return `npm.trusted-publisher.apply\n${JSON.stringify(canonicalBrowserValue(input), null, 2)}`
  }
  return [
    previous ? 'Replace trusted publisher' : 'Add trusted publisher',
    `Package: ${packageName}`,
    ...(previous
      ? [`Previous binding: ${trustedPublisherBindingLabel(previous)}`]
      : []),
    `New binding: ${trustedPublisherBindingLabel(desired)}`,
    previous
      ? 'Removal: The previous binding will be removed.'
      : 'Removal: No existing binding will be removed.',
    'Staged publishing: Allowed',
    'Direct publishing: Disabled',
  ].join('\n')
}

interface TrustedPublisherBinding {
  environmentName: string
  repositoryName: string
  repositoryOwner: string
  workflowFilename: string
}

function trustedPublisherBinding(
  value: unknown,
): TrustedPublisherBinding | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const binding = value as Record<string, unknown>
  const environmentName = binding['environmentName']
  const repositoryName = binding['repositoryName']
  const repositoryOwner = binding['repositoryOwner']
  const workflowFilename = binding['workflowFilename']
  if (
    typeof environmentName !== 'string' ||
    typeof repositoryName !== 'string' ||
    typeof repositoryOwner !== 'string' ||
    typeof workflowFilename !== 'string'
  ) {
    return undefined
  }
  return {
    environmentName,
    repositoryName,
    repositoryOwner,
    workflowFilename,
  }
}

function trustedPublisherBindingLabel(
  binding: TrustedPublisherBinding,
): string {
  return `${binding.repositoryOwner}/${binding.repositoryName} · ${binding.workflowFilename} · ${binding.environmentName || 'No environment'}`
}
