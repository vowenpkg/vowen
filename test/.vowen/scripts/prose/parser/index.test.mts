import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PROSE_PARSER_VERSION,
  parseProseDocument,
} from '../../../../../.vowen/scripts/prose/parser/index.mts'

test('parser index re-exports PROSE_PARSER_VERSION and parseProseDocument', () => {
  assert.equal(PROSE_PARSER_VERSION, '1.0.0')
  const parsed = parseProseDocument('Hello world.')
  assert.equal(parsed.status, 'pass')
  assert.equal(parsed.parserVersion, '1.0.0')
})
