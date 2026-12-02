import { isDeepStrictEqual } from 'node:util'

export interface JsonFormatting {
  indent: string | number
  newline: string
}

export const INDENT_SYMBOL = Symbol.for('indent')
export const NEWLINE_SYMBOL = Symbol.for('newline')

export function detectIndent(json: string): string | number {
  const match = json.match(/^[{[][\r\n]+(\s+)/m)
  if (!match) {
    return 2
  }
  return /^ +$/.test(match[1]!) ? match[1]!.length : match[1]!
}

export function detectNewline(json: string): string {
  return json.match(/\r?\n/)?.[0] ?? '\n'
}

export function extractFormatting(json: string): JsonFormatting {
  return { indent: detectIndent(json), newline: detectNewline(json) }
}

export function getDefaultFormatting(): JsonFormatting {
  return { indent: 2, newline: '\n' }
}

export function getFormattingFromContent(
  content: Record<string | symbol, unknown>,
): JsonFormatting {
  const indent = content[INDENT_SYMBOL]
  const newline = content[NEWLINE_SYMBOL]
  return {
    indent: indent == null ? 2 : (indent as string | number),
    newline: newline == null ? '\n' : (newline as string),
  }
}

export function stripFormattingSymbols(
  content: Record<string | symbol, unknown>,
): Record<string, unknown> {
  const rest = { ...content }
  delete rest[INDENT_SYMBOL]
  delete rest[NEWLINE_SYMBOL]
  return rest
}

export function sortKeys(
  content: Record<string, unknown>,
): Record<string, unknown> {
  const sorted: Record<string, unknown> = { __proto__: null }
  for (const key of Object.keys(content).toSorted()) {
    sorted[key] = content[key]
  }
  return sorted
}

export function stringifyWithFormatting(
  content: Record<string | symbol, unknown>,
  formatting: JsonFormatting,
): string {
  const indent = formatting.indent == null ? '  ' : formatting.indent
  const newline = formatting.newline == null ? '\n' : formatting.newline
  return `${JSON.stringify(content, undefined, indent)}\n`.replace(
    /\n/g,
    () => newline,
  )
}

export interface ShouldSaveOptions {
  ignoreWhitespace?: boolean
  sort?: boolean
  sortFn?: (content: Record<string, unknown>) => Record<string, unknown>
}

export function shouldSave(
  current: Record<string | symbol, unknown>,
  original: Record<string | symbol, unknown> | undefined,
  originalFileContent: string,
  options?: ShouldSaveOptions,
): boolean {
  const content = stripFormattingSymbols(current)
  const sorted = options?.sortFn
    ? options.sortFn(content)
    : options?.sort
      ? sortKeys(content)
      : content
  const originalContent = original ? stripFormattingSymbols(original) : {}
  if (options?.ignoreWhitespace) {
    return !isDeepStrictEqual(sorted, originalContent)
  }
  return (
    stringifyWithFormatting(
      sorted,
      getFormattingFromContent(current),
    ).trim() !== originalFileContent.trim()
  )
}
