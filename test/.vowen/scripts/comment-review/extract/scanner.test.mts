import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'

import { scanComments } from '../../../../../.vowen/scripts/comment-review/extract/scanner.mts'

test('scanComments extracts line, block, and doc comments with accurate positions and metadata', () => {
  const source = [
    '//   ',
    '/*   */',
    '  // first line',
    '  // second line',
    '',
    '  // third after gap',
    '    // fourth indented differently',
    '  // @license MIT',
    '  // non-protected after protected',
    '  /* plain block */',
    '  // line after block',
    '  /** star doc */',
    '  /*! bang doc */',
    '  // trailing without newline',
  ].join('\n')

  const units = scanComments('file.ts', 'typescript', source)
  const expectedHash = crypto.createHash('sha256').update(source).digest('hex')

  assert.equal(units.length, 10)
  const first = units[0]!
  assert.equal(first.snapshotHash, expectedHash)
  assert.equal(first.attachment, 'uncertain')
  assert.equal(first.extraction, 'fallback')
  assert.equal(first.kind, 'line')
  assert.equal(first.line, 3)
  assert.equal(first.endLine, 4)
  assert.equal(first.column, 3)

  assert.deepEqual(
    units.map(unit => ({
      kind: unit.kind,
      protected: unit.protected,
      text: unit.text,
    })),
    [
      { kind: 'line', protected: false, text: 'first line\nsecond line' },
      { kind: 'line', protected: false, text: 'third after gap' },
      { kind: 'line', protected: false, text: 'fourth indented differently' },
      { kind: 'line', protected: true, text: '@license MIT' },
      { kind: 'line', protected: false, text: 'non-protected after protected' },
      { kind: 'block', protected: false, text: 'plain block' },
      { kind: 'line', protected: false, text: 'line after block' },
      { kind: 'doc', protected: false, text: '* star doc' },
      { kind: 'doc', protected: false, text: '! bang doc' },
      { kind: 'line', protected: false, text: 'trailing without newline' },
    ],
  )
  assert.equal(units[9]!.endOffset, source.length)
})

test('scanComments handles cpp line splicing and raw strings including edge cases', () => {
  const source = [
    'const char* a = R"tag(// in raw)tag";',
    'const char* b = R"toolongdelimitername(foo)toolongdelimitername"; // after long delim',
    'const char* c = R"no_paren"; // after no paren',
    '// spliced lf \\',
    'still comment',
    '// spliced crlf \\\r',
    'still crlf comment',
    '// not spliced',
    'const char* d = R"unterm(// to eof',
  ].join('\n')

  const units = scanComments('test.cpp', 'cpp', source)
  assert.deepEqual(
    units.map(u => u.text),
    [
      'after long delim',
      'after no paren',
      'spliced lf \\\nstill comment\nspliced crlf \\\r\nstill crlf comment\nnot spliced',
    ],
  )

  const splicedToEof = scanComments('eof.cpp', 'cpp', '// start \\\nend')
  assert.equal(splicedToEof.length, 1)
  assert.equal(splicedToEof[0]?.text, 'start \\\nend')

  const nonCpp = scanComments('not-cpp.ts', 'typescript', '// line \\\ncode()')
  assert.equal(nonCpp.length, 1)
  assert.equal(nonCpp[0]?.text, 'line \\')
})

test('scanComments handles quoted strings, escapes, Go backticks, and unterminated tokens', () => {
  const tsStrings = scanComments(
    'strings.ts',
    'typescript',
    [
      'const a = "escaped \\" // nope"',
      "const b = 'single \\' /* nope */'",
      'const c = "unterminated // nope',
    ].join('\n'),
  )
  assert.deepEqual(tsStrings, [])

  const goStrings = scanComments(
    'raw.go',
    'go',
    [
      's := `backslash at end \\` // real go comment',
      'b := `unterminated // inside backtick',
    ].join('\n'),
  )
  assert.equal(goStrings.length, 1)
  assert.equal(goStrings[0]?.text, 'real go comment')

  const unterminatedBlock = scanComments(
    'unterm.ts',
    'typescript',
    '/* open block',
  )
  assert.equal(unterminatedBlock.length, 1)
  assert.equal(unterminatedBlock[0]?.text, 'open block')
  assert.equal(unterminatedBlock[0]?.endOffset, 13)
})

test('scanComments handles Rust lifetimes, raw strings, and nested block comments', () => {
  const source = [
    "fn foo<'a, '_>(c: char) { let x = '/'; }",
    '// after lifetime and char',
    'let r0 = r" // in r0 ";',
    'let r1 = r#" // in r1 "#;',
    'let r_not_raw = r#not_quote; // after r#',
    '/* level 1 /* level 2 */ back to 1 */',
    'let r_unterm = r#" // unterminated raw',
  ].join('\n')

  const units = scanComments('lib.rs', 'rust', source)
  assert.deepEqual(
    units.map(u => u.text),
    ['after lifetime and char', 'after r#', 'level 1 /* level 2 */ back to 1'],
  )

  const nonRustNested = scanComments(
    'nested.ts',
    'typescript',
    '/* outer /* inner */ // after first close',
  )
  assert.deepEqual(
    nonRustNested.map(u => u.text),
    ['outer /* inner', 'after first close'],
  )
})

test('scanComments handles TypeScript templates, nested interpolations, and regex literals', () => {
  const source = [
    '/^\\/\\/[/*]/GIu // after leading regex',
    'const div = a / b // division not regex',
    'const rx = /\\/[[]]/ // after bracket regex',
    'const tpl = `text \\${nope} \\` ${ { nested: 1 } /* inside interp */ + `inner ${/* deep */ 2} // nope` } tail // nope` // after tpl',
  ].join('\n')

  const units = scanComments('ts.mts', 'typescript', source)
  assert.deepEqual(
    units.map(u => u.text),
    [
      'after leading regex',
      'division not regex',
      'after bracket regex',
      'inside interp',
      'deep',
      'after tpl',
    ],
  )

  const unterminatedTpl = scanComments(
    'unterm-tpl.mts',
    'typescript',
    'const s = `unterminated // inside',
  )
  assert.deepEqual(unterminatedTpl, [])

  const unterminatedRegex = scanComments(
    'unterm-rx.mts',
    'typescript',
    'const r = /unterminated',
  )
  assert.deepEqual(unterminatedRegex, [])
})
