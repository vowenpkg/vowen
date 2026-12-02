import assert from 'node:assert/strict'
import test from 'node:test'

import { RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX } from '../../../../../.vowen/scripts/release/record/genesis-contract.mts'

test('RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX defines the expected commit prefix', () => {
  assert.equal(
    RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX,
    'Initialize vowen release ledger for ',
  )
})
