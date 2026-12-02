import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  cleanOutput,
  stripDecoration,
} from '../../../../../../../../template/base/universal/test/vowen/_shared/lib/output.mts'

test('cleanOutput strips ANSI escapes, decorative glyphs, and outer whitespace', () => {
  assert.equal(
    cleanOutput('  \u001b[32m⚡  hello\u001b[0m \u001b[1m✧\u001b[0m world︎  \n'),
    'hello world',
  )
  assert.equal(cleanOutput('plain text'), 'plain text')
  assert.equal(cleanOutput(''), '')
})

test('stripDecoration strips ANSI escapes and decorative glyphs while preserving whitespace', () => {
  assert.equal(
    stripDecoration('  \u001b[36m⚡ item\u001b[0m\n  ✧  ︎  indented  '),
    '  item\n  indented  ',
  )
})
