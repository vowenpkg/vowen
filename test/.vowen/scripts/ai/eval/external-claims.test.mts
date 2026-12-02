import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Value } from '@sinclair/typebox/value'

import { EXTERNAL_JEV_CLAIMS } from '../../../../../.vowen/scripts/ai/eval/external-claims.mts'
import { ExternalClassifierClaimSchema } from '../../../../../.vowen/scripts/ai/eval/schema.mts'
import { validateExternalClaim } from '../../../../../.vowen/scripts/ai/eval/validate.mts'

describe('external-claims', () => {
  it('exports valid external unverified claims matching schema and validator', () => {
    assert.equal(EXTERNAL_JEV_CLAIMS.length, 11)

    const urls = new Set<string>()
    for (const claim of EXTERNAL_JEV_CLAIMS) {
      assert.equal(Value.Check(ExternalClassifierClaimSchema, claim), true)
      assert.doesNotThrow(() => validateExternalClaim(claim))
      assert.equal(claim.status, 'external-unverified')
      assert.ok(claim.url.startsWith('https://'))
      assert.ok(claim.missingEvidence.length > 0)
      assert.equal(urls.has(claim.url), false)
      urls.add(claim.url)
    }

    const withSampleSize = EXTERNAL_JEV_CLAIMS.find(
      claim => claim.sampleSize !== undefined,
    )
    assert.ok(withSampleSize)
    assert.equal(withSampleSize.sampleSize, 6)
    assert.equal(withSampleSize.repeats, 3)
  })
})
