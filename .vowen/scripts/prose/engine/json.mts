function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(item => sortJsonValue(item))
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .toSorted(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, sortJsonValue(item)]),
    )
  }
  return value
}

export function serializeProseJson(value: unknown): string {
  const serialized = JSON.stringify(sortJsonValue(value))
  if (serialized === undefined) {
    throw new TypeError(
      'Invalid prose JSON. Where: serialization input. Saw: an unsupported root value. Wanted: a JSON value. Fix: pass an object, array, or primitive JSON value.',
    )
  }
  return serialized
}
