import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  INDENT_SYMBOL,
  NEWLINE_SYMBOL,
  detectIndent,
  detectNewline,
  extractFormatting,
  getDefaultFormatting,
  getFormattingFromContent,
  shouldSave,
  sortKeys,
  stringifyWithFormatting,
  stripFormattingSymbols,
  type JsonFormatting,
} from '../../../../.vowen/scripts/json/format.mts'

describe('json/format', () => {
  describe('detectIndent', () => {
    it('detects space indentation in objects and arrays', () => {
      assert.equal(detectIndent('{\n  "a": 1\n}'), 2)
      assert.equal(detectIndent('{\r\n    "a": 1\r\n}'), 4)
      assert.equal(detectIndent('[\n   1,\n   2\n]'), 3)
    })

    it('detects tab and mixed whitespace indentation as string', () => {
      assert.equal(detectIndent('{\n\t"a": 1\n}'), '\t')
      assert.equal(detectIndent('[\r\n\t "a"\r\n]'), '\t ')
    })

    it('falls back to 2 spaces when no indentation is found', () => {
      assert.equal(detectIndent('{}'), 2)
      assert.equal(detectIndent('{"a":1}'), 2)
      assert.equal(detectIndent('[\n"a"\n]'), 2)
    })
  })

  describe('detectNewline', () => {
    it('detects CRLF and LF newlines and defaults to LF', () => {
      assert.equal(detectNewline('{\r\n  "a": 1\r\n}'), '\r\n')
      assert.equal(detectNewline('{\n  "a": 1\n}'), '\n')
      assert.equal(detectNewline('{"a":1}'), '\n')
    })
  })

  describe('extractFormatting & getDefaultFormatting', () => {
    it('extracts both indent and newline from JSON text', () => {
      assert.deepEqual(extractFormatting('{\r\n    "a": 1\r\n}'), {
        indent: 4,
        newline: '\r\n',
      })
      assert.deepEqual(extractFormatting('{\n\t"a": 1\n}'), {
        indent: '\t',
        newline: '\n',
      })
    })

    it('returns default formatting', () => {
      assert.deepEqual(getDefaultFormatting(), {
        indent: 2,
        newline: '\n',
      })
    })
  })

  describe('getFormattingFromContent & stripFormattingSymbols', () => {
    it('reads formatting symbols and defaults missing or nullish values', () => {
      assert.deepEqual(getFormattingFromContent({ a: 1 }), {
        indent: 2,
        newline: '\n',
      })
      assert.deepEqual(
        getFormattingFromContent({
          [INDENT_SYMBOL]: null,
          [NEWLINE_SYMBOL]: undefined,
          a: 1,
        }),
        {
          indent: 2,
          newline: '\n',
        },
      )
      assert.deepEqual(
        getFormattingFromContent({
          [INDENT_SYMBOL]: '\t',
          [NEWLINE_SYMBOL]: '\r\n',
          a: 1,
        }),
        {
          indent: '\t',
          newline: '\r\n',
        },
      )
    })

    it('strips formatting symbols without mutating input', () => {
      const input: Record<string | symbol, unknown> = {
        [INDENT_SYMBOL]: 4,
        [NEWLINE_SYMBOL]: '\r\n',
        a: 1,
        b: 'two',
      }
      const stripped = stripFormattingSymbols(input)
      assert.deepEqual(stripped, { a: 1, b: 'two' })
      assert.equal(INDENT_SYMBOL in stripped, false)
      assert.equal(NEWLINE_SYMBOL in stripped, false)
      assert.equal(input[INDENT_SYMBOL], 4)
      assert.equal(input[NEWLINE_SYMBOL], '\r\n')
    })
  })

  describe('sortKeys', () => {
    it('returns a null-prototype object with sorted top-level keys', () => {
      const sorted = sortKeys({ c: 3, a: 1, b: 2 })
      assert.equal(Object.getPrototypeOf(sorted), null)
      assert.deepEqual(Object.keys(sorted), ['a', 'b', 'c'])
      assert.equal(sorted.a, 1)
      assert.equal(sorted.b, 2)
      assert.equal(sorted.c, 3)
    })
  })

  describe('stringifyWithFormatting', () => {
    it('stringifies with configured indent and newline', () => {
      assert.equal(
        stringifyWithFormatting(
          { a: 1, b: [2] },
          { indent: 4, newline: '\r\n' },
        ),
        '{\r\n    "a": 1,\r\n    "b": [\r\n        2\r\n    ]\r\n}\r\n',
      )
      assert.equal(
        stringifyWithFormatting({ a: '$&' }, { indent: '\t', newline: '\n' }),
        '{\n\t"a": "$&"\n}\n',
      )
    })

    it('falls back when formatting fields are nullish', () => {
      const nullishFormatting = {
        indent: null,
        newline: undefined,
      } as unknown as JsonFormatting
      assert.equal(
        stringifyWithFormatting({ a: 1 }, nullishFormatting),
        '{\n  "a": 1\n}\n',
      )
    })
  })

  describe('shouldSave', () => {
    it('compares serialized output against original file content by default', () => {
      const originalFileContent = '{\n  "a": 1,\n  "b": 2\n}\n'
      const current = {
        [INDENT_SYMBOL]: 2,
        [NEWLINE_SYMBOL]: '\n',
        a: 1,
        b: 2,
      }
      assert.equal(
        shouldSave(current, { a: 1, b: 2 }, originalFileContent),
        false,
      )
      assert.equal(
        shouldSave({ ...current, b: 3 }, { a: 1, b: 2 }, originalFileContent),
        true,
      )
      assert.equal(
        shouldSave(
          { ...current, [INDENT_SYMBOL]: 4 },
          { a: 1, b: 2 },
          originalFileContent,
        ),
        true,
      )
    })

    it('supports sort and custom sortFn options', () => {
      const originalFileContent = '{\n  "a": 1,\n  "b": 2\n}\n'
      const unsorted = {
        [INDENT_SYMBOL]: 2,
        [NEWLINE_SYMBOL]: '\n',
        b: 2,
        a: 1,
      }
      assert.equal(
        shouldSave(unsorted, { a: 1, b: 2 }, originalFileContent, {
          sort: true,
        }),
        false,
      )
      assert.equal(
        shouldSave(unsorted, { a: 1, b: 2 }, originalFileContent, {
          sort: false,
        }),
        true,
      )
      assert.equal(
        shouldSave(unsorted, { a: 1, b: 2 }, originalFileContent, {
          sortFn: content => ({ a: content.a, b: content.b }),
        }),
        false,
      )
    })

    it('supports ignoreWhitespace and undefined original', () => {
      const current = {
        [INDENT_SYMBOL]: 4,
        [NEWLINE_SYMBOL]: '\r\n',
        b: 2,
        a: 1,
      }
      const original = {
        [INDENT_SYMBOL]: 2,
        [NEWLINE_SYMBOL]: '\n',
        a: 1,
        b: 2,
      }
      assert.equal(
        shouldSave(current, original, '{\n  "a": 1,\n  "b": 2\n}', {
          ignoreWhitespace: true,
        }),
        false,
      )
      assert.equal(
        shouldSave({ ...current, b: 3 }, original, '', {
          ignoreWhitespace: true,
        }),
        true,
      )
      assert.equal(
        shouldSave(current, undefined, '', {
          ignoreWhitespace: true,
        }),
        true,
      )
      assert.equal(
        shouldSave({}, undefined, '', {
          ignoreWhitespace: true,
        }),
        false,
      )
    })
  })
})
