import assert from 'node:assert/strict'
import test from 'node:test'

import {
  APPROVE_IS_NOT_A_RESUME_PATH,
  formatReleaseGapFailure,
  releaseGapRecoverySteps,
} from '../../../../.vowen/scripts/release/gap-recovery.mts'

test('releaseGapRecoverySteps names the version and tag', () => {
  const steps = releaseGapRecoverySteps('1.2.3')
  assert.match(steps, /1\.2\.3/)
  assert.match(steps, /v1\.2\.3 tag and GitHub release/)
})

test('formatReleaseGapFailure formats every recovery section', () => {
  const formatted = formatReleaseGapFailure({
    name: '@vowen/pkg',
    registry: 'npm',
    saw: 'no tag v2.0.0 on origin',
    version: '2.0.0',
    where: 'https://registry.npmjs.org/@vowen/pkg',
  })
  assert.match(formatted, /@vowen\/pkg@2\.0\.0 is PUBLIC on npm/)
  assert.match(formatted, /Where: https:\/\/registry\.npmjs\.org\/@vowen\/pkg/)
  assert.match(formatted, /Saw:\s+no tag v2\.0\.0 on origin/)
  assert.match(formatted, /Wanted: a v2\.0\.0 tag on origin/)
  assert.match(formatted, /Fix:\s+Verify the published artifacts for 2\.0\.0/)
  assert.ok(formatted.includes(APPROVE_IS_NOT_A_RESUME_PATH))
})
