export const PROSE_PARSER_VERSION = '1.0.0'

export type ProtectedProseSpanKind =
  | 'code-fence'
  | 'identifier'
  | 'inline-code'
  | 'quotation'
  | 'url'

export interface ProseByteRange {
  readonly endByte: number
  readonly startByte: number
}

export interface ProtectedProseSpan extends ProseByteRange {
  readonly kind: ProtectedProseSpanKind
  readonly text: string
}

export type ProseParserStatus = 'not-checked' | 'pass'

export type UnsupportedProseSyntaxCode =
  | 'html-or-mdx'
  | 'indented-code'
  | 'unclosed-inline-code'

export interface UnsupportedProseSyntax extends ProseByteRange {
  readonly code: UnsupportedProseSyntaxCode
  readonly detail: string
}

export interface ParsedProseDocument {
  readonly byteLength: number
  readonly lineEndings: 'crlf' | 'lf' | 'mixed' | 'none'
  readonly parserVersion: typeof PROSE_PARSER_VERSION
  readonly spans: readonly ProtectedProseSpan[]
  readonly status: ProseParserStatus
  readonly unsupportedSyntax: readonly UnsupportedProseSyntax[]
}

interface CharacterRange {
  readonly end: number
  readonly start: number
}

interface SpanCandidate extends CharacterRange {
  readonly kind: ProtectedProseSpanKind
}

// Match HTTP(S) and mailto schemes, then stop before markup or whitespace.
const BARE_URL_RE = /\b(?:https?:\/\/|mailto:)[^\s<>"'`]+/giu
const IDENTIFIER_RE =
  /(?<![\p{L}\p{N}_])(?:@[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?\/[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?|--[a-z][a-z0-9-]*|v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?|[0-9a-f]{7,64}|[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z_$][\w$]*)+|[A-Za-z_$][\w$]*\(\)|[a-z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?![\p{L}\p{N}_])/gu
// Detect comments, tags other than supported autolinks, and MDX expressions.
const HTML_OR_MDX_RE =
  /<!--[\s\S]*?-->|<(?!https?:\/\/|mailto:)\/?[A-Za-z][^\r\n>]*>|^\s*\{[^\r\n]+\}\s*$/gimu
// Four spaces or one tab starts an unsupported indented code block.
const INDENTED_CODE_RE = /^(?: {4}|\t)\S.*$/gmu
const CLOSE_PARENTHESIS_CODE = 41

export function parseProseDocument(source: string): ParsedProseDocument {
  const byteOffsets = buildByteOffsets(source)
  const fenceSpans = findCodeFences(source)
  const candidates: SpanCandidate[] = [...fenceSpans]
  const unsupported: UnsupportedProseSyntax[] = []

  findInlineCode(source, fenceSpans, candidates, unsupported, byteOffsets)
  findRegexSpans(source, fenceSpans, BARE_URL_RE, 'url', candidates, trimUrl)
  findRegexSpans(source, fenceSpans, IDENTIFIER_RE, 'identifier', candidates)
  findQuotations(source, fenceSpans, candidates)
  findUnsupportedSyntax(source, fenceSpans, unsupported, byteOffsets)

  const spans = candidates
    .map(candidate => spanFromCandidate(source, candidate, byteOffsets))
    .toSorted(compareProtectedSpans)
  const sortedUnsupported = unsupported.toSorted(
    (left, right) => left.startByte - right.startByte,
  )

  return Object.freeze({
    byteLength: byteOffsets[source.length]!,
    lineEndings: classifyLineEndings(source),
    parserVersion: PROSE_PARSER_VERSION,
    spans: Object.freeze(spans),
    status: sortedUnsupported.length === 0 ? 'pass' : 'not-checked',
    unsupportedSyntax: Object.freeze(sortedUnsupported),
  })
}

function buildByteOffsets(source: string): Uint32Array {
  const offsets = new Uint32Array(source.length + 1)
  let byteOffset = 0
  let characterOffset = 0
  while (characterOffset < source.length) {
    offsets[characterOffset] = byteOffset
    const codePoint = source.codePointAt(characterOffset)!
    const width = codePoint > 0xff_ff ? 2 : 1
    if (width === 2) {
      offsets[characterOffset + 1] = byteOffset
    }
    byteOffset += Buffer.byteLength(String.fromCodePoint(codePoint))
    characterOffset += width
  }
  offsets[source.length] = byteOffset
  return offsets
}

function classifyLineEndings(text: string): ParsedProseDocument['lineEndings'] {
  const hasCrlf = text.includes('\r\n')
  const hasLf = /(?<!\r)\n/u.test(text)
  if (hasCrlf && hasLf) {
    return 'mixed'
  }
  if (hasCrlf) {
    return 'crlf'
  }
  if (hasLf) {
    return 'lf'
  }
  return 'none'
}

function findCodeFences(source: string): SpanCandidate[] {
  const spans: SpanCandidate[] = []
  const lineRe = /.*(?:\r\n|\n|$)/gu
  let open:
    | { readonly character: '`' | '~'; readonly length: number; start: number }
    | undefined
  for (const match of source.matchAll(lineRe)) {
    if (!match[0]) {
      continue
    }
    const line = match[0]
    // Permit at most three leading spaces, then capture the fence marker run.
    const marker = /^ {0,3}(?<marker>`{3,}|~{3,})/u.exec(line)?.groups?.[
      'marker'
    ]
    if (!open && marker) {
      open = {
        character: marker[0] as '`' | '~',
        length: marker.length,
        start: match.index,
      }
      continue
    }
    if (
      open &&
      marker?.[0] === open.character &&
      marker.length >= open.length &&
      // A closing fence contains only an adequate marker run and whitespace.
      /^ {0,3}(?:`{3,}|~{3,})\s*(?:\r?\n)?$/u.test(line)
    ) {
      spans.push({
        end: match.index + line.length,
        kind: 'code-fence',
        start: open.start,
      })
      open = undefined
    }
  }
  if (open) {
    spans.push({ end: source.length, kind: 'code-fence', start: open.start })
  }
  return spans
}

function findInlineCode(
  source: string,
  excluded: readonly CharacterRange[],
  candidates: SpanCandidate[],
  unsupported: UnsupportedProseSyntax[],
  byteOffsets: Uint32Array,
): void {
  const runRe = /`+/gu
  let open: { readonly length: number; readonly start: number } | undefined
  for (const match of source.matchAll(runRe)) {
    const range = { end: match.index + match[0].length, start: match.index }
    if (overlapsAny(range, excluded)) {
      continue
    }
    if (!open) {
      open = { length: match[0].length, start: match.index }
      continue
    }
    if (match[0].length === open.length) {
      candidates.push({
        end: match.index + match[0].length,
        kind: 'inline-code',
        start: open.start,
      })
      open = undefined
    }
  }
  if (open) {
    unsupported.push({
      code: 'unclosed-inline-code',
      detail: 'An inline-code delimiter has no matching closing delimiter.',
      endByte: byteOffsets[open.start + open.length]!,
      startByte: byteOffsets[open.start]!,
    })
  }
}

function findRegexSpans(
  source: string,
  excluded: readonly CharacterRange[],
  pattern: RegExp,
  kind: ProtectedProseSpanKind,
  candidates: SpanCandidate[],
  normalize:
    | ((source: string, range: CharacterRange) => CharacterRange)
    | undefined = undefined,
): void {
  pattern.lastIndex = 0
  for (const match of source.matchAll(pattern)) {
    let range = { end: match.index + match[0].length, start: match.index }
    if (normalize) {
      range = normalize(source, range)
    }
    if (range.end > range.start && !overlapsAny(range, excluded)) {
      candidates.push({ ...range, kind })
    }
  }
}

function findQuotations(
  source: string,
  excluded: readonly CharacterRange[],
  candidates: SpanCandidate[],
): void {
  const patterns = [
    /“[^”\r\n]+”/gu,
    /‘[^’\r\n]+’/gu,
    // Keep escaped characters inside a straight double-quoted span.
    /"(?:\\.|[^"\\\r\n])+"/gu,
    // Protect the complete Markdown block-quotation line and its line ending.
    /^\s{0,3}>[^\r\n]*(?:\r?\n|$)/gmu,
  ]
  for (let i = 0, { length } = patterns; i < length; i += 1) {
    const pattern = patterns[i]!
    findRegexSpans(source, excluded, pattern, 'quotation', candidates)
  }
}

function findUnsupportedSyntax(
  source: string,
  excluded: readonly CharacterRange[],
  unsupported: UnsupportedProseSyntax[],
  byteOffsets: Uint32Array,
): void {
  const patterns = [
    {
      code: 'html-or-mdx' as const,
      detail: 'HTML and MDX require a parser adapter before prose is checked.',
      pattern: HTML_OR_MDX_RE,
    },
    {
      code: 'indented-code' as const,
      detail: 'Indented code blocks require a Markdown parser adapter.',
      pattern: INDENTED_CODE_RE,
    },
  ]
  for (
    let patternIndex = 0;
    patternIndex < patterns.length;
    patternIndex += 1
  ) {
    const entry = patterns[patternIndex]!
    entry.pattern.lastIndex = 0
    for (const match of source.matchAll(entry.pattern)) {
      const range = { end: match.index + match[0].length, start: match.index }
      if (overlapsAny(range, excluded)) {
        continue
      }
      unsupported.push({
        code: entry.code,
        detail: entry.detail,
        endByte: byteOffsets[range.end]!,
        startByte: byteOffsets[range.start]!,
      })
    }
  }
}

function trimUrl(source: string, range: CharacterRange): CharacterRange {
  let end = range.end
  while (end > range.start && /[.,;:!?]/u.test(source[end - 1]!)) {
    end -= 1
  }
  while (
    end > range.start &&
    source.charCodeAt(end - 1) === CLOSE_PARENTHESIS_CODE &&
    countCharacter(source.slice(range.start, end), ')') >
      countCharacter(source.slice(range.start, end), '(')
  ) {
    end -= 1
  }
  return { end, start: range.start }
}

function countCharacter(value: string, character: string): number {
  let count = 0
  for (const candidate of value) {
    if (candidate === character) {
      count += 1
    }
  }
  return count
}

function overlapsAny(
  range: CharacterRange,
  excluded: readonly CharacterRange[],
): boolean {
  return excluded.some(
    candidate => range.start < candidate.end && range.end > candidate.start,
  )
}

function spanFromCandidate(
  source: string,
  candidate: SpanCandidate,
  byteOffsets: Uint32Array,
): ProtectedProseSpan {
  return Object.freeze({
    endByte: byteOffsets[candidate.end]!,
    kind: candidate.kind,
    startByte: byteOffsets[candidate.start]!,
    text: source.slice(candidate.start, candidate.end),
  })
}

function compareProtectedSpans(
  left: ProtectedProseSpan,
  right: ProtectedProseSpan,
): number {
  return (
    left.startByte - right.startByte ||
    left.endByte - right.endByte ||
    left.kind.localeCompare(right.kind)
  )
}
