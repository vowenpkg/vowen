/**
 * @file Zero-dependency YAML 1.2 subset primitives (quoted/plain scalars,
 *   mapping lines, inline flow sequences, and sequence markers) used by
 *   `workflows-actions-lock.mts`.
 */

export function parseQuotedScalar(
  text: string,
  quote: "'" | '"',
): { value: string; endIndex: number } | undefined {
  let out = ''
  for (let i = 1, { length } = text; i < length; i += 1) {
    const ch = text[i]!
    if (quote === "'") {
      if (ch === "'" && text[i + 1] === "'") {
        out += "'"
        i += 1
      } else if (ch === "'") {
        return { value: out, endIndex: i + 1 }
      } else {
        out += ch
      }
    } else if (ch === '\\' && i + 1 < length) {
      out += text[i + 1]!
      i += 1
    } else if (ch === '"') {
      return { value: out, endIndex: i + 1 }
    } else {
      out += ch
    }
  }
  return undefined
}

export function parseYamlScalar(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('#')) {
    return undefined
  }
  if (trimmed[0] === "'" || trimmed[0] === '"') {
    const parsed = parseQuotedScalar(trimmed, trimmed[0])
    if (!parsed) {
      return undefined
    }
    const rest = trimmed.slice(parsed.endIndex).trim()
    return !rest || rest.startsWith('#') ? parsed.value : undefined
  }
  const idx = trimmed.search(/\s#/u)
  return (idx === -1 ? trimmed : trimmed.slice(0, idx)).trim() || undefined
}

function findUnquotedColonIndex(trimmed: string): number {
  for (let i = 0, { length } = trimmed; i < length; i += 1) {
    if (trimmed[i] === ':') {
      const next = trimmed[i + 1]
      if (next === undefined || next === ' ' || next === '\t') {
        return i
      }
    }
  }
  return -1
}

export function parseMappingLine(
  trimmed: string,
): { key: string; rest: string } | undefined {
  if (trimmed[0] === "'" || trimmed[0] === '"') {
    const parsed = parseQuotedScalar(trimmed, trimmed[0])
    const after = parsed ? trimmed.slice(parsed.endIndex).trimStart() : ''
    return parsed && after.startsWith(':')
      ? { key: parsed.value, rest: after.slice(1).trim() }
      : undefined
  }
  const colonIdx = findUnquotedColonIndex(trimmed)
  if (colonIdx <= 0) {
    return undefined
  }
  const key = trimmed.slice(0, colonIdx).trim()
  return key ? { key, rest: trimmed.slice(colonIdx + 1).trim() } : undefined
}

export function stripRestComment(rest: string): string {
  if (!rest || rest.startsWith('#')) {
    return ''
  }
  if (rest[0] === "'" || rest[0] === '"') {
    return rest
  }
  const idx = rest.search(/\s#/u)
  return (idx === -1 ? rest : rest.slice(0, idx)).trim()
}

function skipHorizontalSpace(text: string, index: number): number {
  let i = index
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) {
    i += 1
  }
  return i
}

function readFlowItem(
  text: string,
  start: number,
): { value: string; nextIndex: number } | undefined {
  const ch = text[start]
  if (ch === "'" || ch === '"') {
    const parsed = parseQuotedScalar(text.slice(start), ch)
    return parsed
      ? { value: parsed.value, nextIndex: start + parsed.endIndex }
      : undefined
  }
  let end = start
  while (end < text.length && text[end] !== ',' && text[end] !== ']') {
    end += 1
  }
  const value = text.slice(start, end).trim()
  return value ? { value, nextIndex: end } : undefined
}

export function parseFlowSequence(raw: string): string[] | undefined {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('[')) {
    return undefined
  }
  const items: string[] = []
  let i = 1
  while (i < trimmed.length) {
    i = skipHorizontalSpace(trimmed, i)
    if (trimmed[i] === ']') {
      const trailing = trimmed.slice(i + 1).trim()
      return !trailing || trailing.startsWith('#') ? items : undefined
    }
    const item = readFlowItem(trimmed, i)
    if (!item) {
      return undefined
    }
    items.push(item.value)
    i = skipHorizontalSpace(trimmed, item.nextIndex)
    if (trimmed[i] === ',') {
      i += 1
    } else if (trimmed[i] !== ']') {
      return undefined
    }
  }
  return undefined
}

export function isSequenceItem(trimmed: string): boolean {
  return (
    trimmed === '-' || trimmed.startsWith('- ') || trimmed.startsWith('-\t')
  )
}
