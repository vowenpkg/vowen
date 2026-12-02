import assert from 'node:assert/strict'
import test from 'node:test'

import { stripTemplateLayer } from '../../../template/base/universal/.git-hooks/_shared/scan-core.mts'

test('strips universal and conditional template layers', () => {
  assert.equal(
    stripTemplateLayer('template/base/universal/.git-hooks/check.mts'),
    'template/.git-hooks/check.mts',
  )
  assert.equal(
    stripTemplateLayer('template/base/conditional/rust/.git-hooks/check.mts'),
    'template/.git-hooks/check.mts',
  )
})

test('does not normalize the removed repository override layer', () => {
  assert.equal(
    stripTemplateLayer('template/overrides/repo/.git-hooks/check.mts'),
    'template/overrides/repo/.git-hooks/check.mts',
  )
})
