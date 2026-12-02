import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CARGO_FIXIT_VERSION,
  CARGO_LLVM_COV_VERSION,
} from '../../../../../.vowen/scripts/eco/rust/tool-pins.mts'

test('rust tool pins expose expected pinned versions', () => {
  assert.equal(CARGO_FIXIT_VERSION, '0.1.17')
  assert.equal(CARGO_LLVM_COV_VERSION, '0.8.7')
  assert.match(CARGO_FIXIT_VERSION, /^\d+\.\d+\.\d+$/)
  assert.match(CARGO_LLVM_COV_VERSION, /^\d+\.\d+\.\d+$/)
})
