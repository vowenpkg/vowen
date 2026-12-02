import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isOffsetInNonCode,
  lexSource,
  offsetToLine,
} from '../../../../packages/check/codify/source-lexer.mts'
import { checkSourceInvariantsText } from '../../../../packages/check/codify/source-invariants.mts'

test('lexSource strips comments, strings, template quasis, and regexes while preserving offsets and lines', () => {
  const src = [
    '#!/usr/bin/env node',
    '// comment with items.sort() and parseInt("1")',
    '/* multi-line',
    '   comment with new Buffer("x") and delete obj.a */',
    'const s1 = "items.sort() parseInt(x) isNaN(y)"',
    'const s2 = \'throw "boom" // TODO: fake\'',
    'const rx = /\\.sort\\(|new Buffer\\(|[/]/gu',
    'const div = a / b / c',
    'const tpl = `prefix items.sort() ${`nested ${arr.reverse()}`} suffix`',
  ].join('\n')

  const lexed = lexSource(src)
  assert.equal(lexed.codeText.length, src.length)
  assert.equal(lexed.codeWithStrings.length, src.length)
  assert.equal(lexed.commentText.length, src.length)
  assert.equal(lexed.codeText.split('\n').length, src.split('\n').length)

  // Comments, string interiors, and regex interiors are stripped from codeText
  assert.equal(lexed.codeText.includes('parseInt'), false)
  assert.equal(lexed.codeText.includes('Buffer'), false)
  assert.equal(lexed.codeText.includes('TODO'), false)
  assert.equal(lexed.codeText.includes('items.sort'), false)

  // Nested `${...}` expression inside template literal IS preserved in codeText
  assert.equal(lexed.codeText.includes('arr.reverse()'), true)
  // Division is preserved (not misread as regex)
  assert.equal(lexed.codeText.includes('a / b / c'), true)

  // Comment text preserves real comments only (not `'// TODO: fake'`)
  assert.equal(lexed.commentText.includes('items.sort()'), true)
  assert.equal(lexed.commentText.includes('TODO: fake'), false)

  // Exact offset-to-line lookup and non-code span lookup
  const revOffset = src.indexOf('arr.reverse()')
  assert.equal(offsetToLine(lexed.lineStarts, revOffset), 9)
  assert.equal(isOffsetInNonCode(lexed.nonCodeSpans, revOffset), false)

  const strOffset = src.indexOf('parseInt(x)')
  assert.equal(isOffsetInNonCode(lexed.nonCodeSpans, strOffset), true)
})

test('checkSourceInvariantsText has zero false positives on literals/comments/regexes and catches multi-line violations', () => {
  const falsePositiveFixture = [
    'const msg1 = "items.sort() and items.reverse() and parseInt(x)"',
    'const msg2 = \'new Buffer(1) createHash("md5") from "punycode"\'',
    'const msg3 = `// TODO: not a comment and eslint-disable`',
    'const rx1 = /\\.forEach\\(|instanceof\\s+Array|\\.__proto__/u',
    'const rx2 = /new\\s+Date\\(\\)\\.getTime\\(\\)/u',
    '/* Block comment mentioning',
    '   var x = 1; items.sort(); process.exit(1);',
    '*/',
    'const ratio = total / count / 2',
    'try {',
    '  risky()',
    '} catch {',
    '  // intentionally ignored',
    '}',
  ].join('\n')

  assert.deepEqual(
    checkSourceInvariantsText('src/clean.mts', falsePositiveFixture),
    [],
  )

  // Multi-line violations ARE caught with accurate start lines
  const multiLineBad = [
    'import {',
    '  foo,',
    "} from './bar'",
    'try {',
    '  work()',
    '} catch (err) {',
    '',
    '}',
    'const rel = filePath',
    '  .split(path.sep)',
    "  .join('/')",
    'const p = new Promise(',
    '  async resolve => resolve(1),',
    ')',
    'rmdirSync(dir, {',
    '  recursive: true,',
    '})',
    'const tmpPath = `${dir}/temp-${Math.random().toString(16)}.tmp`',
  ].join('\n')

  const hits = checkSourceInvariantsText('src/multiline.mts', multiLineBad)
  const rules = new Set(hits.map(h => h.rule))
  assert.equal(rules.has('no-extensionless-relative-import'), true)
  assert.equal(rules.has('no-silent-empty-catch'), true)
  assert.equal(rules.has('no-split-join-replace'), true)
  assert.equal(rules.has('no-async-promise-executor'), true)
  assert.equal(rules.has('no-deprecated-fs-rmdir-recursive'), true)
  assert.equal(rules.has('no-math-random-temp-path'), true)

  const splitHit = hits.find(h => h.rule === 'no-split-join-replace')
  assert.equal(splitHit?.line, 10)
})

test('lexSource handles dot-property keywords before division, regex after if/while parens, CRLF continuations, and side-effect imports', () => {
  const src = [
    'const ratio = obj.return / a / b + obj.default / c / d',
    "if (ok) /parseInt\\('/.test(input)",
    'while (ok) /items\\.sort\\(/.test(input)',
    'const crlf = \'line1\\\r\nparseInt("1")\'',
  ].join('\n')

  const lexed = lexSource(src)
  assert.equal(lexed.codeText.length, src.length)
  assert.equal(lexed.codeText.includes('obj.return / a / b'), true)
  assert.equal(lexed.codeText.includes('obj.default / c / d'), true)
  assert.equal(lexed.codeText.includes('parseInt'), false)
  assert.equal(lexed.codeText.includes('items.sort'), false)
  assert.deepEqual(checkSourceInvariantsText('src/edge-lex.mts', src), [])

  // Side-effect, Unicode identifier, and `import defer` extensionless relative imports MUST be caught
  for (const bad of [
    "import './setup'\n",
    "import café from './cafe'\n",
    "import * as π from './math'\n",
    "import defer * as ns from './lazy'\n",
  ]) {
    const hits = checkSourceInvariantsText('src/entry.mts', bad)
    assert.equal(hits.length, 1, bad)
    assert.equal(hits[0]!.rule, 'no-extensionless-relative-import', bad)
  }
})

test('lexSource preserves exact lengths and non-overlapping spans on empty, unterminated, escaped regex class, and nested template braces', () => {
  const cases = [
    '',
    '#!/usr/bin/env node',
    '/* unterminated block comment',
    'const s = "unterminated string',
    'const t = `unterminated template',
    'const t = `a ${ { x: "}" } } b`',
    'const r1 = /[\\\\]/gv; const y = items.sort()',
    'const d1 = a++ / b / c + d-- / e / f',
  ]
  for (let i = 0, { length } = cases; i < length; i += 1) {
    const src = cases[i]!
    const lexed = lexSource(src)
    assert.equal(lexed.codeText.length, src.length)
    assert.equal(lexed.codeWithStrings.length, src.length)
    assert.equal(lexed.commentText.length, src.length)
    for (let j = 1, sLen = lexed.nonCodeSpans.length; j < sLen; j += 1) {
      assert.ok(lexed.nonCodeSpans[j - 1]!.end <= lexed.nonCodeSpans[j]!.start)
    }
  }
  const escapedCharClass = lexSource(
    'const r1 = /[\\\\]/gv; const y = items.sort()',
  )
  assert.equal(escapedCharClass.codeText.includes('items.sort()'), true)
  const nestedBraces = lexSource('const t = `a ${ { x: "}" } } b`')
  assert.equal(nestedBraces.codeText.includes('{ x: " " }'), true)
  assert.equal(isOffsetInNonCode([], 0), false)
  assert.equal(offsetToLine([0], 0), 1)
})
