/**
 * @file Low-level YAML line helpers for `pnpm-workspace-migrate.mts`:
 *   comment/quote splitting, block boundary & indent detection, and parsing
 *   of `allowBuilds:` and existing `permissions:` blocks.
 */

export interface ParsedBuildEntry {
  readonly leadingComments: readonly string[]
  readonly key: string
  readonly normalizedKey: string
  readonly value: 'true' | 'false'
  readonly inlineComment: string
}

export interface ExistingPermissionBlock {
  readonly key: string
  readonly headerIdx: number
  readonly endIdx: number
  readonly headerVal: string
  readonly headerComment: string
  readonly hasBuild: boolean
  readonly subIndent: string
}

const ALLOW_BUILD_ENTRY_RE =
  /^(\s+)((?:'[^']+'|"[^"]+"|[^:#\s][^:]*?))\s*:\s*(true|false)(\s+#.*)?$/u
const FLOW_SINGLE_PAIR_RE =
  /^((?:'[^']+'|"[^"]+"|[^:,\s{}]+))\s*:\s*(true|false)$/u

export function unquoteYamlKey(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

export function splitInlineComment(raw: string): {
  readonly value: string
  readonly comment: string
} {
  let inSingle = false
  let inDouble = false
  for (let i = 0, { length } = raw; i < length; i += 1) {
    const ch = raw[i]
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble
    } else if (ch === '#' && !inSingle && !inDouble) {
      const before = raw.slice(0, i)
      if (i === 0 || /\s/u.test(raw[i - 1]!)) {
        const trimmedBefore = before.trimEnd()
        return {
          value: trimmedBefore.trim(),
          comment: raw.slice(trimmedBefore.length),
        }
      }
    }
  }
  return { value: raw.trim(), comment: '' }
}

export function findBlockEnd(
  lines: readonly string[],
  startIdx: number,
): number {
  let end = startIdx + 1
  let lastContent = startIdx + 1
  for (let i = startIdx + 1, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (line.trim() === '') {
      end = i + 1
      continue
    }
    if (/^\s/u.test(line)) {
      end = i + 1
      lastContent = i + 1
      continue
    }
    break
  }
  return lastContent < end ? lastContent : end
}

export function detectBlockIndent(
  lines: readonly string[],
  startIdx: number,
  endIdx: number,
  fallback = '  ',
): string {
  for (let i = startIdx + 1; i < endIdx; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const indentMatch = /^(\s+)/u.exec(line)
    if (indentMatch?.[1]) {
      return indentMatch[1]
    }
  }
  return fallback
}

function splitTopLevelCommas(inner: string): string[] {
  const parts: string[] = []
  let current = ''
  let quote: "'" | '"' | undefined
  for (let i = 0, { length } = inner; i < length; i += 1) {
    const ch = inner[i]!
    if (quote) {
      current += ch
      if (ch === quote) {
        quote = undefined
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      current += ch
      continue
    }
    if (ch === ',') {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  parts.push(current)
  return parts
}

export function parseFlowBuildEntries(
  rawValue: string,
): ParsedBuildEntry[] | undefined {
  const trimmed = rawValue.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return undefined
  }
  const inner = trimmed.slice(1, -1).trim()
  if (!inner) {
    return []
  }
  const entries: ParsedBuildEntry[] = []
  const parts = splitTopLevelCommas(inner)
  for (let i = 0, { length } = parts; i < length; i += 1) {
    const seg = parts[i]!.trim()
    if (!seg) {
      if (i === length - 1) {
        continue
      }
      return undefined
    }
    const match = FLOW_SINGLE_PAIR_RE.exec(seg)
    if (!match) {
      return undefined
    }
    const key = match[1]!.trim()
    const value = match[2]! as 'true' | 'false'
    entries.push({
      leadingComments: [],
      key,
      normalizedKey: unquoteYamlKey(key),
      value,
      inlineComment: '',
    })
  }
  return entries.length > 0 ? entries : undefined
}

export function parseBlockBuildEntries(blockLines: readonly string[]): {
  readonly entries: ParsedBuildEntry[]
  readonly trailingComments: readonly string[]
  readonly ok: boolean
} {
  const entries: ParsedBuildEntry[] = []
  let pendingComments: string[] = []
  for (const line of blockLines) {
    const trimmed = line.trim()
    if (!trimmed) {
      continue
    }
    if (trimmed.startsWith('#')) {
      pendingComments.push(line)
      continue
    }
    const match = ALLOW_BUILD_ENTRY_RE.exec(line)
    if (!match) {
      return { entries: [], trailingComments: [], ok: false }
    }
    const key = match[2]!.trim()
    const value = match[3]! as 'true' | 'false'
    const inlineComment = match[4] ?? ''
    entries.push({
      leadingComments: pendingComments,
      key,
      normalizedKey: unquoteYamlKey(key),
      value,
      inlineComment,
    })
    pendingComments = []
  }
  return { entries, trailingComments: pendingComments, ok: true }
}

export function renderPermissionEntries(
  entries: readonly ParsedBuildEntry[],
  skipKeys: ReadonlySet<string>,
  pkgIndent = '  ',
  subIndent = '    ',
): string[] {
  const out: string[] = []
  for (const entry of entries) {
    if (skipKeys.has(entry.normalizedKey)) {
      continue
    }
    for (const commentLine of entry.leadingComments) {
      out.push(`${pkgIndent}${commentLine.trimStart()}`)
    }
    out.push(`${pkgIndent}${entry.key}:`)
    out.push(`${subIndent}build: ${entry.value}${entry.inlineComment}`)
  }
  return out
}

export function collectExistingPermissions(
  lines: readonly string[],
  permStart: number,
  permEnd: number,
  pkgIndent: string,
  defaultSubIndent: string,
): Map<string, ExistingPermissionBlock> {
  const map = new Map<string, ExistingPermissionBlock>()
  const headers: Array<{
    readonly key: string
    readonly idx: number
    readonly headerVal: string
    readonly headerComment: string
  }> = []
  for (let i = permStart + 1; i < permEnd; i += 1) {
    const line = lines[i]!
    if (!line.startsWith(pkgIndent) || /^\s/u.test(line.slice(pkgIndent.length))) {
      continue
    }
    const rest = line.slice(pkgIndent.length)
    if (!rest || rest.startsWith('#')) {
      continue
    }
    const match = /^((?:'[^']+'|"[^"]+"|[^:#\s][^:]*?))\s*:(.*)$/u.exec(rest)
    if (match?.[1]) {
      const { value, comment } = splitInlineComment(match[2] ?? '')
      headers.push({
        key: unquoteYamlKey(match[1]),
        idx: i,
        headerVal: value,
        headerComment: comment,
      })
    }
  }
  for (let h = 0, { length } = headers; h < length; h += 1) {
    const cur = headers[h]!
    const nextIdx = h + 1 < length ? headers[h + 1]!.idx : permEnd
    let blockEnd = cur.idx + 1
    for (let i = cur.idx + 1; i < nextIdx; i += 1) {
      if (lines[i]!.trim() !== '') {
        blockEnd = i + 1
      }
    }
    const subIndent = detectBlockIndent(
      lines,
      cur.idx,
      blockEnd,
      defaultSubIndent,
    )
    const hasBuild =
      cur.headerVal.startsWith('{') && cur.headerVal.endsWith('}')
        ? /\bbuild\s*:/u.test(cur.headerVal)
        : lines
            .slice(cur.idx + 1, blockEnd)
            .some(
              ln =>
                ln.startsWith(subIndent) &&
                /^build\s*:/u.test(ln.slice(subIndent.length)),
            )
    map.set(cur.key, {
      key: cur.key,
      headerIdx: cur.idx,
      endIdx: blockEnd,
      headerVal: cur.headerVal,
      headerComment: cur.headerComment,
      hasBuild,
      subIndent,
    })
  }
  return map
}
