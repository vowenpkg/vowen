import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'

import {
  REPO_ROOT,
  RESEARCH_SAVE_DIR,
} from '../../../../.vowen/scripts/paths/researching-recency.mts'

test('exports RESEARCH_SAVE_DIR and re-exports runtime paths', () => {
  assert.equal(
    RESEARCH_SAVE_DIR,
    path.join(REPO_ROOT, '.claude', 'reports', 'researching-recency'),
  )
})
