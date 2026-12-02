export interface CargoPublisherBinding {
  crate: string
  environment?: string | null | undefined
  id: number
  repository_name: string
  repository_owner: string
  workflow_filename: string
}

export interface CargoMigrationConfig {
  apply?: boolean | undefined
  crate: string
  from: string
  to: string
}

export interface CargoMigrationRegistry {
  create: (binding: CargoPublisherBinding) => Promise<void>
  list: () => Promise<readonly CargoPublisherBinding[]>
  remove: (id: number) => Promise<void>
}

function sameCargoPublisher(
  actual: CargoPublisherBinding,
  expected: CargoPublisherBinding,
): boolean {
  return (
    actual.crate === expected.crate &&
    (actual.environment ?? undefined) === (expected.environment ?? undefined) &&
    actual.repository_name === expected.repository_name &&
    actual.repository_owner === expected.repository_owner &&
    actual.workflow_filename === expected.workflow_filename
  )
}

export async function migrateCargoPublisher(
  config: CargoMigrationConfig,
  registry: CargoMigrationRegistry,
): Promise<{
  status: 'current' | 'migrated' | 'planned'
  from: string
  to: string
}> {
  const cfg = { __proto__: null, ...config }
  const { crate, from, to } = cfg
  for (const filename of [from, to]) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.ya?ml$/.test(filename)) {
      throw new Error('Trusted publisher workflow must be a YAML basename')
    }
  }
  const rows = await registry.list()
  validateCargoBindings(rows, crate)
  const source = rows.filter(row => row.workflow_filename === from)
  if (source.length !== 1) {
    throw new Error(
      'Trusted publisher source is absent or ambiguous; verify registry identity before migration',
    )
  }
  if (from === to) {
    return { status: 'current', from, to }
  }
  const previous = source[0]!
  const desired = { ...previous, workflow_filename: to }
  const matching = rows.filter(row => sameCargoPublisher(row, desired))
  if (matching.length > 1) {
    throw new Error('Trusted publisher destination is ambiguous')
  }
  if (!cfg.apply) {
    return { status: 'planned', from, to }
  }
  if (matching.length === 0) {
    if (rows.length >= 5) {
      throw new Error(
        'Trusted publisher configuration limit prevents safe migration',
      )
    }
    await registry.create(desired)
  }
  const created = await registry.list()
  validateCargoBindings(created, crate)
  if (
    created.filter(row => sameCargoPublisher(row, desired)).length !== 1 ||
    !created.some(
      row => row.id === previous.id && sameCargoPublisher(row, previous),
    )
  ) {
    throw new Error(
      'Trusted publisher replacement did not verify; source retained',
    )
  }
  await registry.remove(previous.id)
  const verified = await registry.list()
  validateCargoBindings(verified, crate)
  if (
    verified.some(row => row.id === previous.id) ||
    verified.filter(row => sameCargoPublisher(row, desired)).length !== 1
  ) {
    throw new Error('Trusted publisher migration did not verify')
  }
  return { status: 'migrated', from, to }
}

function validateCargoBindings(
  rows: readonly CargoPublisherBinding[],
  crate: string,
): void {
  if (new Set(rows.map(row => row.id)).size !== rows.length) {
    throw new Error('Trusted publisher registry returned duplicate identities')
  }
  for (const row of rows) {
    if (
      !Number.isSafeInteger(row.id) ||
      row.id <= 0 ||
      !row.repository_name ||
      !row.repository_owner
    ) {
      throw new Error('Trusted publisher registry identity is incomplete')
    }
    const supported = [
      'crate',
      'created_at',
      'environment',
      'id',
      'repository_name',
      'repository_owner',
      'repository_owner_id',
      'workflow_filename',
    ]
    if (Object.keys(row).some(key => !supported.includes(key))) {
      throw new Error(
        'Trusted publisher has unsupported restrictions; no settings changed',
      )
    }
  }
  if (rows.some(row => row.crate !== crate)) {
    throw new Error('Trusted publisher registry returned another crate')
  }
}
