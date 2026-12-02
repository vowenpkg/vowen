import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  EM_DASH,
  MAX_BLOCK_CONTENT_LINES,
  MAX_BLOCK_LINE_LENGTH,
  carriesFixLine,
  entryLiterals,
  findJoinedArrays,
  findSingleStringMessages,
  findVerdictLineLiterals,
  hasDynamicJoinedMessage,
  isBlankPadding,
  isBypassLine,
  lineOfIndex,
  longestLiteralLength,
  maskRegex,
  maskStringContents,
  namesHook,
  renderGuardBlockFinding,
  scanDynamicVerdictLine,
  scanGuardBlocks,
  scanOneBlock,
  scanSingleStringMessage,
  splitBlockEntries,
  startsRegex,
} from '../../../../.vowen/scripts/hooks/guard-block-shape.mts'

describe('guard-block-shape helpers', () => {
  it('identifies bypass lines while preserving labelled content lines', () => {
    assert.equal(isBypassLine("'Allow once: VOWEN_BYPASS=1'"), true)
    assert.equal(isBypassLine("'Fix: pass VOWEN_BYPASS=1 to allow'"), false)
    assert.equal(isBypassLine("'saw: bypassLine helper'"), false)
    assert.equal(isBypassLine('`Where: Allow foo`'), false)
    assert.equal(isBypassLine('bypassLine(NAME)'), true)
    assert.equal(isBypassLine("'Allow this with BYPASS'"), true)
    assert.equal(isBypassLine('Bypass(hook)'), true)
    assert.equal(isBypassLine('`Bypass (once)`'), true)
    assert.equal(isBypassLine("'plain detail line'"), false)
  })

  it('detects blank padding entries', () => {
    assert.equal(isBlankPadding("''"), true)
    assert.equal(isBlankPadding('""'), true)
    assert.equal(isBlankPadding('``'), true)
    assert.equal(isBlankPadding("'   '"), true)
    assert.equal(isBlankPadding("'fix: do x'"), false)
  })

  it('splits block entries across quotes, escapes, template holes, and nested calls', () => {
    assert.deepEqual(
      splitBlockEntries(
        "verdictLine('block', 'my-hook', 'a, b'), `fix: ${fn('x', [1, 2])}, done`, 'where: \\'q\\', ok', ",
      ),
      [
        "verdictLine('block', 'my-hook', 'a, b')",
        "`fix: ${fn('x', [1, 2])}, done`",
        "'where: \\'q\\', ok'",
      ],
    )

    // Nested braces inside a template literal hole and trailing backslash escape
    assert.deepEqual(splitBlockEntries('`a ${ { x: 1 } }`, "unterminated\\'), [
      '`a ${ { x: 1 } }`',
      '"unterminated\\',
    ])

    // Empty segments between commas are filtered out
    assert.deepEqual(splitBlockEntries("'a', , 'b'"), ["'a'", "'b'"])

    // Non-interpolation `{` inside template literal does not raise brace depth
    assert.deepEqual(splitBlockEntries('`{a, b}`, "c"'), ['`{a, b}`', '"c"'])
  })

  it('detects regex start positions and masks regex literals', () => {
    assert.equal(startsRegex('/abc/', 0), true)
    assert.equal(startsRegex('   \t\n\r/abc/', 6), true)
    assert.equal(startsRegex('x = /abc/', 4), true)
    assert.equal(startsRegex('a + /abc/', 4), true)
    assert.equal(startsRegex('a / b', 2), false)
    assert.equal(startsRegex('(x) / b', 4), false)

    const src = 'const r = /[a\\/]b]/gi + 1'
    const out = src.split('')
    const next = maskRegex(src, out, src.indexOf('/'))
    assert.equal(src.slice(next), ' + 1')
    assert.equal(out.join(''), 'const r = /           + 1')

    // Unterminated regex stops at newline without consuming past newline
    const nlSrc = 'const r = /abc\nconst y = 1'
    const nlOut = nlSrc.split('')
    const nlNext = maskRegex(nlSrc, nlOut, nlSrc.indexOf('/'))
    assert.equal(nlSrc[nlNext], '\n')

    // Regex reaching EOF without closing slash or newline
    const eofSrc = 'const r = /abc'
    const eofOut = eofSrc.split('')
    assert.equal(maskRegex(eofSrc, eofOut, eofSrc.indexOf('/')), eofSrc.length)
  })

  it('masks string literals, template holes, regexes, and comments at equal length', () => {
    const source = [
      "const a = 'hello [world] \\'quote\\''",
      'const b = "multi\\nline"',
      'const c = `prefix ${fn({ k: [1, 2] })} suffix`',
      'const d = `line1',
      'line2`',
      'const r = /[^\\s\'"]/g',
      'const div = 10 / 2',
      '// line comment with [brackets]',
      '/* block comment *',
      '   with [brackets] */ const z = 1',
    ].join('\n')

    const masked = maskStringContents(source)
    assert.equal(masked.length, source.length)
    assert.ok(masked.includes('fn({ k: [1, 2] })'))
    assert.ok(!masked.includes('hello'))
    assert.ok(!masked.includes('line comment'))
    assert.ok(!masked.includes('block comment'))
    assert.ok(masked.includes('const z = 1'))
    assert.ok(masked.includes('const div = 10 / 2'))
  })

  it('finds joined arrays while ignoring brackets inside strings, regexes, and comments', () => {
    const source = [
      'const ignored = [1, 2, 3]',
      'const str = \'[fake].join("\\n")\'',
      'const stray = 1]',
      'const blockMsg = [',
      "  'my-hook: saw [something]',",
      "  'fix: do thing',",
      "].join('\\n')",
    ].join('\n')

    const joined = findJoinedArrays(source)
    assert.equal(joined.length, 1)
    assert.ok(joined[0]!.body.includes("'my-hook: saw [something]'"))
    assert.equal(source[joined[0]!.index], '[')
  })

  it('finds single-string verdict messages and handles nested or unterminated quotes', () => {
    const source = [
      'const other = call("ignored")',
      "const a = block('my-hook: bad\\nfix: good')",
      'const b = notify(`my-hook: note ${"inner"}`)',
      "const c = block('unterminated",
    ].join('\n')

    const found = findSingleStringMessages(source)
    assert.equal(found.length, 2)
    assert.equal(found[0]!.text, 'my-hook: bad\\nfix: good')
    assert.equal(found[1]!.text, 'my-hook: note ${"inner"}')

    // Quote appearing inside a comment before a string does not trip the scanner
    const commented = '// "\nblock("my-hook: ok\\nfix: do")'
    assert.equal(findSingleStringMessages(commented).length, 1)
  })

  it('checks whether an entry names the hook', () => {
    assert.equal(namesHook("'my-hook: failed'", 'my-hook'), true)
    assert.equal(namesHook('`${NAME}: failed`', 'my-hook'), true)
    assert.equal(namesHook('`${hookName}: failed`', 'my-hook'), true)
    assert.equal(
      namesHook("verdictLine('block', 'my-hook', 'failed')", 'my-hook'),
      true,
    )
    assert.equal(
      namesHook("verdictLine('block', 'other-hook', 'failed')", 'my-hook'),
      false,
    )
    assert.equal(
      namesHook("verdictLine('block', NAME, 'failed')", 'my-hook'),
      true,
    )
    assert.equal(namesHook("'missing name'", 'my-hook'), false)
  })

  it('extracts entry literals, detects Fix lines, and computes longest literal length', () => {
    assert.deepEqual(entryLiterals('cond ? \'Fix: one\' : "Where: two"'), [
      'Fix: one',
      'Where: two',
    ])
    assert.deepEqual(entryLiterals("cond ? 'unterminated"), [])
    assert.equal(entryLiterals('helperVar').length, 0)

    assert.equal(carriesFixLine("'Fix: run test'"), true)
    assert.equal(carriesFixLine("cond ? 'fix: run' : 'saw: x'"), true)
    assert.equal(carriesFixLine("'where: src'"), false)

    assert.equal(longestLiteralLength('helperVar'), 'helperVar'.length)
    assert.equal(
      longestLiteralLength("cond ? 'short' : 'much longer line'"),
      16,
    )
  })

  it('computes 1-indexed line numbers from source offsets', () => {
    const src = 'one\ntwo\nthree'
    assert.equal(lineOfIndex(src, 0), 1)
    assert.equal(lineOfIndex(src, 4), 2)
    assert.equal(lineOfIndex(src, 8), 3)
  })
})

describe('dynamic verdict-line scanning', () => {
  it('detects dynamic joined messages', () => {
    assert.equal(hasDynamicJoinedMessage("block(lines.join('\\n'))"), true)
    assert.equal(hasDynamicJoinedMessage("notify(parts.join('\\n'))"), true)
    assert.equal(hasDynamicJoinedMessage("block(['a'].join('\\n'))"), false)
    assert.equal(
      hasDynamicJoinedMessage("const s = 'block(lines.join())'"),
      false,
    )
  })

  it('resolves literals pushed into dynamic arrays and passed to verdict builders', () => {
    const source = [
      "const REMEDY = 'fix: run format'",
      'const REMEDY_ALIAS = REMEDY',
      'const TABLE = {',
      "  ignored: 'never reached — em-dash',",
      '}',
      'const LIST = [',
      "  'ignored list — em-dash',",
      ']',
      'const SELF = `${SELF}`',
      'const PREFIX_ONLY = 1',
      'const PREFIX = `${REMEDY_ALIAS}`',
      '',
      'function emit(flag: boolean): void {',
      '  const lines: string[] = []',
      '  const body =',
      '    flag',
      `      ? \`body with \${PREFIX} and ${EM_DASH}\``,
      '      : REMEDY',
      '',
      '  lines.push(body)',
      '  lines.push(body)',
      "  lines.push('inline literal')",
      "  lines.push(verdictLine('block', 'my-hook', `arg ${\"inner\"}`))",
      '  verdictContinuation("cont")',
      "  block(lines.join('\\n'))",
      "  notify(lines.join('\\n'))",
      '}',
    ].join('\n')

    const literals = findVerdictLineLiterals(source)
    const texts = literals.map(l => l.text)
    assert.ok(texts.includes('inline literal'))
    assert.ok(texts.includes(`body with \${PREFIX} and ${EM_DASH}`))
    assert.ok(texts.includes('fix: run format'))
    assert.ok(texts.includes('arg ${"inner"}'))
    assert.ok(texts.includes('cont'))
    assert.ok(!texts.some(t => t.includes('never reached')))
    assert.ok(!texts.some(t => t.includes('ignored list')))
  })

  it('handles unmatched parens, CRLF indents, tabs, EOF bindings, and max depth', () => {
    const source = [
      'const D3 = "too deep"',
      'const D2 = `${D3}`',
      'const D1 = `${D2}`',
      'function run(): void {',
      '  const lines: string[] = []',
      '  const DATA = {\r\n    a: 1,\r\n  }',
      '  const DEEP =\r\n\t  "nested line"\r\n\r\n  const NEXT = 1',
      '  lines.push(D1, DEEP, DATA)',
      "  block(lines.join('\\n'))",
      '}',
      'verdictLine("unclosed"',
      'const TAIL = "at eof"',
    ]
      .join('\n')
      .replace('\nconst TAIL', '\nlines.push(TAIL)\nconst TAIL')

    const literals = findVerdictLineLiterals(source)
    const texts = literals.map(l => l.text)
    assert.ok(texts.includes('${D2}'))
    assert.ok(texts.includes('${D3}'))
    assert.ok(!texts.includes('too deep'))
    assert.ok(texts.includes('nested line'))
    assert.ok(texts.includes('at eof'))

    // Unterminated string literal inside an anchored call (findCallEnd === -1)
    const unterminatedCall = "verdictLine('block', 'h', 'unterminated"
    assert.deepEqual(findVerdictLineLiterals(unterminatedCall), [])

    // Commented quote inside call argument (masked[i] !== char), repeated
    // identifier in same call (visited.has(name)), trailing newline at EOF
    // (initializerEnd loop exit), and unclosed string in binding (close === -1)
    const maskedAndClipped = [
      'function g(): void {',
      '  const lines: string[] = []',
      "  lines.push(/* 'commented' */ UNCLOSED, UNCLOSED, 'kept')",
      "  block(lines.join('\\n'))",
      '}',
      'const UNCLOSED = "unclosed at eof\n',
    ].join('\n')
    const clippedTexts = findVerdictLineLiterals(maskedAndClipped).map(
      l => l.text,
    )
    assert.ok(clippedTexts.includes('kept'))
    assert.ok(!clippedTexts.includes('commented'))

    // Call end reached with nested parens and brackets inside last argument
    const nestedArgs = [
      'function f(): void {',
      '  const lines: string[] = []',
      "  verdictLine('block', 'h', fn([1, { a: (2) }], 'picked'))",
      "  block(lines.join('\\n'))",
      '}',
    ].join('\n')
    assert.ok(
      findVerdictLineLiterals(nestedArgs).some(l => l.text === 'picked'),
    )
  })

  it('scans single dynamic verdict lines for em-dash and line length', () => {
    assert.deepEqual(scanDynamicVerdictLine('clean short line', 10), [])

    const bad = `${'x'.repeat(MAX_BLOCK_LINE_LENGTH + 1)} ${EM_DASH}`
    const findings = scanDynamicVerdictLine(bad, 12)
    assert.deepEqual(
      findings.map(f => f.kind),
      ['em-dash', 'line-too-long'],
    )
  })
})

describe('block scanners and finding renderer', () => {
  it('scans single-string messages for naming, legacy prefix, em-dash, and line count', () => {
    assert.deepEqual(scanSingleStringMessage('   \\n  ', 'my-hook', 1), [])
    assert.deepEqual(
      scanSingleStringMessage(
        '${dynamicLine}\\nfix: do it\\nAllow once: BYPASS',
        'my-hook',
        2,
      ),
      [],
    )

    const violations = scanSingleStringMessage(
      `[my-hook] Blocked: bad ${EM_DASH}\\nline 2\\nline 3\\nline 4\\nAllow BYPASS`,
      'my-hook',
      5,
    )
    assert.deepEqual(
      violations.map(v => v.kind),
      ['legacy-prefix', 'em-dash', 'too-many-lines'],
    )

    const unnamed = scanSingleStringMessage(
      'bad first line\\nfix: x',
      'my-hook',
      7,
    )
    assert.deepEqual(
      unnamed.map(v => v.kind),
      ['unnamed-first-line'],
    )
  })

  it('scans one joined block against all structural and line rules', () => {
    // Clean block with spread, trailing blank line before bypass, and bypass line
    const clean = [
      "'my-hook: blocked because reason',",
      '...offendingLines,',
      "'fix: resolve issue',",
      "'',",
      'bypassLine(NAME),',
    ].join('\n')
    assert.deepEqual(scanOneBlock(clean, 'my-hook', 1), [])

    // Single content line does not require a Fix line; opaque variable suppresses missing-fix
    assert.deepEqual(scanOneBlock("'my-hook: single line'", 'my-hook', 1), [])
    assert.deepEqual(
      scanOneBlock("'my-hook: first', opaqueFixVar", 'my-hook', 1),
      [],
    )

    // Violations: interior padding, too many lines, legacy prefix, em-dash, line too long
    const longLine = `'${'a'.repeat(MAX_BLOCK_LINE_LENGTH + 1)}'`
    const legacy = [
      "'⚠️ [my-hook] Blocked: old',",
      "'',",
      "'saw: second',",
      `'where: third ${EM_DASH}',`,
      `${longLine},`,
    ].join('\n')
    const legacyFindings = scanOneBlock(legacy, 'my-hook', 10)
    assert.deepEqual(
      legacyFindings.map(f => f.kind),
      [
        'interior-padding',
        'too-many-lines',
        'legacy-prefix',
        'missing-fix',
        'em-dash',
        'line-too-long',
      ],
    )

    // Unnamed first line when not legacy prefix
    const unnamed = "'wrong-hook: bad', 'where: x'"
    assert.deepEqual(
      scanOneBlock(unnamed, 'my-hook', 3).map(f => f.kind),
      ['unnamed-first-line', 'missing-fix'],
    )
  })

  it('scans full hook source across joined arrays, single strings, and dynamic joins', () => {
    const source = [
      "const nonBlock = ['a', 'b'].join('\\n')",
      'const blockArray = [',
      "  'other: bad',",
      "  'fix: ok',",
      "].join('\\n')",
      "const single = block('missing name\\nfix: ok')",
      'function dyn(): void {',
      '  const lines: string[] = []',
      `  lines.push('bad ${EM_DASH}')`,
      "  block(lines.join('\\n'))",
      '}',
    ].join('\n')

    const findings = scanGuardBlocks(source, 'my-hook')
    assert.deepEqual(
      findings.map(f => f.kind),
      ['unnamed-first-line', 'unnamed-first-line', 'em-dash'],
    )

    assert.equal(
      renderGuardBlockFinding('hooks/my-hook/index.mts', findings[0]!),
      `hooks/my-hook/index.mts:${findings[0]!.line}: unnamed-first-line - first line does not name \`my-hook:\``,
    )
    assert.equal(MAX_BLOCK_CONTENT_LINES, 3)
  })
})
