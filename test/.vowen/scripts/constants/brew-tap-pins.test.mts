import assert from 'node:assert/strict'
import test from 'node:test'

import { BREW_TAP_PINS } from '../../../../.vowen/scripts/constants/brew-tap-pins.mts'

test('BREW_TAP_PINS includes canonical cask and core tap pins', () => {
  assert.equal(BREW_TAP_PINS.length, 2)
  assert.deepEqual(
    BREW_TAP_PINS.map(pin => pin.tap),
    ['Homebrew/homebrew-cask', 'Homebrew/homebrew-core'],
  )

  for (const pin of BREW_TAP_PINS) {
    assert.match(pin.sha, /^[0-9a-f]{40}$/)
    assert.match(pin.committedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    assert.ok(!Number.isNaN(Date.parse(pin.committedAt)))
  }
})
