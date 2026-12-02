import type { TSchema } from '@sinclair/typebox'

interface SchemaPathError {
  readonly schemaPath: string
}

interface SchemaPosition {
  readonly rank: readonly number[]
  readonly known: boolean
}

function decodePointerSegment(segment: string): string {
  return segment.replaceAll('~1', '/').replaceAll('~0', '~')
}

function schemaPosition(schema: unknown, schemaPath: string): SchemaPosition {
  if (schemaPath === '#') {
    return { known: true, rank: [] }
  }
  if (!schemaPath.startsWith('#/')) {
    return { known: false, rank: [] }
  }
  let current = schema
  const rank: number[] = []
  const segments = schemaPath.slice(2).split('/')
  for (
    let segmentIndex = 0, { length } = segments;
    segmentIndex < length;
    segmentIndex += 1
  ) {
    const encodedSegment = segments[segmentIndex]!
    const segment = decodePointerSegment(encodedSegment)
    if (Array.isArray(current) && isArrayIndex(segment)) {
      const index = Number(segment)
      if (index >= current.length) {
        return { known: false, rank }
      }
      current = current[index]
      rank.push(index)
      continue
    }
    if (typeof current !== 'object' || current === null) {
      return { known: false, rank }
    }
    const record = current as Record<string, unknown>
    const keys = Object.keys(record)
    const index = keys.indexOf(segment)
    if (index < 0) {
      return { known: false, rank }
    }
    current = record[segment]
    rank.push(index)
  }
  return { known: true, rank }
}

function isArrayIndex(segment: string): boolean {
  if (
    segment.length === 0 ||
    (segment.length > 1 && segment.charCodeAt(0) === 48)
  ) {
    return false
  }
  for (let index = 0, { length } = segment; index < length; index += 1) {
    const code = segment.charCodeAt(index)
    if (code < 48 || code > 57) {
      return false
    }
  }
  return true
}

function compareRanks(
  left: readonly number[],
  right: readonly number[],
): number {
  const length = Math.min(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const difference = left[index]! - right[index]!
    if (difference !== 0) {
      return difference
    }
  }
  return left.length - right.length
}

export function orderSchemaValidationErrors<Error extends SchemaPathError>(
  schema: TSchema,
  errors: readonly Error[],
): Error[] {
  const ordered = [...errors]
  let runStart = 0
  while (runStart < errors.length) {
    while (
      runStart < errors.length &&
      !schemaPosition(schema, errors[runStart]!.schemaPath).known
    ) {
      runStart += 1
    }
    let runEnd = runStart
    while (
      runEnd < errors.length &&
      schemaPosition(schema, errors[runEnd]!.schemaPath).known
    ) {
      runEnd += 1
    }
    const run = errors
      .slice(runStart, runEnd)
      .map((error, index) => ({
        __proto__: null,
        error,
        index,
        position: schemaPosition(schema, error.schemaPath),
      }))
      .toSorted((left, right) => {
        const difference = compareRanks(left.position.rank, right.position.rank)
        return difference === 0 ? left.index - right.index : difference
      })
    for (let index = 0; index < run.length; index += 1) {
      ordered[runStart + index] = run[index]!.error
    }
    runStart = runEnd + 1
  }
  return ordered
}
