import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  GENERATED_ARTIFACTS,
  artifactsForTier,
  findGeneratedArtifact,
} from '../../../../../.vowen/scripts/check/_shared/generated-artifacts.mts'

describe('generated artifacts registry', () => {
  it('defines well-formed artifact entries', () => {
    assert.ok(GENERATED_ARTIFACTS.length > 0)
    for (const artifact of GENERATED_ARTIFACTS) {
      assert.ok(artifact.id.length > 0)
      assert.ok(artifact.script.length > 0)
      assert.ok(artifact.outputs.length > 0)
      assert.equal(artifact.tier, 'vowen')
      assert.ok(artifact.consequence.length > 0)
    }
  })

  it('returns matching artifacts for vowen and member tiers', () => {
    assert.equal(artifactsForTier(true), GENERATED_ARTIFACTS)
    assert.deepEqual(artifactsForTier(false), GENERATED_ARTIFACTS)
  })

  it('looks up artifacts by id and returns undefined for unknown ids', () => {
    const found = findGeneratedArtifact('vowen-files')
    assert.equal(found?.id, 'vowen-files')
    assert.equal(
      found?.script,
      'scripts/repo/commit-sync/manifest/emit-vowen-files.mts',
    )
    assert.equal(findGeneratedArtifact('does-not-exist'), undefined)
  })
})
