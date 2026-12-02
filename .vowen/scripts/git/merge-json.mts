type LandJsonValue =
  | boolean
  | number
  | string
  | null
  | LandJsonValue[]
  | LandJsonObject

interface LandJsonObject {
  [key: string]: LandJsonValue
}

interface LandJsonDocument {
  indent: string
  lineEnding: string
  trailingNewline: string
  value: LandJsonValue
}

const LAND_JSON_MISSING = Symbol('missing JSON key')
const LAND_JSON_CONFLICT = Symbol('conflicting JSON edits')

type LandJsonEntry = LandJsonValue | typeof LAND_JSON_MISSING

function landJsonObject(value: LandJsonEntry): value is LandJsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function equalLandJson(left: LandJsonEntry, right: LandJsonEntry): boolean {
  if (left === right) {
    return true
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) {
      return false
    }
    for (let index = 0, { length } = left; index < length; index += 1) {
      if (!equalLandJson(left[index]!, right[index]!)) {
        return false
      }
    }
    return true
  }
  if (!landJsonObject(left) || !landJsonObject(right)) {
    return false
  }
  const keys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (keys.length !== rightKeys.length) {
    return false
  }
  for (let index = 0, { length } = keys; index < length; index += 1) {
    const key = keys[index]!
    if (key !== rightKeys[index] || !equalLandJson(left[key]!, right[key]!)) {
      return false
    }
  }
  return true
}

function parseLandJson(bytes: Buffer): LandJsonDocument | undefined {
  const text = bytes.toString('utf8')
  if (!bytes.equals(Buffer.from(text, 'utf8'))) {
    return undefined
  }
  const value = JSON.parse(text) as LandJsonValue
  const lineEnding = text.includes('\r\n') ? '\r\n' : '\n'
  const trailingNewline = text.endsWith(lineEnding) ? lineEnding : ''
  // Capture the first indented line after an LF or CRLF line ending.
  const indent = /\r?\n(?<indent>[ \t]+)\S/.exec(text)?.groups?.['indent'] ?? ''
  const formatted = JSON.stringify(value, null, indent).replaceAll(
    '\n',
    () => lineEnding,
  )
  if (formatted + trailingNewline !== text) {
    return undefined
  }
  return { indent, lineEnding, trailingNewline, value }
}

function reordersLandJson(
  current: LandJsonValue,
  base: LandJsonValue,
): boolean {
  if (!landJsonObject(current) || !landJsonObject(base)) {
    return false
  }
  const baseKeys = Object.keys(base).filter(key => Object.hasOwn(current, key))
  const currentKeys = Object.keys(current).filter(key =>
    Object.hasOwn(base, key),
  )
  for (let index = 0, { length } = baseKeys; index < length; index += 1) {
    const key = baseKeys[index]!
    if (key !== currentKeys[index]) {
      return true
    }
  }
  return false
}

function readLandJsonEntry(object: LandJsonObject, key: string): LandJsonEntry {
  return Object.hasOwn(object, key) ? object[key]! : LAND_JSON_MISSING
}

function mergeLandJsonKeys(
  current: LandJsonObject,
  base: LandJsonObject,
  incoming: LandJsonObject,
): string[] | typeof LAND_JSON_CONFLICT {
  const baseKeys = Object.keys(base)
  const currentReordered = reordersLandJson(current, base)
  const incomingReordered = reordersLandJson(incoming, base)
  if (currentReordered && incomingReordered) {
    const currentOrder = Object.keys(current).filter(
      key => Object.hasOwn(base, key) && Object.hasOwn(incoming, key),
    )
    const incomingOrder = Object.keys(incoming).filter(
      key => Object.hasOwn(base, key) && Object.hasOwn(current, key),
    )
    if (currentOrder.some((key, index) => key !== incomingOrder[index])) {
      return LAND_JSON_CONFLICT
    }
  }
  const sortedBaseKeys = baseKeys.toSorted()
  const sortedBase =
    baseKeys.every((key, index) => key === sortedBaseKeys[index]) &&
    !currentReordered &&
    !incomingReordered
  const keySet = new Set([
    ...Object.keys(currentReordered ? current : incoming),
    ...Object.keys(currentReordered ? incoming : current),
    ...baseKeys,
  ])
  return sortedBase ? [...keySet].toSorted() : [...keySet]
}

function mergeLandJsonEntry(
  current: LandJsonEntry,
  base: LandJsonEntry,
  incoming: LandJsonEntry,
): LandJsonEntry | typeof LAND_JSON_CONFLICT {
  if (equalLandJson(current, base)) {
    return incoming
  }
  if (equalLandJson(incoming, base)) {
    return current
  }
  if (
    Array.isArray(current) ||
    Array.isArray(incoming) ||
    Array.isArray(base)
  ) {
    return LAND_JSON_CONFLICT
  }
  if (
    !landJsonObject(current) ||
    !landJsonObject(base) ||
    !landJsonObject(incoming)
  ) {
    return equalLandJson(current, incoming) ? incoming : LAND_JSON_CONFLICT
  }
  const keys = mergeLandJsonKeys(current, base, incoming)
  if (keys === LAND_JSON_CONFLICT) {
    return LAND_JSON_CONFLICT
  }
  const merged: LandJsonObject = { __proto__: null }
  for (let index = 0, { length } = keys; index < length; index += 1) {
    const key = keys[index]!
    const entry = mergeLandJsonEntry(
      readLandJsonEntry(current, key),
      readLandJsonEntry(base, key),
      readLandJsonEntry(incoming, key),
    )
    if (entry === LAND_JSON_CONFLICT) {
      return LAND_JSON_CONFLICT
    }
    if (entry !== LAND_JSON_MISSING) {
      merged[key] = entry
    }
  }
  return merged
}

export function mergeLandJson(
  current: Buffer,
  base: Buffer,
  incoming: Buffer,
): Buffer | undefined {
  try {
    const currentDocument = parseLandJson(current)
    const baseDocument = parseLandJson(base)
    const incomingDocument = parseLandJson(incoming)
    if (!currentDocument || !baseDocument || !incomingDocument) {
      return undefined
    }
    const indent = mergeLandJsonEntry(
      currentDocument.indent,
      baseDocument.indent,
      incomingDocument.indent,
    )
    const lineEnding = mergeLandJsonEntry(
      currentDocument.lineEnding,
      baseDocument.lineEnding,
      incomingDocument.lineEnding,
    )
    const trailingNewline = mergeLandJsonEntry(
      currentDocument.trailingNewline,
      baseDocument.trailingNewline,
      incomingDocument.trailingNewline,
    )
    if (
      typeof indent !== 'string' ||
      typeof lineEnding !== 'string' ||
      typeof trailingNewline !== 'string'
    ) {
      return undefined
    }
    const merged = mergeLandJsonEntry(
      currentDocument.value,
      baseDocument.value,
      incomingDocument.value,
    )
    if (merged === LAND_JSON_CONFLICT || merged === LAND_JSON_MISSING) {
      return undefined
    }
    return Buffer.from(
      JSON.stringify(merged, null, indent).replaceAll('\n', () => lineEnding) +
        trailingNewline,
    )
  } catch {
    return undefined
  }
}
