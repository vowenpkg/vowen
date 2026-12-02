import type { CoverageFileFinal } from './coverage-merge.mts'

import { coverageLocationKey as locationKey } from './coverage-normalize.mts'

/**
 * Align statement and branch IDs by their complete source locations.
 * Functions match name, body location, and declaration start; source-map
 * declaration end widths do not change the function identity.
 */
export function alignCoverage(
  reference: CoverageFileFinal,
  incoming: CoverageFileFinal,
): CoverageFileFinal {
  const aligned = { ...incoming }
  for (const [counter, map] of [
    ['s', 'statementMap'],
    ['f', 'fnMap'],
    ['b', 'branchMap'],
  ] as const) {
    const left = reference[map] ?? {}
    const right = incoming[map] ?? {}
    const ids = indexLocations(left, right, map)
    const counts: Record<string, number | number[]> = {}
    for (const [id, count] of Object.entries(incoming[counter] ?? {})) {
      if (!(id in right)) {
        throw new Error(`Missing coverage ${map} for counter ${id}`)
      }
      const target = ids.get(coverageEntryKey(right[id], map))
      if (target === undefined) {
        throw new Error(`Incompatible coverage ${map}`)
      }
      checkBranch(count, reference.b?.[target])
      counts[target] = count
    }
    const referenceIds = Object.keys(reference[counter] ?? {})
    for (let i = 0, { length } = referenceIds; i < length; i += 1) {
      const id = referenceIds[i]!
      if (!(id in left) || !(id in counts)) {
        throw new Error(`Missing coverage ${map} for counter ${id}`)
      }
    }
    Object.assign(aligned, { [counter]: counts, [map]: left })
  }
  return aligned
}

export function mergeExactCoverageLocations(
  reference: CoverageFileFinal,
  incoming: CoverageFileFinal,
): CoverageFileFinal {
  const merged = { ...reference }
  for (const [counter, map] of [
    ['s', 'statementMap'],
    ['f', 'fnMap'],
    ['b', 'branchMap'],
  ] as const) {
    const left = reference[map] ?? {}
    const right = incoming[map] ?? {}
    const referenceIds = uniqueLocations(left, map)
    const incomingIds = uniqueLocations(right, map)
    const counts: Record<string, number | number[]> = {
      ...reference[counter],
    }
    for (const [key, id] of referenceIds) {
      const incomingId = incomingIds.get(key)
      if (id === undefined || incomingId === undefined) {
        continue
      }
      const current = counts[id]
      const next = incoming[counter]?.[incomingId]
      if (current !== undefined) {
        counts[id] = mergeLocationHits(current, next)
      }
    }
    Object.assign(merged, { [counter]: counts })
  }
  return merged
}

function mergeLocationHits(
  current: number | number[],
  next: number | number[] | undefined,
): number | number[] {
  if (typeof current === 'number' && typeof next === 'number') {
    return Number.isFinite(next) && next >= 0
      ? Math.max(current, next)
      : current
  }
  if (
    Array.isArray(current) &&
    Array.isArray(next) &&
    current.length === next.length &&
    next.every(value => Number.isFinite(value) && value >= 0)
  ) {
    return current.map((value, index) => Math.max(value, next[index]!))
  }
  return current
}

function uniqueLocations(
  entries: Record<string, unknown>,
  map: string,
): Map<string, string | undefined> {
  const ids = new Map<string, string | undefined>()
  for (const [id, value] of Object.entries(entries)) {
    const key = coverageEntryKey(value, map)
    ids.set(key, ids.has(key) ? undefined : id)
  }
  return ids
}

function checkBranch(
  count: number | number[],
  expected: number[] | undefined,
): void {
  if (Array.isArray(count) && count.length !== expected?.length) {
    throw new Error('Incompatible coverage branch arms')
  }
}

function indexLocations(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
  map: string,
): Map<string, string> {
  const entries = Object.entries(left)
  const ids = new Map(
    entries.map(([id, value]) => [coverageEntryKey(value, map), id]),
  )
  if (
    ids.size !== entries.length ||
    entries.length !== Object.keys(right).length
  ) {
    throw new Error(`Incompatible coverage ${map}`)
  }
  return ids
}

function coverageEntryKey(value: unknown, map: string): string {
  if (
    map === 'fnMap' &&
    typeof value === 'object' &&
    value !== null &&
    'name' in value &&
    'loc' in value &&
    'decl' in value &&
    typeof value.decl === 'object' &&
    value.decl !== null &&
    'start' in value.decl
  ) {
    return locationKey({
      name: value.name,
      loc: value.loc,
      declStart: value.decl.start,
    })
  }
  return locationKey(value)
}

export function preservesInitializerHits(
  reference: CoverageFileFinal,
  incoming: CoverageFileFinal,
): boolean {
  if (
    Object.values(reference.f ?? {}).some(hits => hits !== 0) ||
    Object.values(reference.b ?? {}).some(arms => arms.some(hits => hits !== 0))
  ) {
    return false
  }
  return (
    matchingCounterShapes(reference, incoming) &&
    preservesStatementHits(reference, incoming)
  )
}

function matchingCounterShapes(
  reference: CoverageFileFinal,
  incoming: CoverageFileFinal,
): boolean {
  for (const [counter, map] of [
    ['s', 'statementMap'],
    ['f', 'fnMap'],
    ['b', 'branchMap'],
  ] as const) {
    for (const entry of [reference, incoming]) {
      const ids = Object.keys(entry[counter] ?? {})
      const locations = entry[map] ?? {}
      if (
        ids.length !== Object.keys(locations).length ||
        ids.some(id => !Object.hasOwn(locations, id))
      ) {
        return false
      }
    }
    if (
      Object.keys(reference[counter] ?? {}).length !==
      Object.keys(incoming[counter] ?? {}).length
    ) {
      return false
    }
  }
  const armCount = (entry: CoverageFileFinal) =>
    Object.values(entry.b ?? {}).reduce((total, arms) => total + arms.length, 0)
  if (armCount(reference) !== armCount(incoming)) {
    return false
  }
  return true
}

function preservesStatementHits(
  reference: CoverageFileFinal,
  incoming: CoverageFileFinal,
): boolean {
  const referenceIds = uniqueLocations(
    reference.statementMap ?? {},
    'statementMap',
  )
  const incomingIds = uniqueLocations(
    incoming.statementMap ?? {},
    'statementMap',
  )
  let preserved = false
  for (const [id, hits] of Object.entries(reference.s ?? {})) {
    if (hits === 0) {
      continue
    }
    const location = reference.statementMap?.[id]
    if (!location || !Number.isFinite(hits) || hits < 0) {
      return false
    }
    const key = coverageEntryKey(location, 'statementMap')
    const incomingId = incomingIds.get(key)
    if (referenceIds.get(key) !== id || incomingId === undefined) {
      return false
    }
    const count = incoming.s?.[incomingId]
    if (!dominatesHitCount(count, hits)) {
      return false
    }
    preserved = true
  }
  return preserved
}

function dominatesHitCount(
  incoming: number | undefined,
  reference: number,
): boolean {
  return (
    incoming !== undefined && Number.isFinite(incoming) && incoming >= reference
  )
}
