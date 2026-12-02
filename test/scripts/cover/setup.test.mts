import assert from 'node:assert/strict'
import test from 'node:test'
import { runSetupCoverage } from '../../../scripts/cover/setup.mts'

test('runSetupCoverage exports a callable coverage entrypoint', () => {
  assert.equal(typeof runSetupCoverage, 'function')
})
