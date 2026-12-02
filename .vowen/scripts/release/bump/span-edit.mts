/**
 * @file Byte-preserving manifest span editor with parse and deep-equality
 *   round-trip verification. Replaces string values at exact JSON or TOML
 *   paths while keeping every other byte (whitespace, comments, key order,
 *   line endings) intact.
 */

import { isDeepStrictEqual } from 'node:util'

import { parse as parseToml } from 'smol-toml'

export type SpanPath = ReadonlyArray<string | number>

export interface StringSpan {
  readonly path: SpanPath
  /**
   * Index of the first character inside the string quotes.
   */
  readonly start: number
  /**
   * Index of the closing quote.
   */
  readonly end: number
}

export interface SpanChange {
  readonly path: SpanPath
  readonly value: string
}

// Reject quotes, backslashes, and unescaped ASCII control characters (U+0000..U+001F).
// oxlint-disable-next-line eslint/no-control-regex -- Intentional guard against illegal JSON/TOML control chars.
const UNSAFE_REPLACEMENT_PATTERN = /["'\\\u0000-\u001f]/u

/**
 * Find the inner-quote span of every string value in valid JSON text.
 */
export function scanJsonStringSpans(text: string): StringSpan[] {
  const spans: StringSpan[] = []
  let index = text.startsWith('\uFEFF') ? 1 : 0

  const skipSpace = (): void => {
    while (index < text.length && ' \t\r\n'.includes(text[index]!)) {
      index += 1
    }
  }

  const readString = (): [number, number] => {
    index += 1
    const start = index
    while (text[index] !== '"') {
      if (index >= text.length) {
        throw new Error('Unterminated JSON string')
      }
      index += text[index] === '\\' ? 2 : 1
    }
    const end = index
    index += 1
    return [start, end]
  }

  const expectChar = (char: string): void => {
    skipSpace()
    if (text[index] !== char) {
      throw new Error(`Expected "${char}" at ${index} in JSON`)
    }
    index += 1
  }

  const readValue = (path: SpanPath): void => {
    skipSpace()
    const char = text[index]

    if (char === '"') {
      const [start, end] = readString()
      spans.push({ path, start, end })
      return
    }

    if (char === '{' || char === '[') {
      const close = char === '{' ? '}' : ']'
      index += 1
      skipSpace()
      if (text[index] === close) {
        index += 1
        return
      }
      for (let itemIndex = 0; ; itemIndex += 1) {
        let key: string | number = itemIndex
        if (close === '}') {
          skipSpace()
          const [start, end] = readString()
          key = JSON.parse(text.slice(start - 1, end + 1)) as string
          expectChar(':')
        }
        readValue([...path, key])
        skipSpace()
        if (text[index] === ',') {
          index += 1
          continue
        }
        expectChar(close)
        return
      }
    }

    while (index < text.length && !' \t\r\n,]}'.includes(text[index]!)) {
      index += 1
    }
  }

  readValue([])
  return spans
}

/**
 * Find the inner-quote span of every string value in valid TOML text.
 * Multi-line spans start after the leading newline that TOML trims.
 * Arrays of tables and array items record their numeric index in `path`.
 */
export function scanTomlStringSpans(text: string): StringSpan[] {
  const spans: StringSpan[] = []
  const arrays = new Map<string, number>()
  let table: SpanPath = []
  let index = text.startsWith('\uFEFF') ? 1 : 0

  const skipBlank = (includeNewlines: boolean): void => {
    while (index < text.length) {
      const char = text[index]
      if (
        char === ' ' ||
        char === '\t' ||
        char === '\r' ||
        (includeNewlines && char === '\n')
      ) {
        index += 1
      } else if (char === '#') {
        while (index < text.length && text[index] !== '\n') {
          index += 1
        }
      } else {
        return
      }
    }
  }

  const readQuoted = (quote: string): [number, number] => {
    index += 1
    const start = index
    while (text[index] !== quote) {
      if (index >= text.length || text[index] === '\n') {
        throw new Error('Unterminated TOML string')
      }
      index += quote === '"' && text[index] === '\\' ? 2 : 1
    }
    const end = index
    index += 1
    return [start, end]
  }

  const readKey = (): string[] => {
    const keys: string[] = []
    for (;;) {
      skipBlank(false)
      const char = text[index]
      if (char === '"') {
        const [start, end] = readQuoted('"')
        keys.push(JSON.parse(text.slice(start - 1, end + 1)) as string)
      } else if (char === "'") {
        const [start, end] = readQuoted("'")
        keys.push(text.slice(start, end))
      } else {
        const start = index
        while (index < text.length && /[A-Za-z0-9_-]/u.test(text[index]!)) {
          index += 1
        }
        if (start === index) {
          throw new Error(`Expected a TOML key at ${index}`)
        }
        keys.push(text.slice(start, index))
      }
      skipBlank(false)
      if (text[index] !== '.') {
        return keys
      }
      index += 1
    }
  }

  const resolveTablePath = (keys: readonly string[]): SpanPath => {
    const resolved: Array<string | number> = []
    for (const name of keys) {
      resolved.push(name)
      const arrayIndex = arrays.get(JSON.stringify(resolved))
      if (arrayIndex !== undefined) {
        resolved.push(arrayIndex)
      }
    }
    return resolved
  }

  const readMultilineString = (path: SpanPath): void => {
    const close = text.slice(index, index + 3)
    index += 3
    if (text.startsWith('\n', index)) {
      index += 1
    } else if (text.startsWith('\r\n', index)) {
      index += 2
    }
    const start = index
    while (!text.startsWith(close, index)) {
      if (index >= text.length) {
        throw new Error('Unterminated TOML string')
      }
      index += close === '"""' && text[index] === '\\' ? 2 : 1
    }
    index += 3
    while (text[index] === close[0]) {
      index += 1
    }
    spans.push({ path, start, end: index - 3 })
  }

  const readArrayValue = (path: SpanPath): void => {
    index += 1
    for (let itemIndex = 0; ; itemIndex += 1) {
      skipBlank(true)
      if (text[index] === ']') {
        index += 1
        return
      }
      readValue([...path, itemIndex])
      skipBlank(true)
      if (text[index] === ',') {
        index += 1
      }
    }
  }

  const readInlineTable = (path: SpanPath): void => {
    index += 1
    for (;;) {
      skipBlank(true)
      if (text[index] === '}') {
        index += 1
        return
      }
      readPair(path)
      skipBlank(true)
      if (text[index] === ',') {
        index += 1
      }
    }
  }

  const readValue = (path: SpanPath): void => {
    skipBlank(false)
    const char = text[index]

    if (text.startsWith('"""', index) || text.startsWith("'''", index)) {
      readMultilineString(path)
      return
    }
    if (char === '"' || char === "'") {
      const [start, end] = readQuoted(char)
      spans.push({ path, start, end })
      return
    }
    if (char === '[') {
      readArrayValue(path)
      return
    }
    if (char === '{') {
      readInlineTable(path)
      return
    }

    while (index < text.length && !',]}\n#'.includes(text[index]!)) {
      index += 1
    }
  }

  const readPair = (base: SpanPath): void => {
    const keys = readKey()
    if (text[index] !== '=') {
      throw new Error(`Expected "=" at ${index} in TOML`)
    }
    index += 1
    readValue([...base, ...keys])
  }

  for (;;) {
    skipBlank(true)
    if (index >= text.length) {
      return spans
    }

    if (text.startsWith('[[', index)) {
      index += 2
      const keys = readKey()
      const basePath = [
        ...resolveTablePath(keys.slice(0, -1)),
        keys[keys.length - 1]!,
      ]
      const id = JSON.stringify(basePath)
      const nextIndex = (arrays.get(id) ?? -1) + 1
      arrays.set(id, nextIndex)
      table = [...basePath, nextIndex]
      skipBlank(false)
      if (!text.startsWith(']]', index)) {
        throw new Error(`Expected "]]" at ${index} in TOML`)
      }
      index += 2
    } else if (text[index] === '[') {
      index += 1
      table = resolveTablePath(readKey())
      skipBlank(false)
      if (text[index] !== ']') {
        throw new Error(`Expected "]" at ${index} in TOML`)
      }
      index += 1
    } else {
      readPair(table)
    }
  }
}

function setAtPath(tree: unknown, path: SpanPath, value: string): unknown {
  if (path.length === 0) {
    return value
  }
  const [key, ...rest] = path
  if (Array.isArray(tree) && typeof key === 'number') {
    return tree.map((item, idx) =>
      idx === key ? setAtPath(item, rest, value) : item,
    )
  }
  if (tree !== null && typeof tree === 'object' && typeof key === 'string') {
    const clone = Object.create(Object.getPrototypeOf(tree) as object | null)
    Object.assign(clone, tree)
    Reflect.set(clone, key, setAtPath(Reflect.get(tree, key), rest, value))
    return clone
  }
  throw new Error(`Missing "${path.join('.')}" path`)
}

/**
 * Replace string values at each `change.path` in `text`, preserving every
 * other byte. Re-parses the output and asserts deep equality with the original
 * document mutated by `changes`.
 */
export function editManifestSpans(
  filePath: string,
  text: string,
  changes: readonly SpanChange[],
): string {
  if (changes.length === 0) {
    return text
  }
  const isJson = filePath.toLowerCase().endsWith('.json')
  const parseDoc = (input: string): unknown =>
    isJson
      ? JSON.parse(input.replace(/^\uFEFF/u, ''))
      : parseToml(input.replace(/^\uFEFF/u, ''))

  let scanned: StringSpan[]
  try {
    scanned = isJson ? scanJsonStringSpans(text) : scanTomlStringSpans(text)
  } catch (error) {
    throw new Error(
      `Cannot read "${filePath}": ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }

  const spans = new Map<string, StringSpan>()
  for (const span of scanned) {
    spans.set(JSON.stringify(span.path), span)
  }

  const seenPaths = new Set<string>()
  const resolved = changes
    .map(change => {
      if (UNSAFE_REPLACEMENT_PATTERN.test(change.value)) {
        throw new Error(`Cannot write "${change.value}" into "${filePath}"`)
      }
      const pathKey = JSON.stringify(change.path)
      if (seenPaths.has(pathKey)) {
        throw new Error(
          `Duplicate "${change.path.join('.')}" change for "${filePath}"`,
        )
      }
      seenPaths.add(pathKey)
      const span = spans.get(pathKey)
      if (!span) {
        throw new Error(
          `Missing "${change.path.join('.')}" string in "${filePath}"`,
        )
      }
      return { span, value: change.value }
    })
    .toSorted((left, right) => right.span.start - left.span.start)

  let output = text
  for (const { span, value } of resolved) {
    output = output.slice(0, span.start) + value + output.slice(span.end)
  }

  const expected = changes.reduce<unknown>(
    (tree, change) => setAtPath(tree, change.path, change.value),
    parseDoc(text),
  )
  if (!isDeepStrictEqual(parseDoc(output), expected)) {
    throw new Error(
      `Failed to edit "${filePath}": the result does not match the intended changes`,
    )
  }
  return output
}
