import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { CODEX_SPEC_PATH } from '../../../../../.vowen/scripts/paths/setup/codex.mts'

test('CODEX_SPEC_PATH points to the codex setup config.json', () => {
  assert.equal(path.isAbsolute(CODEX_SPEC_PATH), true)
  assert.equal(
    CODEX_SPEC_PATH.endsWith(
      path.join('.vowen', 'scripts', 'setup', 'codex', 'config.json'),
    ),
    true,
  )
})
