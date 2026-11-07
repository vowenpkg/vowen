import type { TrustedPublisherBinding } from './collection.mts'
import type { TrustedPublisherPermissionBinding } from '../../../../ai/browser/bridge/protocol/contract.mts'

const MANAGE_DIST_TAGS = 'manageDistTags'
const KNOWN_PERMISSIONS = new Set([
  'createPackage',
  'createStagedPackage',
  MANAGE_DIST_TAGS,
])

export type TrustedPublisherPermissionPlan =
  | {
      action: 'noop'
      packageName: string
      current: TrustedPublisherPermissionBinding
    }
  | {
      action: 'edit-permissions'
      packageName: string
      input: {
        expected: TrustedPublisherPermissionBinding
        packageName: string
        permissionChanges: { manageDistTags: true }
      }
      desiredPermissions: readonly string[]
      previousPermissions: readonly string[]
    }
  | { action: 'blocked'; packageName: string; reason: string }

function permissionBinding(
  row: TrustedPublisherBinding,
): TrustedPublisherPermissionBinding | undefined {
  if (
    !row.id ||
    row.provider !== 'github' ||
    !row.repository ||
    !row.workflowFilename ||
    row.environmentName === undefined ||
    row.permissions.some(permission => !KNOWN_PERMISSIONS.has(permission)) ||
    (row.unknownClaims?.length ?? 0) > 0
  ) {
    return undefined
  }
  const separator = row.repository.indexOf('/')
  if (separator <= 0 || separator === row.repository.length - 1) {
    return undefined
  }
  return {
    environmentName: row.environmentName,
    id: row.id,
    permissions: [...row.permissions].toSorted(),
    provider: 'github',
    repositoryName: row.repository.slice(separator + 1),
    repositoryOwner: row.repository.slice(0, separator),
    workflowFilename: row.workflowFilename,
  }
}

export function planTrustedPublisherPermissions(config: {
  bindings: readonly TrustedPublisherBinding[]
  configId?: string | undefined
  packageName: string
}): TrustedPublisherPermissionPlan {
  if (config.bindings.some(binding => !permissionBinding(binding))) {
    return {
      action: 'blocked',
      packageName: config.packageName,
      reason:
        'registry inventory contains a binding with incomplete or unsupported identity or permissions',
    }
  }
  const eligible = config.configId
    ? config.bindings.filter(binding => binding.id === config.configId)
    : [...config.bindings]
  if (eligible.length !== 1) {
    return {
      action: 'blocked',
      packageName: config.packageName,
      reason: config.configId
        ? 'publisher ID did not select exactly one registry binding'
        : 'registry did not contain exactly one publisher binding; pass --id to select one',
    }
  }
  const current = permissionBinding(eligible[0]!)
  if (!current) {
    return {
      action: 'blocked',
      packageName: config.packageName,
      reason:
        'selected publisher has missing identity, ID, provider, or supported permissions',
    }
  }
  if (
    config.bindings.filter(binding => binding.id === current.id).length !== 1
  ) {
    return {
      action: 'blocked',
      packageName: config.packageName,
      reason: 'registry returned duplicate publisher IDs',
    }
  }
  const sameIdentityCount = config.bindings.filter(
    binding =>
      binding.provider === current.provider &&
      binding.repository ===
        `${current.repositoryOwner}/${current.repositoryName}` &&
      binding.workflowFilename === current.workflowFilename &&
      binding.environmentName === current.environmentName,
  ).length
  if (sameIdentityCount !== 1) {
    return {
      action: 'blocked',
      packageName: config.packageName,
      reason: 'registry returned duplicate publisher identities',
    }
  }
  if (current.permissions.includes(MANAGE_DIST_TAGS)) {
    return { action: 'noop', current, packageName: config.packageName }
  }
  const desiredPermissions = [
    ...current.permissions,
    MANAGE_DIST_TAGS,
  ].toSorted()
  return {
    action: 'edit-permissions',
    desiredPermissions,
    input: {
      expected: current,
      packageName: config.packageName,
      permissionChanges: { manageDistTags: true },
    },
    packageName: config.packageName,
    previousPermissions: current.permissions,
  }
}

export function sameTrustedPublisherObservation(
  before: readonly TrustedPublisherBinding[],
  after: readonly TrustedPublisherBinding[],
): boolean {
  const normalize = (bindings: readonly TrustedPublisherBinding[]) =>
    bindings
      .map(binding => ({
        __proto__: null,
        environmentName: binding.environmentName,
        file: binding.workflowFilename,
        id: binding.id,
        unknownClaims: [...(binding.unknownClaims ?? [])].toSorted(),
        permissions: [...binding.permissions].toSorted(),
        provider: binding.provider,
        repository: binding.repository,
      }))
      .toSorted((left, right) => (left.id ?? '').localeCompare(right.id ?? ''))
  return JSON.stringify(normalize(before)) === JSON.stringify(normalize(after))
}

export function verifiedPermissionDelta(config: {
  before: readonly TrustedPublisherBinding[]
  after: readonly TrustedPublisherBinding[]
  expected: TrustedPublisherPermissionBinding
}): boolean {
  if (config.before.length !== config.after.length) {
    return false
  }
  const match = config.after.filter(row => row.id === config.expected.id)
  if (match.length !== 1) {
    return false
  }
  const binding = permissionBinding(match[0]!)
  if (!binding) {
    return false
  }
  const identityMatches =
    binding.id === config.expected.id &&
    binding.provider === config.expected.provider &&
    binding.repositoryOwner === config.expected.repositoryOwner &&
    binding.repositoryName === config.expected.repositoryName &&
    binding.workflowFilename === config.expected.workflowFilename &&
    binding.environmentName === config.expected.environmentName
  const expectedPermissions = [
    ...config.expected.permissions,
    MANAGE_DIST_TAGS,
  ].toSorted()
  return (
    identityMatches &&
    JSON.stringify(binding.permissions) ===
      JSON.stringify(expectedPermissions) &&
    sameTrustedPublisherObservation(
      config.before.filter(row => row.id !== config.expected.id),
      config.after.filter(row => row.id !== config.expected.id),
    )
  )
}
