import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import test from 'node:test'

import {
  PROSE_PARSER_VERSION,
  parseProseDocument,
} from '../../../../../.vowen/scripts/prose/parser/document.mts'

test('parseProseDocument classifies empty and line-ending variants plus astral byte offsets', () => {
  const empty = parseProseDocument('')
  assert.equal(empty.parserVersion, PROSE_PARSER_VERSION)
  assert.equal(empty.byteLength, 0)
  assert.equal(empty.lineEndings, 'none')
  assert.equal(empty.status, 'pass')
  assert.deepEqual(empty.spans, [])
  assert.deepEqual(empty.unsupportedSyntax, [])
  assert.equal(Object.isFrozen(empty), true)
  assert.equal(Object.isFrozen(empty.spans), true)
  assert.equal(Object.isFrozen(empty.unsupportedSyntax), true)

  assert.equal(parseProseDocument('single line').lineEndings, 'none')
  assert.equal(parseProseDocument('a\nb').lineEndings, 'lf')
  assert.equal(parseProseDocument('a\r\nb').lineEndings, 'crlf')
  assert.equal(parseProseDocument('a\r\nb\nc').lineEndings, 'mixed')

  const astral = parseProseDocument('🚀 "hi"')
  assert.equal(astral.byteLength, Buffer.byteLength('🚀 "hi"'))
  assert.equal(astral.spans.length, 1)
  assert.equal(astral.spans[0]?.startByte, 5)
  assert.equal(astral.spans[0]?.endByte, 9)
})

test('parseProseDocument protects fenced code blocks and excludes inner syntax', () => {
  const source = [
    '   ```ts',
    'const url = "https://example.com"',
    '~~~',
    '<!-- html inside backtick fence -->',
    '    indented inside fence',
    '`unclosed inside fence',
    '```   ',
    '~~~~',
    'unclosed tilde fence',
  ].join('\n')

  const parsed = parseProseDocument(source)
  assert.equal(parsed.status, 'pass')
  assert.deepEqual(parsed.unsupportedSyntax, [])
  assert.equal(parsed.spans.length, 2)
  assert.equal(parsed.spans[0]?.kind, 'code-fence')
  assert.equal(parsed.spans[1]?.kind, 'code-fence')
  assert.equal(parsed.spans[1]?.text, '~~~~\nunclosed tilde fence')
})

test('parseProseDocument handles inline code spans and unclosed inline code', () => {
  const valid = parseProseDocument('Use ``a ` b`` and `c` here.')
  assert.equal(valid.status, 'pass')
  assert.deepEqual(
    valid.spans.map(span => ({ kind: span.kind, text: span.text })),
    [
      { kind: 'inline-code', text: '``a ` b``' },
      { kind: 'inline-code', text: '`c`' },
    ],
  )

  const unclosed = parseProseDocument('Broken `inline code')
  assert.equal(unclosed.status, 'not-checked')
  assert.deepEqual(unclosed.unsupportedSyntax, [
    {
      code: 'unclosed-inline-code',
      detail: 'An inline-code delimiter has no matching closing delimiter.',
      endByte: 8,
      startByte: 7,
    },
  ])
})

test('parseProseDocument protects URLs, identifiers, and quotations with balanced parens', () => {
  const source = [
    'See (https://example.com/path_(1))!.',
    'Mail mailto:dev@example.com.',
    'Mixed hTTps://example.com/test.',
    'Tokens @scope/pkg-1 --dry-run v1.2.3-beta.1 abc1234 obj.prop callFn() camelCase MAX_LIMIT.',
    'Quotes “smart” ‘single’ "escaped \\"quote\\""',
    '> Blockquote line',
  ].join('\n')

  const parsed = parseProseDocument(source)
  assert.equal(parsed.status, 'pass')

  const byKind = (kind: string) =>
    parsed.spans.filter(span => span.kind === kind).map(span => span.text)

  assert.deepEqual(byKind('url'), [
    'https://example.com/path_(1)',
    'mailto:dev@example.com',
    'hTTps://example.com/test',
  ])
  assert.ok(byKind('identifier').includes('@scope/pkg-1'))
  assert.ok(byKind('identifier').includes('--dry-run'))
  assert.ok(byKind('identifier').includes('v1.2.3-beta.1'))
  assert.ok(byKind('identifier').includes('abc1234'))
  assert.ok(byKind('identifier').includes('obj.prop'))
  assert.ok(byKind('identifier').includes('callFn()'))
  assert.ok(byKind('identifier').includes('camelCase'))
  assert.ok(byKind('identifier').includes('MAX_LIMIT'))
  assert.ok(byKind('identifier').includes('hTTps'))

  assert.deepEqual(byKind('quotation'), [
    '“smart”',
    '‘single’',
    '"escaped \\"quote\\""',
    '> Blockquote line',
  ])
})

test('parseProseDocument detects unsupported HTML, MDX, and indented code sorted by byte', () => {
  const source = [
    '    indentedCode()',
    '<!-- comment -->',
    '<custom-tag attr="1">body</custom-tag>',
    '{mdxExpression}',
    'Autolink <https://example.com> stays valid.',
  ].join('\n')

  const parsed = parseProseDocument(source)
  assert.equal(parsed.status, 'not-checked')
  assert.deepEqual(
    parsed.unsupportedSyntax.map(entry => entry.code),
    [
      'indented-code',
      'html-or-mdx',
      'html-or-mdx',
      'html-or-mdx',
      'html-or-mdx',
    ],
  )
})
