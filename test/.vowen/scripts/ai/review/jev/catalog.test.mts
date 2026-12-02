import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  JEV_REVIEW_CATALOG_VERSION,
  JEV_REVIEW_CHECKS,
} from '../../../../../../.vowen/scripts/ai/review/jev/catalog.mts'

describe('JEV review catalog', () => {
  it('exports catalog version and normalized null-prototype checks', () => {
    assert.equal(JEV_REVIEW_CATALOG_VERSION, '1')
    assert.equal(JEV_REVIEW_CHECKS.length, 16)
    const keys = new Set(JEV_REVIEW_CHECKS.map(check => check.key))
    assert.equal(keys.size, 16)
    for (const check of JEV_REVIEW_CHECKS) {
      assert.equal(Object.getPrototypeOf(check), null)
      assert.ok(check.corroboration.length > 0)
      assert.ok(
        check.criticality === 'critical' ||
          check.criticality === 'high' ||
          check.criticality === 'normal',
      )
      assert.equal(
        check.positive,
        `The change ${check.description.toLowerCase()}`,
      )
      assert.equal(
        check.negative,
        `The change does not ${check.description.toLowerCase()}`,
      )
    }
  })
})
