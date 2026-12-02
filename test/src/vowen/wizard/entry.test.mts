import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { parseSelection } from '../../../../src/vowen/wizard/selection.mts'

const entry = fileURLToPath(
  new URL('../../../../src/vowen/wizard/entry.mts', import.meta.url),
)

test('wizard entry rejects a selection that is not a list of strings', () => {
  const result = spawnSync(
    process.execPath,
    ['--experimental-ffi', entry, '[1]'],
    { encoding: 'utf8' },
  )
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Invalid setup selection/u)
})

test('wizard selection parser defaults empty and rejects malformed JSON', () => {
  assert.deepEqual(parseSelection(), [])
  assert.deepEqual(parseSelection('["settings/quality"]'), ['settings/quality'])
  assert.throws(() => parseSelection('{}'), /Invalid setup selection/u)
  assert.throws(() => parseSelection('{'), SyntaxError)
})
