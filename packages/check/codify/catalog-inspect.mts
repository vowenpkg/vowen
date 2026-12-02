/**
 * @file Single-pass TypeScript `.mts` source metadata inspector for the
 *   code-is-law script catalog (`isCli`, `describe`, `help`, `heavyJob`,
 *   exports).
 */

export interface ScriptCatalogEntry {
  path: string
  isCli: boolean
  describe: string
  help?: string
  heavyJob?: string
  json?: boolean | string
  intents?: string[]
  replaces?: string[]
  npmScript?: string
  exports: string[]
}

const LINE_COMMENT_RE = /^\/\/\s*(.+)/u
const DIRECTIVE_COMMENT_RE = /^(?:\/\/\s*max-file-lines:[^\n]*\n\s*)+/u
const EXPORT_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/u
const STRING_LITERAL_RE = /'([^'\n]+)'|"([^"\n]+)"/gu
const SCRIPT_META_DECL_RE =
  /^(?:export\s+)?const\s+(?:SCRIPT_META|scriptMeta|meta)\b(?:\s*:\s*[^=\n]+)?\s*=\s*\{/gmu
const META_FIELD_RE =
  /\b(describe|help|heavyJob)\s*:\s*(?:'((?:\\.|[^'\\\n])+)'|"((?:\\.|[^"\\\n])+)")|\bjson\s*:\s*(true\b|false\b|'(?:native|result|envelope)'|"(?:native|result|envelope)")|\b(intents|replaces)\s*:\s*\[([^\]]*)\]/gu
const SCRIPT_EXPORT_RE =
  /^export\s+(?:(?:async\s+)?(?:function|const|let|class|interface|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)|(?:type\s+)?\{([^}]+)\})/gmu
const CLI_CALL_MARKER_RE =
  /(?<!\bfunction\s+)\b(?:runMain|isMainModule)\s*\(|import\.meta\.url\s*===/u

function stripCommentsAndStrings(source: string): string {
  let out = ''
  let segmentStart = 0
  for (let i = 0, { length } = source; i < length; i += 1) {
    const skipped = skipCommentOrString(source, i)
    if (skipped !== -1) {
      if (i > segmentStart) {
        out += source.slice(segmentStart, i)
      }
      out += ' '
      i = skipped
      segmentStart = i + 1
    }
  }
  if (segmentStart < source.length) {
    out += source.slice(segmentStart)
  }
  return out
}

const REGEX_PRECEDING_PUNCT = new Set([
  '=',
  '(',
  ',',
  '[',
  '!',
  '&',
  '|',
  '?',
  ':',
  ';',
  '{',
  '}',
  '~',
  '^',
  '+',
  '-',
  '*',
  '%',
  '<',
  '>',
])

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'yield',
  'await',
  'new',
  'else',
  'do',
])

function canStartRegexLiteral(source: string, index: number): boolean {
  let k = index - 1
  while (k >= 0 && /\s/u.test(source[k]!)) {
    k -= 1
  }
  if (k < 0) {
    return true
  }
  const prev = source[k]!
  if (REGEX_PRECEDING_PUNCT.has(prev)) {
    return true
  }
  if (/[A-Za-z0-9_$]/u.test(prev)) {
    let start = k
    while (start > 0 && /[A-Za-z0-9_$]/u.test(source[start - 1]!)) {
      start -= 1
    }
    return REGEX_PRECEDING_KEYWORDS.has(source.slice(start, k + 1))
  }
  return false
}

function skipRegexLiteral(source: string, index: number): number {
  let inCharClass = false
  for (let j = index + 1, { length } = source; j < length; j += 1) {
    const c = source[j]
    if (c === '\\') {
      j += 1
    } else if (c === '\n') {
      return -1
    } else if (c === '[') {
      inCharClass = true
    } else if (c === ']') {
      inCharClass = false
    } else if (c === '/' && !inCharClass) {
      let end = j
      while (end + 1 < length && /[a-z]/iu.test(source[end + 1]!)) {
        end += 1
      }
      return end
    }
  }
  return -1
}

function skipTemplateLiteral(source: string, index: number): number {
  for (let j = index + 1, { length } = source; j < length; j += 1) {
    const c = source[j]
    if (c === '\\') {
      j += 1
    } else if (c === '`') {
      return j
    } else if (c === '$' && source[j + 1] === '{') {
      let depth = 1
      j += 2
      for (; j < length && depth > 0; j += 1) {
        const inner = skipCommentOrString(source, j)
        if (inner !== -1) {
          j = inner
          continue
        }
        if (source[j] === '{') {
          depth += 1
        } else if (source[j] === '}') {
          depth -= 1
          if (depth === 0) {
            break
          }
        }
      }
    }
  }
  return source.length
}

function skipQuotedString(
  source: string,
  index: number,
  quote: string,
): number {
  for (let j = index + 1, { length } = source; j < length; j += 1) {
    const c = source[j]
    if (c === '\\') {
      j += 1
    } else if (c === quote) {
      return j
    } else if (c === '\n') {
      return -1
    }
  }
  return -1
}

function skipCommentOrString(source: string, index: number): number {
  const ch = source[index]!
  if (ch === '/') {
    const next = source[index + 1] ?? ''
    if (next === '/') {
      const nl = source.indexOf('\n', index + 2)
      return nl === -1 ? source.length : nl
    }
    if (next === '*') {
      const end = source.indexOf('*/', index + 2)
      return end === -1 ? source.length : end + 1
    }
    return canStartRegexLiteral(source, index)
      ? skipRegexLiteral(source, index)
      : -1
  }
  if (ch === '`') {
    return skipTemplateLiteral(source, index)
  }
  if (ch === "'" || ch === '"') {
    return skipQuotedString(source, index, ch)
  }
  return -1
}

function extractScriptMetaBlock(source: string): string | undefined {
  SCRIPT_META_DECL_RE.lastIndex = 0
  let lastDecl: RegExpExecArray | null = null
  let decl = SCRIPT_META_DECL_RE.exec(source)
  while (decl !== null) {
    lastDecl = decl
    decl = SCRIPT_META_DECL_RE.exec(source)
  }
  if (!lastDecl) {
    return undefined
  }
  const openIdx = lastDecl.index + lastDecl[0].length - 1
  let depth = 0
  for (let i = openIdx, { length } = source; i < length; i += 1) {
    const skipped = skipCommentOrString(source, i)
    if (skipped !== -1) {
      i = skipped
      continue
    }
    const ch = source[i]
    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        return source.slice(openIdx, i + 1)
      }
    }
  }
  return undefined
}

function parseStringArray(raw: string): string[] {
  const items: string[] = []
  STRING_LITERAL_RE.lastIndex = 0
  let m = STRING_LITERAL_RE.exec(raw)
  while (m !== null) {
    const val = m[1] ?? m[2]
    if (val && !val.includes('${')) {
      items.push(val)
    }
    m = STRING_LITERAL_RE.exec(raw)
  }
  return items
}

function clampDescription(text: string, maxLen = 160): string {
  if (text.length <= maxLen) {
    return text
  }
  let sliced = text.slice(0, maxLen).trimEnd()
  const backticks = sliced.match(/`/gu)?.length ?? 0
  if (backticks % 2 === 1) {
    const lastTick = sliced.lastIndexOf('`')
    if (lastTick > 0) {
      sliced = sliced.slice(0, lastTick).trimEnd()
    }
  }
  return sliced.replace(/[-:,;(\s]+$/u, '')
}

function isNumberedListDot(text: string, index: number): boolean {
  const prev = text[index - 1]
  if (!prev || !/\d/u.test(prev)) {
    return false
  }
  return index === 1 || /\s/u.test(text[index - 2] ?? '')
}

function firstSentenceRespectingBackticks(text: string): string {
  let inBackticks = false
  for (let i = 0, { length } = text; i < length; i += 1) {
    const ch = text[i]!
    if (ch === '`') {
      inBackticks = !inBackticks
      continue
    }
    if (inBackticks || (ch !== '.' && ch !== '!' && ch !== '?')) {
      continue
    }
    if (ch === '.' && isNumberedListDot(text, i)) {
      continue
    }
    const next = text[i + 1]
    if (next === undefined || /\s/u.test(next)) {
      return text.slice(0, i + 1)
    }
  }
  return text
}

export function extractLeadingComment(source: string): string {
  const withoutShebang = source.replace(/^#![^\n]*\n/u, '').trimStart()
  const tail = withoutShebang.replace(DIRECTIVE_COMMENT_RE, '').trimStart()
  if (tail.startsWith('/**')) {
    const end = tail.indexOf('*/', 3)
    if (end !== -1) {
      const cleaned = tail
        .slice(3, end)
        .split('\n')
        .map(line => line.replace(/^\s*\*\s?/u, '').trim())
        .filter(
          line =>
            line.length > 0 &&
            !line.startsWith('@param') &&
            !line.startsWith('@returns'),
        )
        .map(line => line.replace(/^@file\s+/u, ''))
        .join(' ')
        .replace(/\s+/gu, ' ')
        .trim()
      if (cleaned.length > 0) {
        return clampDescription(firstSentenceRespectingBackticks(cleaned))
      }
    }
  }
  const lineMatch = LINE_COMMENT_RE.exec(tail)
  return lineMatch?.[1] ? clampDescription(lineMatch[1].trim()) : ''
}

interface ExtractedMetaFields {
  describe?: string
  help?: string
  heavyJob?: string
  json?: boolean | string
  intents?: string[]
  replaces?: string[]
}

function parseJsonMetaFlag(raw: string): boolean | string {
  if (raw === 'true') {
    return true
  }
  if (raw === 'false') {
    return false
  }
  return raw.slice(1, -1)
}

function applyMetaMatch(
  metaMatch: RegExpExecArray,
  fields: ExtractedMetaFields,
): void {
  if (metaMatch[1]) {
    const value = metaMatch[2]
      ? metaMatch[2].replace(/\\'/gu, "'")
      : metaMatch[3]?.replace(/\\"/gu, '"')
    if (!value) {
      return
    }
    const key = metaMatch[1] as 'describe' | 'help' | 'heavyJob'
    if (fields[key] === undefined) {
      fields[key] = value.trim()
    }
    return
  }
  if (metaMatch[4] && fields.json === undefined) {
    fields.json = parseJsonMetaFlag(metaMatch[4])
    return
  }
  if (metaMatch[5]) {
    const items = parseStringArray(metaMatch[6] ?? '')
    const key = metaMatch[5] as 'intents' | 'replaces'
    if (items.length > 0 && fields[key] === undefined) {
      fields[key] = items
    }
  }
}

function extractMetaFields(source: string): ExtractedMetaFields {
  const fields: ExtractedMetaFields = {}
  const metaBlock = extractScriptMetaBlock(source)
  if (!metaBlock) {
    return fields
  }
  META_FIELD_RE.lastIndex = 0
  let metaMatch = META_FIELD_RE.exec(metaBlock)
  while (metaMatch !== null) {
    applyMetaMatch(metaMatch, fields)
    metaMatch = META_FIELD_RE.exec(metaBlock)
  }
  return fields
}

function addExportClauseNames(clause: string, names: Set<string>): void {
  for (const part of clause.split(',')) {
    const cleaned = part
      .trim()
      .replace(/^type\s+/u, '')
      .trim()
    if (!cleaned) {
      continue
    }
    const segments = cleaned.split(/\s+as\s+/u)
    const exported = (segments[1] ?? segments[0] ?? '').trim()
    if (EXPORT_IDENT_RE.test(exported)) {
      names.add(exported)
    }
  }
}

export function inspectScriptSource(
  relPath: string,
  source: string,
): ScriptCatalogEntry {
  const names = new Set<string>()
  SCRIPT_EXPORT_RE.lastIndex = 0
  let match = SCRIPT_EXPORT_RE.exec(source)
  while (match !== null) {
    if (match[1]) {
      names.add(match[1])
    } else if (match[2]) {
      addExportClauseNames(match[2], names)
    }
    match = SCRIPT_EXPORT_RE.exec(source)
  }
  const isCli =
    source.startsWith('#!/') ||
    CLI_CALL_MARKER_RE.test(stripCommentsAndStrings(source))

  const fields = extractMetaFields(source)
  const entry: ScriptCatalogEntry = {
    path: relPath,
    isCli,
    describe: fields.describe ?? extractLeadingComment(source),
    exports: [...names].toSorted(),
    ...(fields.help ? { help: fields.help } : {}),
    ...(fields.heavyJob ? { heavyJob: fields.heavyJob } : {}),
    ...(fields.json !== undefined ? { json: fields.json } : {}),
    ...(fields.intents !== undefined ? { intents: fields.intents } : {}),
    ...(fields.replaces !== undefined ? { replaces: fields.replaces } : {}),
  }
  return entry
}
