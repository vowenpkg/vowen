import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'

import {
  AI_SOURCE_DIR,
  AI_SOURCE_RELATIVE_DIR,
} from '../../../../.vowen/scripts/paths/ai.mts'
import { REPO_ROOT } from '../../../../.vowen/scripts/paths/runtime.mts'

test('exports AI source relative and resolved directory paths', () => {
  assert.equal(AI_SOURCE_RELATIVE_DIR, '.vowen/scripts/ai')
  assert.equal(AI_SOURCE_DIR, path.join(REPO_ROOT, '.vowen/scripts/ai'))
})
