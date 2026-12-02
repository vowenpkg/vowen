import assert from 'node:assert/strict'
import test from 'node:test'

import { percentBadgeColor } from '../../../../.vowen/scripts/lib/percent-badge.mts'

test('percentBadgeColor returns green at or above 80', () => {
  assert.equal(percentBadgeColor(80), '#48bb78')
  assert.equal(percentBadgeColor(80.1), '#48bb78')
  assert.equal(percentBadgeColor(100), '#48bb78')
})

test('percentBadgeColor returns orange between 60 inclusive and 80 exclusive', () => {
  assert.equal(percentBadgeColor(60), '#ed8936')
  assert.equal(percentBadgeColor(79.9), '#ed8936')
})

test('percentBadgeColor returns red below 60 and for NaN', () => {
  assert.equal(percentBadgeColor(59.9), '#f56565')
  assert.equal(percentBadgeColor(0), '#f56565')
  assert.equal(percentBadgeColor(-5), '#f56565')
  assert.equal(percentBadgeColor(Number.NaN), '#f56565')
})
