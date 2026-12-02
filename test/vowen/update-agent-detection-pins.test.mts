import assert from 'node:assert/strict'
import test from 'node:test'

import { parseNpmPin } from '../../.vowen/scripts/update/agent-detection-pins.mts'

test('reads published package versions without assuming npm provides gitHead', () => {
  assert.deepEqual(parseNpmPin({ version: '1.2.7' }), { version: '1.2.7' })
})

test('rejects malformed release metadata that is not a semver version', () => {
  for (const value of [
    undefined,
    {},
    { version: 'latest' },
    { version: '1.2' },
    { version: 1.2 },
  ]) {
    assert.throws(() => parseNpmPin(value), /valid version/u)
  }
})
