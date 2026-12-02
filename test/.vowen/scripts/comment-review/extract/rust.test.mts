import assert from 'node:assert/strict'
import test from 'node:test'

import { extractRustComments } from '../../../../../.vowen/scripts/comment-review/extract/rust.mts'

test('extractRustComments scans Rust comments including nested blocks and raw strings', () => {
  const source = [
    'let s = r#"// ignored"#;',
    "fn f<'a>() { /* outer /* inner */ outer end */ }",
    '/*! crate doc */',
  ].join('\n')

  const units = extractRustComments('lib.rs', source)
  assert.equal(units.length, 2)
  assert.equal(units[0]?.language, 'rust')
  assert.equal(units[0]?.kind, 'block')
  assert.equal(units[0]?.text, 'outer /* inner */ outer end')
  assert.equal(units[1]?.kind, 'doc')
  assert.equal(units[1]?.text, '! crate doc')
})
