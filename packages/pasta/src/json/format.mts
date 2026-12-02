// MIT licensed. See LICENSE in the generated library.
import __vowenBuiltin0 from 'node:util'
/**
 * @file Shared utilities for JSON formatting preservation and manipulation.
 *   Provides functions for detecting and preserving indentation, line endings,
 *   and determining when JSON files should be saved based on content changes.
 */

import { arrayToSorted } from '../polyfills/array.mts'
import { JSONStringify } from '../primordials/json.mts'

import { ObjectKeys } from '../primordials/object.mts'
/**
 * Symbols used to store formatting metadata in JSON objects.
 */
export const INDENT_SYMBOL = Symbol.for('indent')
export const NEWLINE_SYMBOL = Symbol.for('newline')

/**
 * Formatting metadata for JSON files.
 */

/**
 * Options for determining if a save should occur.
 */

/**
 * Detect indentation from a JSON string. Space-based indentation returns a
 * count; mixed indentation returns the string.
 *
 * @example
 *   ;```ts
 *   detectIndent('{\n  "key": "value"\n}') // => 2
 *   detectIndent('{\n    "key": "value"\n}') // => 4
 *   detectIndent('{\n\t"key": "value"\n}') // => '\t'
 *   ```
 *
 * @param json - JSON string to analyze.
 *
 * @returns Number of spaces or indentation string, defaults to 2 if not
 *   detected.
 */
export function detectIndent(json) {
  const match = json.match(/^[{[][\r\n]+(\s+)/m)
  if (!match) {
    // Default to 2 spaces
    return 2
  }
  const indent = match[1]
  // All-spaces indentation returns a count; mixed returns the string.
  if (/^ +$/.test(indent)) {
    return indent.length
  }
  return indent
}

/**
 * Detect newline character(s) from a JSON string. Supports LF (\n) and CRLF
 * (\r\n) line endings.
 *
 * @example
 *   ;```ts
 *   detectNewline('{\n  "key": "value"\n}') // => '\n'
 *   detectNewline('{\r\n  "key": "value"\r\n}') // => '\r\n'
 *   ```
 *
 * @param json - JSON string to analyze.
 *
 * @returns Line ending string ('\n' or '\r\n'), defaults to '\n' if not
 *   detected.
 */
export function detectNewline(json) {
  const match = json.match(/\r?\n/)
  return match ? match[0] : '\n'
}

/**
 * Extract formatting metadata from a JSON string.
 *
 * @example
 *   ;```ts
 *   const formatting = extractFormatting('{\n  "key": "value"\n}')
 *   // => { indent: 2, newline: '\n' }
 *   ```
 *
 * @param json - JSON string to analyze.
 *
 * @returns Object containing indent and newline formatting
 */
export function extractFormatting(json) {
  return {
    indent: detectIndent(json),
    newline: detectNewline(json),
  }
}

/**
 * Get default formatting for JSON files.
 *
 * @example
 *   ;```typescript
 *   const fmt = getDefaultFormatting()
 *   // { indent: 2, newline: '\n' }
 *   ```
 *
 * @returns Default formatting (2 spaces, LF line endings)
 */
export function getDefaultFormatting() {
  return {
    indent: 2,
    newline: '\n',
  }
}

/**
 * Extract formatting from content object that has symbol-based metadata.
 *
 * @example
 *   ;```typescript
 *   const content = {
 *     [Symbol.for('indent')]: 4,
 *     [Symbol.for('newline')]: '\r\n',
 *   }
 *   getFormattingFromContent(content) // { indent: 4, newline: "\r\n" }
 *   ```
 *
 * @param content - Content object with Symbol.for('indent') and
 *   Symbol.for('newline')
 *
 * @returns Formatting metadata, or defaults if symbols not present
 */
export function getFormattingFromContent(content) {
  const indent = content[INDENT_SYMBOL]
  const newline = content[NEWLINE_SYMBOL]

  return {
    indent: indent === undefined || indent === null ? 2 : indent,
    newline: newline === undefined || newline === null ? '\n' : newline,
  }
}

/**
 * Determine if content should be saved based on changes and options. Compares
 * current content with original content and respects options like
 * ignoreWhitespace and sort.
 *
 * @example
 *   ;```ts
 *   const current = { key: 'new-value', [Symbol.for('indent')]: 2 }
 *   const original = { key: 'old-value', [Symbol.for('indent')]: 2 }
 *   shouldSave(current, original, '{\n  "key": "old-value"\n}\n')
 *   // => true
 *   ```
 *
 * @param currentContent - Current content object (may include formatting
 *   symbols)
 * @param originalContent - Original content for comparison (may include
 *   formatting symbols)
 * @param originalFileContent - Original file content as string (for whitespace
 *   comparison)
 * @param options - Options controlling save behavior.
 *
 * @returns True if content should be saved, false otherwise
 */
export function shouldSave(
  currentContent,
  originalContent,
  originalFileContent,
  options,
) {
  const {
    ignoreWhitespace = false,
    sort = false,
    sortFn,
  } = {
    __proto__: null,
    ...options,
  }

  // Extract content without formatting symbols
  const content = stripFormattingSymbols(currentContent)
  // Use custom sort function if provided, otherwise use default sort or no sort
  const sortedContent = sortFn
    ? sortFn(content)
    : sort
      ? sortKeys(content)
      : content

  // Extract original content without symbols
  const origContent = originalContent
    ? stripFormattingSymbols(originalContent)
    : {}

  // If ignoring whitespace, only compare content
  if (ignoreWhitespace) {
    // Use util.isDeepStrictEqual for comparison
    const util = __vowenBuiltin0
    return !util.isDeepStrictEqual(sortedContent, origContent)
  }

  // Get formatting from current content
  const formatting = getFormattingFromContent(currentContent)

  // Generate what the file content would be
  const newFileContent = stringifyWithFormatting(sortedContent, formatting)

  // Compare trimmed content to detect actual changes
  return newFileContent.trim() !== originalFileContent.trim()
}

/**
 * Sort object keys alphabetically. Creates a new object with sorted keys (does
 * not mutate input).
 *
 * @example
 *   ;```ts
 *   sortKeys({ z: 3, a: 1, m: 2 })
 *   // => { a: 1, m: 2, z: 3 }
 *   ```
 *
 * @param obj - Object to sort.
 *
 * @returns New object with alphabetically sorted keys
 */
export function sortKeys(obj) {
  const sorted = { __proto__: null }
  const keys = arrayToSorted(ObjectKeys(obj))
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]
    sorted[key] = obj[key]
  }
  return sorted
}

/**
 * Stringify JSON with specific formatting. Applies indentation and line ending
 * preferences.
 *
 * @example
 *   ;```ts
 *   stringifyWithFormatting({ key: 'value' }, { indent: 4, newline: '\r\n' })
 *   // => '{\r\n    "key": "value"\r\n}\r\n'
 *   ```
 *
 * @param content - Object to stringify.
 * @param formatting - Formatting preferences: indent and newline.
 *
 * @returns Formatted JSON string with trailing newline
 */
export function stringifyWithFormatting(content, formatting) {
  const { indent, newline } = formatting
  const format = indent === undefined || indent === null ? '  ' : indent
  const eol = newline === undefined || newline === null ? '\n' : newline

  return `${JSONStringify(content, undefined, format)}\n`.replace(
    /\n/g,
    () => eol,
  )
}

/**
 * Strip formatting symbols from content object. Removes Symbol.for('indent')
 * and Symbol.for('newline') from the object.
 *
 * @example
 *   ;```typescript
 *   const obj = { key: 'value', [Symbol.for('indent')]: 2 }
 *   stripFormattingSymbols(obj) // { key: "value" }
 *   ```
 *
 * @param content - Content object with potential symbol properties.
 *
 * @returns Object with symbols removed
 */
export function stripFormattingSymbols(content) {
  const rest = { ...content }
  delete rest[INDENT_SYMBOL]
  delete rest[NEWLINE_SYMBOL]
  return rest
}
