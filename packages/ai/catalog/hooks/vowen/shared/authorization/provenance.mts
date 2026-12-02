export type AuthorizationProvenance = 'agent' | 'human' | 'imported' | 'system'

const PROVENANCE_STRINGS = new Map<string, AuthorizationProvenance>([
  ['agent', 'agent'],
  ['assistant', 'agent'],
  ['human', 'human'],
  ['imported', 'imported'],
  ['meta', 'system'],
  ['peer', 'agent'],
  ['queued', 'human'],
  ['relay', 'agent'],
  ['relayed', 'agent'],
  ['subagent', 'agent'],
  ['sdk', 'system'],
  ['synthetic', 'agent'],
  ['system', 'system'],
  ['typed', 'human'],
])

const AGENT_BOOLEAN_FIELDS = [
  'agent',
  'is_agent',
  'isAgent',
  'is_relayed',
  'isRelayed',
  'is_synthetic',
  'isSynthetic',
  'relayed',
  'synthetic',
] as const
const IMPORTED_BOOLEAN_FIELDS = [
  'imported',
  'isImported',
  'is_imported',
] as const
const SYSTEM_BOOLEAN_FIELDS = ['isMeta', 'is_meta', 'meta'] as const
const NESTED_PROVENANCE_FIELDS = [
  'kind',
  'type',
  'name',
  'source',
  'provenance',
  'origin',
  'metadata',
  'meta',
  'flags',
  'content',
] as const

function booleanProvenance(
  record: Record<string, unknown>,
): AuthorizationProvenance | undefined {
  for (const field of AGENT_BOOLEAN_FIELDS) {
    if (record[field] === true) {
      return 'agent'
    }
  }
  for (const field of IMPORTED_BOOLEAN_FIELDS) {
    if (record[field] === true) {
      return 'imported'
    }
  }
  for (const field of SYSTEM_BOOLEAN_FIELDS) {
    if (record[field] === true) {
      return 'system'
    }
  }
  return undefined
}

function nestedProvenance(
  values: readonly unknown[],
  seen: Set<object>,
): AuthorizationProvenance | undefined {
  let positive: AuthorizationProvenance | undefined
  for (const value of values) {
    const result = provenanceMarker(value, seen)
    if (result === 'agent' || result === 'imported' || result === 'system') {
      return result
    }
    if (result === 'human') {
      positive = result
    }
  }
  return positive
}

function provenanceMarker(
  value: unknown,
  seen: Set<object> = new Set(),
): AuthorizationProvenance | undefined {
  if (typeof value === 'string') {
    return PROVENANCE_STRINGS.get(value.toLowerCase())
  }
  if (value === null || typeof value !== 'object') {
    return undefined
  }
  if (seen.has(value)) {
    return undefined
  }
  seen.add(value)
  if (Array.isArray(value)) {
    return nestedProvenance(value, seen)
  }
  const record = value as Record<string, unknown>
  return (
    booleanProvenance(record) ??
    nestedProvenance(
      NESTED_PROVENANCE_FIELDS.map(field => record[field]),
      seen,
    )
  )
}

export function authorizationProvenance(
  ...events: ReadonlyArray<Record<string, unknown>>
): AuthorizationProvenance {
  let positive: AuthorizationProvenance | undefined
  for (const event of events) {
    if (event['isMeta'] === true || event['is_meta'] === true) {
      return 'system'
    }
    const direct = provenanceMarker(event)
    if (direct === 'agent' || direct === 'imported' || direct === 'system') {
      return direct
    }
    if (direct === 'human') {
      positive = direct
    }
    for (const field of [
      'provenance',
      'origin',
      'source',
      'promptSource',
      'prompt_source',
      'sender',
      'metadata',
      'meta',
      'flags',
      'content',
    ]) {
      const result = provenanceMarker(event[field])
      if (result === 'agent' || result === 'imported' || result === 'system') {
        return result
      }
      if (result === 'human') {
        positive = result
      }
    }
  }
  return positive ?? 'human'
}
