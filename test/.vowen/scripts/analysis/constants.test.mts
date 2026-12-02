import assert from 'node:assert/strict'
import test from 'node:test'

import { FALLOW_CHECK_SCRIPTS } from '../../../../.vowen/scripts/analysis/constants.mts'

test('FALLOW_CHECK_SCRIPTS defines deadcode and duplication script commands', () => {
  assert.deepEqual(FALLOW_CHECK_SCRIPTS, {
    'check:deadcode': 'node .vowen/scripts/analysis/fallow.mts deadcode',
    'check:duplication': 'node .vowen/scripts/analysis/fallow.mts duplication',
  })
})
