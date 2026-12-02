import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { OPENCODE_SPEC_PATH } from '../../../../../.vowen/scripts/paths/setup/opencode.mts'

test('OPENCODE_SPEC_PATH points to the opencode setup config.json', () => {
  assert.equal(path.isAbsolute(OPENCODE_SPEC_PATH), true)
  assert.equal(
    OPENCODE_SPEC_PATH.endsWith(
      path.join('.vowen', 'scripts', 'setup', 'opencode', 'config.json'),
    ),
    true,
  )
})
