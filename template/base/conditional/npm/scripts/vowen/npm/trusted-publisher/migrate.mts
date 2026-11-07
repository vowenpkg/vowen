export interface NpmPublisherBinding {
  allowedActions: string[]
  environmentName: string | undefined
  repositoryName: string | undefined
  repositoryOwner: string | undefined
  unmappedClaims?: string[] | undefined
  unmappedPermissions: string[]
  workflowFilename: string | undefined
}

export interface NpmMigrationRegistry {
  read: () => Promise<NpmPublisherBinding | undefined>
  save: (
    binding: NpmPublisherBinding,
    previous: NpmPublisherBinding,
  ) => Promise<void>
}

function assertMigratableNpmPublisher(
  current: NpmPublisherBinding | undefined,
): asserts current is NpmPublisherBinding & { environmentName: string } {
  if (
    !current?.repositoryName ||
    !current.repositoryOwner ||
    !current.environmentName
  ) {
    throw new Error(
      'Trusted publisher binding is incomplete; no settings changed',
    )
  }
  if (
    current.unmappedClaims?.length ||
    current.unmappedPermissions.length ||
    current.allowedActions.length === 0
  ) {
    throw new Error(
      'Trusted publisher has unsupported restrictions; no settings changed',
    )
  }
}

export async function migrateNpmPublisher(
  config: {
    apply?: boolean | undefined
    environmentRenames?: Readonly<Record<string, string>> | undefined
    from: string
    to: string
  },
  registry: NpmMigrationRegistry,
): Promise<{
  status: 'current' | 'migrated' | 'planned'
  from: string
  to: string
}> {
  const cfg = { __proto__: null, ...config }
  const { from, to } = cfg
  for (const filename of [from, to]) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.ya?ml$/.test(filename)) {
      throw new Error('Trusted publisher workflow must be a YAML basename')
    }
  }
  const current = await registry.read()
  assertMigratableNpmPublisher(current)
  const desired = {
    ...current,
    allowedActions: ['npm stage publish'],
    environmentName:
      cfg.environmentRenames?.[current.environmentName] ??
      current.environmentName,
    workflowFilename: to,
  }
  if (
    current.workflowFilename === to &&
    current.environmentName === desired.environmentName &&
    current.allowedActions.length === desired.allowedActions.length &&
    desired.allowedActions.every(action =>
      current.allowedActions.includes(action),
    )
  ) {
    return { status: 'current', from, to }
  }
  if (current.workflowFilename !== from && current.workflowFilename !== to) {
    throw new Error(
      'Trusted publisher source does not match; no settings changed',
    )
  }
  if (!cfg.apply) {
    return { status: 'planned', from, to }
  }
  await registry.save(desired, current)
  const verified = await registry.read()
  assertNpmPublisherMatches(verified, desired)
  return { status: 'migrated', from, to }
}

export function assertNpmPublisherMatches(
  actual: NpmPublisherBinding | undefined,
  expected: NpmPublisherBinding,
): void {
  if (
    !actual ||
    actual.repositoryName !== expected.repositoryName ||
    actual.repositoryOwner !== expected.repositoryOwner ||
    actual.environmentName !== expected.environmentName ||
    actual.workflowFilename !== expected.workflowFilename ||
    actual.unmappedClaims?.length ||
    actual.unmappedPermissions.length ||
    actual.allowedActions.length !== expected.allowedActions.length ||
    !expected.allowedActions.every(action =>
      actual.allowedActions.includes(action),
    )
  ) {
    throw new Error(
      'Trusted publisher state changed; inspect saved settings before retrying',
    )
  }
}
