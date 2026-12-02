import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import { isCI } from '../../../../.vowen/scripts/env/ci.mts'
import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'

test('isCI reflects CI presence in process.env and scoped overrides', t => {
  const hadCi = Object.prototype.hasOwnProperty.call(process.env, 'CI')
  const prevCi = process.env.CI
  t.after(() => {
    if (hadCi) {
      process.env.CI = prevCi
    } else {
      delete process.env.CI
    }
  })

  delete process.env.CI
  assert.equal(isCI(), false)

  withEnvSync({ CI: '1' }, () => {
    assert.equal(isCI(), true)
  })
  withEnvSync({ CI: '' }, () => {
    assert.equal(isCI(), true)
  })
  withEnvSync({ CI: undefined }, () => {
    assert.equal(isCI(), true)
  })

  assert.equal(isCI(), false)

  process.env.CI = 'true'
  assert.equal(isCI(), true)
})
