import {
  INVENTORY_BOUNDS,
  inventoryOwnValue,
  REDACTED,
  redactInventoryBounded,
} from './redaction.mts'
import type { InventoryProjection } from './types.mts'

type ProjectionShape =
  | 'boolean'
  | 'number'
  | 'string'
  | 'nullable-string'
  | { [key: string]: ProjectionShape }
  | readonly [ProjectionShape]

const MEMBERSHIP_SHAPE: ProjectionShape = {
  org: { name: 'string', tfa_enforced: 'boolean' },
  role: 'string',
}
const COMMON_SHAPE: Record<string, ProjectionShape> = {
  auditLogEnabled: 'boolean',
  stagedPublishingEnabled: 'boolean',
  user: { name: 'string' },
  userEmailVerified: 'boolean',
}
const PROFILE_SHAPE: Record<string, ProjectionShape> = {
  ...COMMON_SHAPE,
  isAddingNewTotpDeprecated: 'boolean',
  memberships: { objects: [MEMBERSHIP_SHAPE], total: 'number' },
  tfaDevices: { mode: 'string', totp: { pending: 'boolean' }, webauthn: [{}] },
  tfaEnabled: 'boolean',
}
const STAGED_SHAPE: Record<string, ProjectionShape> = {
  ...COMMON_SHAPE,
  approvedStageId: 'string',
  failedApproveStageId: 'string',
  stagedVersions: {
    objects: [
      {
        name: 'string',
        version: 'string',
        package: 'string',
        stageId: 'string',
      },
    ],
    total: 'number',
  },
}
const ACCESS_SHAPE: Record<string, ProjectionShape> = {
  ...COMMON_SHAPE,
  canEditPackage: 'boolean',
  package: 'string',
  oidcPermissionsEnabled: 'boolean',
  formData: {
    'package-settings': {
      private: { value: 'boolean' },
      publishingAccess: { value: 'string' },
    },
  },
  oidcConnections: [
    {
      config: {
        durable_ids: {
          repository_id: 'nullable-string',
          repository_owner_id: 'nullable-string',
        },
        environment_name: 'nullable-string',
        repository_name: 'string',
        repository_owner: 'string',
        workflow: 'string',
      },
      config_id: 'string',
      created: 'string',
      deleted: 'nullable-string',
      permissions: ['string'],
      publisher: 'string',
      updated: 'string',
    },
  ],
}
const VERSIONS_SHAPE: Record<string, ProjectionShape> = {
  ...COMMON_SHAPE,
  package: 'string',
  versions: [
    {
      version: 'string',
      status: 'string',
      versionStatus: 'string',
      stageId: 'string',
    },
  ],
  packument: {
    name: 'string',
    distTags: { latest: 'string', staged: 'string' },
  },
}

export function inventoryProjectionKeys(): string[] {
  const keys = new Set(['context'])
  function visitShape(shape: ProjectionShape): void {
    if (typeof shape === 'string') {
      return
    }
    if (Array.isArray(shape)) {
      visitShape(shape[0]!)
      return
    }
    for (const [key, child] of Object.entries(shape)) {
      keys.add(key)
      visitShape(child)
    }
  }
  for (const shape of [
    COMMON_SHAPE,
    PROFILE_SHAPE,
    STAGED_SHAPE,
    ACCESS_SHAPE,
    VERSIONS_SHAPE,
  ]) {
    visitShape(shape)
  }
  return [...keys].toSorted()
}

interface ProjectionState {
  malformed: boolean
  truncated: boolean
}

function projectInventoryPrimitive(
  value: unknown,
  shape: string,
  state: ProjectionState,
): unknown {
  if (
    shape === 'nullable-string' &&
    (value === null || typeof value === 'string')
  ) {
    return value
  }
  if (
    typeof value === shape &&
    (shape !== 'number' || Number.isFinite(value))
  ) {
    return value
  }
  state.malformed = true
  return undefined
}

function projectInventoryArray(
  value: unknown,
  shape: ProjectionShape,
  state: ProjectionState,
): unknown {
  if (!Array.isArray(value)) {
    state.malformed = true
    return undefined
  }
  if (value.length > INVENTORY_BOUNDS.array) {
    state.truncated = true
  }
  const output = []
  for (
    let index = 0;
    index < Math.min(value.length, INVENTORY_BOUNDS.array);
    index += 1
  ) {
    const item = projectInventoryShape(
      inventoryOwnValue(value, String(index)),
      shape,
      state,
    )
    if (item !== undefined) {
      output.push(item)
    } else {
      state.malformed = true
    }
  }
  return output
}

function projectInventoryShape(
  value: unknown,
  shape: ProjectionShape,
  state: ProjectionState,
): unknown {
  if (value === undefined) {
    return undefined
  }
  if (typeof shape === 'string') {
    return projectInventoryPrimitive(value, shape, state)
  }
  if (Array.isArray(shape)) {
    return projectInventoryArray(value, shape[0]!, state)
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    state.malformed = true
    return undefined
  }
  const output: Record<string, unknown> = Object.create(null)
  for (const [key, child] of Object.entries(shape)) {
    const selected = projectInventoryShape(
      inventoryOwnValue(value, key),
      child,
      state,
    )
    if (selected !== undefined) {
      output[key] = selected
    }
  }
  return output
}

export function inventoryPrincipal(value: unknown): string | undefined {
  return typeof value === 'string' &&
    /^[a-z0-9][a-z0-9._-]{0,213}$/i.test(value) &&
    value !== 'self'
    ? value
    : undefined
}

function inventoryListComplete(value: unknown): boolean {
  const objects = inventoryOwnValue(value, 'objects')
  const total = inventoryOwnValue(value, 'total')
  return (
    Array.isArray(objects) &&
    Number.isSafeInteger(total) &&
    (total as number) >= 0 &&
    total === objects.length
  )
}

function inventoryRowsRecognized(
  base: string | undefined,
  context: Record<string, unknown>,
): boolean {
  if (base === 'profile') {
    const rows = inventoryOwnValue(context['memberships'], 'objects')
    return (
      !Array.isArray(rows) ||
      rows.every(
        row =>
          inventoryPrincipal(
            inventoryOwnValue(inventoryOwnValue(row, 'org'), 'name'),
          ) && typeof inventoryOwnValue(row, 'role') === 'string',
      )
    )
  }
  if (base === 'staged-packages') {
    const rows = inventoryOwnValue(context['stagedVersions'], 'objects')
    return (
      !Array.isArray(rows) ||
      rows.every(
        row =>
          typeof inventoryOwnValue(row, 'version') === 'string' &&
          (typeof inventoryOwnValue(row, 'name') === 'string' ||
            typeof inventoryOwnValue(row, 'package') === 'string'),
      )
    )
  }
  if (base === 'access') {
    const rows = context['oidcConnections']
    return (
      !Array.isArray(rows) ||
      rows.every(row => {
        const config = inventoryOwnValue(row, 'config')
        return ['repository_owner', 'repository_name', 'workflow'].every(
          key => typeof inventoryOwnValue(config, key) === 'string',
        )
      })
    )
  }
  return true
}

function inventoryPageShape(base: string): ProjectionShape {
  switch (base) {
    case 'profile':
      return PROFILE_SHAPE
    case 'staged-packages':
      return STAGED_SHAPE
    case 'access':
      return ACCESS_SHAPE
    case 'versions':
      return VERSIONS_SHAPE
    default:
      return COMMON_SHAPE
  }
}

function inventoryPageRecognized(
  base: string,
  context: Record<string, unknown>,
): boolean {
  if (base === 'profile') {
    return (
      typeof inventoryOwnValue(context['tfaDevices'], 'mode') === 'string' ||
      Array.isArray(inventoryOwnValue(context['memberships'], 'objects'))
    )
  }
  if (base === 'access') {
    return (
      Array.isArray(context['oidcConnections']) &&
      typeof context['package'] === 'string'
    )
  }
  if (base === 'staged-packages') {
    return (
      Array.isArray(inventoryOwnValue(context['stagedVersions'], 'objects')) &&
      Number.isSafeInteger(
        inventoryOwnValue(context['stagedVersions'], 'total'),
      )
    )
  }
  return false
}

function inventoryProjectionDiagnostics(
  base: string,
  context: Record<string, unknown>,
  state: ProjectionState,
): string[] {
  const recognized = inventoryPageRecognized(base, context)
  const diagnostics: string[] = []
  if (!recognized) {
    diagnostics.push(
      ['billing', 'org-teams', 'versions'].includes(base)
        ? 'unsupported-page-schema'
        : 'schema-drift',
    )
  }
  if (state.malformed || !inventoryRowsRecognized(base, context)) {
    diagnostics.push('malformed-field')
  }
  if (state.truncated) {
    diagnostics.push('projection-limit')
  }
  if (base === 'profile' && !inventoryListComplete(context['memberships'])) {
    diagnostics.push('membership-pagination-unproven')
  }
  if (
    base === 'staged-packages' &&
    !inventoryListComplete(context['stagedVersions'])
  ) {
    diagnostics.push('staged-pagination-unproven')
  }
  if (JSON.stringify(context).includes(REDACTED)) {
    diagnostics.push('credential-shaped-field')
  }
  return diagnostics
}

export function projectInventoryContext(
  pageId: string,
  value: unknown,
): InventoryProjection {
  const contextValue = inventoryOwnValue(value, 'context') ?? value
  const state = { malformed: false, truncated: false }
  const base = pageId.split(':')[0] ?? ''
  const projected = projectInventoryShape(
    contextValue,
    inventoryPageShape(base),
    state,
  )
  const bounded = redactInventoryBounded(projected)
  const context =
    bounded.value &&
    typeof bounded.value === 'object' &&
    !Array.isArray(bounded.value)
      ? (bounded.value as Record<string, unknown>)
      : (Object.create(null) as Record<string, unknown>)
  state.truncated ||= bounded.truncated
  const recognized = inventoryPageRecognized(base, context)
  const diagnostics = inventoryProjectionDiagnostics(base, context, state)
  return {
    __proto__: null,
    context,
    recognized,
    complete: recognized && diagnostics.length === 0,
    diagnostics,
  } as InventoryProjection
}
