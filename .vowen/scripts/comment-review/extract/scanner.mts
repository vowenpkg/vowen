import crypto from 'node:crypto'

import type { CommentUnit } from '../types.mts'

// Match required metadata and tool directives that semantic review must preserve.
const PROTECTED =
  /(?:@license|SPDX-|c8 ignore|coverage:|eslint-|generated|go:build|go:generate|istanbul ignore|nolint|oxlint-|sourceMappingURL)/iu

interface Position {
  column: number
  line: number
}

interface BlockCommentEnd {
  readonly bodyEnd: number
  readonly end: number
}

export function scanComments(
  path: string,
  language: string,
  source: string,
): CommentUnit[] {
  const units: CommentUnit[] = []
  const snapshotHash = crypto.createHash('sha256').update(source).digest('hex')
  const templateStack: number[] = []
  let index = 0
  let position: Position = { column: 1, line: 1 }
  while (index < source.length) {
    const templateEnd = typeScriptTemplateTransition(
      source,
      index,
      language,
      templateStack,
    )
    if (templateEnd !== undefined) {
      position = advanceText(source, index, templateEnd, position)
      index = templateEnd
      continue
    }
    const syntaxEnd = nonCommentSyntaxEnd(source, index, language)
    if (syntaxEnd !== undefined) {
      position = advanceText(source, index, syntaxEnd, position)
      index = syntaxEnd
      continue
    }
    const character = source.charCodeAt(index)
    const next = source.charCodeAt(index + 1)
    if (character === 47 /* / */ && next === 47 /* / */) {
      const end = lineCommentEnd(source, index, language)
      const endPosition = advanceText(source, index, end, position)
      pushUnit({
        end,
        endPosition,
        kind: 'line',
        language,
        offset: index,
        path,
        raw: source.slice(index + 2, end),
        snapshotHash,
        startPosition: position,
        units,
      })
      index = end
      position = endPosition
      continue
    }
    if (character === 47 /* / */ && next === 42 /* * */) {
      const found = blockCommentEnd(source, index, language)
      const endPosition = advanceText(source, index, found.end, position)
      const marker = source.charCodeAt(index + 2)
      pushUnit({
        end: found.end,
        endPosition,
        kind: marker === 33 /* ! */ || marker === 42 /* * */ ? 'doc' : 'block',
        language,
        offset: index,
        path,
        raw: source.slice(index + 2, found.bodyEnd),
        snapshotHash,
        startPosition: position,
        units,
      })
      index = found.end
      position = endPosition
      continue
    }
    position = advanceText(source, index, index + 1, position)
    index += 1
  }
  return mergeAdjacentLineComments(units)
}

function advanceText(
  source: string,
  start: number,
  end: number,
  initial: Position,
): Position {
  let { column, line } = initial
  for (let index = start; index < end; index += 1) {
    if (source.charCodeAt(index) === 10 /* \n */) {
      column = 1
      line += 1
    } else {
      column += 1
    }
  }
  return { column, line }
}

function blockCommentEnd(
  source: string,
  start: number,
  language: string,
): BlockCommentEnd {
  let depth = 1
  let index = start + 2
  while (index < source.length && depth > 0) {
    const character = source.charCodeAt(index)
    const next = source.charCodeAt(index + 1)
    if (
      language === 'rust' &&
      character === 47 /* / */ &&
      next === 42 /* * */
    ) {
      depth += 1
      index += 2
      continue
    }
    if (character === 42 /* * */ && next === 47 /* / */) {
      depth -= 1
      index += 2
      continue
    }
    index += 1
  }
  return {
    bodyEnd: depth === 0 ? index - 2 : source.length,
    end: index,
  }
}

function lineCommentEnd(
  source: string,
  start: number,
  language: string,
): number {
  let end = source.indexOf('\n', start + 2)
  end = end === -1 ? source.length : end
  if (language !== 'cpp') {
    return end
  }
  while (end < source.length && lineIsSpliced(source, start, end)) {
    const next = source.indexOf('\n', end + 1)
    end = next === -1 ? source.length : next
  }
  return end
}

function lineIsSpliced(source: string, start: number, end: number): boolean {
  let index = end - 1
  if (source.charCodeAt(index) === 13 /* \r */) {
    index -= 1
  }
  return index >= start && source.charCodeAt(index) === 92 /* \\ */
}

function mergeAdjacentLineComments(units: CommentUnit[]): CommentUnit[] {
  const merged: CommentUnit[] = []
  for (let index = 0, { length } = units; index < length; index += 1) {
    const unit = units[index]!
    const previous = merged.at(-1)
    if (adjacentLineComments(previous, unit)) {
      merged[merged.length - 1] = {
        ...previous,
        endColumn: unit.endColumn,
        endLine: unit.endLine,
        endOffset: unit.endOffset,
        text: `${previous.text}\n${unit.text}`,
      }
    } else {
      merged.push(unit)
    }
  }
  return merged
}

function adjacentLineComments(
  previous: CommentUnit | undefined,
  current: CommentUnit,
): previous is CommentUnit {
  return (
    previous?.kind === 'line' &&
    current.kind === 'line' &&
    previous.column === current.column &&
    previous.endLine + 1 === current.line &&
    previous.protected === current.protected
  )
}

function nonCommentSyntaxEnd(
  source: string,
  start: number,
  language: string,
): number | undefined {
  const rawEnd = rawStringEnd(source, start, language)
  if (rawEnd !== undefined) {
    return rawEnd
  }
  const character = source.charCodeAt(start)
  if (
    language === 'rust' &&
    character === 39 /* ' */ &&
    rustLifetimeStarts(source, start)
  ) {
    return undefined
  }
  if (
    character === 39 /* ' */ ||
    character === 34 /* " */ ||
    character === 96 /* ` */
  ) {
    return quotedEnd(source, start, character, language)
  }
  if (
    language === 'typescript' &&
    character === 47 /* / */ &&
    source.charCodeAt(start + 1) !== 42 /* * */ &&
    source.charCodeAt(start + 1) !== 47 /* / */ &&
    regularExpressionStarts(source, start)
  ) {
    return regularExpressionEnd(source, start)
  }
  return undefined
}

function pushUnit(input: {
  readonly end: number
  readonly endPosition: Position
  readonly kind: CommentUnit['kind']
  readonly language: string
  readonly offset: number
  readonly path: string
  readonly raw: string
  readonly snapshotHash: string
  readonly startPosition: Position
  readonly units: CommentUnit[]
}): void {
  const text = input.raw.trim()
  if (text.length === 0) {
    return
  }
  input.units.push({
    attachment: 'uncertain',
    column: input.startPosition.column,
    endColumn: input.endPosition.column,
    endLine: input.endPosition.line,
    endOffset: input.end,
    extraction: 'fallback',
    kind: input.kind,
    language: input.language,
    line: input.startPosition.line,
    offset: input.offset,
    path: input.path,
    protected: PROTECTED.test(text),
    snapshotHash: input.snapshotHash,
    text,
  })
}

function quotedEnd(
  source: string,
  start: number,
  quote: number,
  language: string,
): number {
  let index = start + 1
  while (index < source.length) {
    const character = source.charCodeAt(index)
    if (character === 92 /* \\ */ && !(language === 'go' && quote === 96)) {
      index += 2
    } else if (character === quote) {
      return index + 1
    } else {
      index += 1
    }
  }
  return source.length
}

function rustLifetimeStarts(source: string, start: number): boolean {
  const next = source.charCodeAt(start + 1)
  const afterNext = source.charCodeAt(start + 2)
  return (
    (isAsciiLetter(next) || next === 95) /* _ */ && afterNext !== 39 /* ' */
  )
}

function typeScriptTemplateTransition(
  source: string,
  index: number,
  language: string,
  stack: number[],
): number | undefined {
  if (language !== 'typescript') {
    return undefined
  }
  const character = source.charCodeAt(index)
  const depth = stack.at(-1)
  if (depth === undefined) {
    if (character === 96 /* ` */) {
      stack.push(-1)
      return index + 1
    }
    return undefined
  }
  if (depth === -1) {
    return templateTextTransition(source, index, stack)
  }
  if (character === 96 /* ` */) {
    stack.push(-1)
    return index + 1
  }
  if (character === 123 /* { */) {
    stack[stack.length - 1] = depth + 1
    return index + 1
  }
  if (character !== 125 /* } */) {
    return undefined
  }
  stack[stack.length - 1] = depth - 1
  return index + 1
}

function templateTextTransition(
  source: string,
  index: number,
  stack: number[],
): number {
  let end = index
  while (end < source.length) {
    const character = source.charCodeAt(end)
    if (character === 92 /* \\ */) {
      end += 2
      continue
    }
    if (character === 96 /* ` */) {
      stack.pop()
      return end + 1
    }
    if (
      character === 36 /* $ */ &&
      source.charCodeAt(end + 1) === 123 /* { */
    ) {
      stack[stack.length - 1] = 0
      return end + 2
    }
    end += 1
  }
  stack.pop()
  return end
}

function rawStringEnd(
  source: string,
  start: number,
  language: string,
): number | undefined {
  if (language === 'rust' && source.charCodeAt(start) === 114 /* r */) {
    // Match a Rust raw-string opening with up to 32 hash delimiters.
    const match = /^r(#{0,32})"/u.exec(source.slice(start))
    if (match) {
      const marker = `"${match[1]!}`
      const end = source.indexOf(marker, start + match[0].length)
      return end === -1 ? source.length : end + marker.length
    }
  }
  if (language === 'cpp' && source.startsWith('R"', start)) {
    const open = source.indexOf('(', start + 2)
    if (open !== -1 && open - start <= 18) {
      const marker = `)${source.slice(start + 2, open)}"`
      const end = source.indexOf(marker, open + 1)
      return end === -1 ? source.length : end + marker.length
    }
  }
  return undefined
}

function regularExpressionStarts(source: string, start: number): boolean {
  const previous = source.slice(0, start).trimEnd().at(-1)
  // Match tokens after which a JavaScript regular-expression literal may start.
  return previous === undefined || /[!%&(*+,:;=?[{|}~-]/u.test(previous)
}

function regularExpressionEnd(source: string, start: number): number {
  let characterClass = false
  let index = start + 1
  while (index < source.length) {
    const character = source.charCodeAt(index)
    if (character === 92 /* \\ */) {
      index += 2
      continue
    }
    if (character === 91 /* [ */) {
      characterClass = true
      index += 1
      continue
    }
    if (character === 93 /* ] */) {
      characterClass = false
      index += 1
      continue
    }
    if (character === 47 /* / */ && !characterClass) {
      index += 1
      while (isAsciiLetter(source.charCodeAt(index))) {
        index += 1
      }
      return index
    }
    index += 1
  }
  return source.length
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}
