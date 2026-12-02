/**
 * @file Pure, dependency-free YAML line and inline flow-collection scanning
 *   helpers for `pnpm-workspace.yaml` and config-dependency `config.yaml`.
 */

export function countIndent(line: string): number {
  let i = 0
  while (i < line.length && line.charCodeAt(i) === 32) {
    i += 1
  }
  return i
}

export function scanQuotedEnd(
  text: string,
  start: number,
  quote: "'" | '"',
): number {
  for (let i = start + 1, { length } = text; i < length; i += 1) {
    const ch = text[i]!
    if (quote === "'") {
      if (ch === "'") {
        if (text[i + 1] === "'") {
          i += 1
        } else {
          return i
        }
      }
    } else if (ch === '\\') {
      i += 1
    } else if (ch === '"') {
      return i
    }
  }
  return -1
}

export function stripYamlComment(raw: string): string {
  for (let i = 0, { length } = raw; i < length; i += 1) {
    const ch = raw[i]!
    if (ch === "'" || ch === '"') {
      const end = scanQuotedEnd(raw, i, ch)
      if (end === -1) {
        return raw.trim()
      }
      i = end
    } else if (
      ch === '#' &&
      (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')
    ) {
      return raw.slice(0, i).trim()
    }
  }
  return raw.trim()
}

export function stripInlineCommentAndQuotes(raw: string): string {
  const cleaned = stripYamlComment(raw)
  if (!cleaned) {
    return ''
  }
  const quote = cleaned[0]
  if (quote === "'" && cleaned.length >= 2 && cleaned.endsWith("'")) {
    return cleaned.slice(1, -1).replaceAll("''", "'").trim()
  }
  if (quote === '"' && cleaned.length >= 2 && cleaned.endsWith('"')) {
    return cleaned
      .slice(1, -1)
      .replace(/\\(["\\])/gu, '$1')
      .trim()
  }
  return cleaned
}

export function parseFlowListChunk(raw: string): {
  items: string[]
  closed: boolean
} {
  const cleaned = stripYamlComment(raw)
  const items: string[] = []
  let start = 0
  let closed = false
  for (let i = 0, { length } = cleaned; i <= length; i += 1) {
    const ch = cleaned[i]
    if (ch === "'" || ch === '"') {
      const end = scanQuotedEnd(cleaned, i, ch)
      if (end === -1) {
        break
      }
      i = end
    } else if (i === length || ch === ',' || ch === ']') {
      const item = stripInlineCommentAndQuotes(cleaned.slice(start, i))
      if (item) {
        items.push(item)
      }
      start = i + 1
      if (ch === ']') {
        closed = true
        break
      }
    }
  }
  return { items, closed }
}

export function splitKeyValue(
  trimmed: string,
): { key: string; rawValue: string } | undefined {
  const cleaned = stripYamlComment(trimmed)
  if (!cleaned || cleaned === '-' || cleaned.startsWith('- ')) {
    return undefined
  }
  const quote = cleaned[0]
  if (quote === "'" || quote === '"') {
    const closeIdx = scanQuotedEnd(cleaned, 0, quote)
    if (closeIdx === -1) {
      return undefined
    }
    const colonOffset = cleaned.slice(closeIdx + 1).search(/^\s*:/u)
    if (colonOffset === -1) {
      return undefined
    }
    const colonIdx = cleaned.indexOf(':', closeIdx + 1)
    const key = stripInlineCommentAndQuotes(cleaned.slice(0, closeIdx + 1))
    return key ? { key, rawValue: cleaned.slice(colonIdx + 1) } : undefined
  }
  const match = /:(?:\s|$)/u.exec(cleaned)
  const colonIdx = match ? match.index : cleaned.indexOf(':')
  if (colonIdx === -1) {
    return undefined
  }
  const key = cleaned.slice(0, colonIdx).trim()
  return key ? { key, rawValue: cleaned.slice(colonIdx + 1) } : undefined
}

export function parseFlowMapEntries(
  raw: string,
): Array<{ key: string; rawValue: string }> | undefined {
  const cleaned = stripYamlComment(raw)
  if (!cleaned.startsWith('{') || !cleaned.endsWith('}')) {
    return undefined
  }
  const inner = cleaned.slice(1, -1)
  const entries: Array<{ key: string; rawValue: string }> = []
  let start = 0
  let braceDepth = 0
  let bracketDepth = 0
  for (let i = 0, { length } = inner; i <= length; i += 1) {
    const ch = inner[i]
    if (ch === "'" || ch === '"') {
      const end = scanQuotedEnd(inner, i, ch)
      if (end === -1) {
        break
      }
      i = end
    } else if (ch === '{') {
      braceDepth += 1
    } else if (ch === '}') {
      braceDepth -= 1
    } else if (ch === '[') {
      bracketDepth += 1
    } else if (ch === ']') {
      bracketDepth -= 1
    } else if (
      (i === length || ch === ',') &&
      braceDepth === 0 &&
      bracketDepth === 0
    ) {
      const chunk = inner.slice(start, i).trim()
      if (chunk) {
        const kv = splitKeyValue(chunk)
        if (kv) {
          entries.push(kv)
        }
      }
      start = i + 1
    }
  }
  return entries
}
