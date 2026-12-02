import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NPM_ARTIFACT_WORKFLOW_PATTERN,
  isNpmArtifactWorkflowPath,
  validateNpmArtifactExpectation,
  validateNpmArtifactRun,
} from '../../../../../../.vowen/scripts/npm/publish/artifact/run.mts'

const SOURCE_SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
const VALID_EXPECTATION = {
  repository: 'vowen-org/vowen.cli',
  sourceSha: SOURCE_SHA,
  workflowPath: '.github/workflows/release-npm.yml',
}

function makeRunPayload(overrides: Record<string, unknown> = {}) {
  return {
    conclusion: 'success',
    event: 'workflow_dispatch',
    head_repository: { full_name: VALID_EXPECTATION.repository },
    head_sha: SOURCE_SHA.toUpperCase(),
    id: 101,
    path: VALID_EXPECTATION.workflowPath,
    repository: { full_name: VALID_EXPECTATION.repository },
    run_attempt: 2,
    status: 'completed',
    ...overrides,
  }
}

test('isNpmArtifactWorkflowPath accepts valid workflow paths and rejects invalid ones', () => {
  assert.ok(NPM_ARTIFACT_WORKFLOW_PATTERN.length > 0)
  assert.equal(
    isNpmArtifactWorkflowPath('.github/workflows/release-npm_1.0.yml'),
    true,
  )
  assert.equal(isNpmArtifactWorkflowPath('.github/workflows/a.yml'), true)

  for (const invalid of [
    null,
    undefined,
    42,
    '',
    'release.yml',
    '.github/workflows/.yml',
    '.github/workflows/-release.yml',
    '.github/workflows/release.yaml',
    '.github/workflows/nested/release.yml',
    '.github/workflows/release.yml\n',
  ]) {
    assert.equal(isNpmArtifactWorkflowPath(invalid), false)
  }
})

test('validateNpmArtifactExpectation validates repository, sourceSha, workflowPath, runId, and runAttempt', () => {
  validateNpmArtifactExpectation(VALID_EXPECTATION)
  validateNpmArtifactExpectation({
    ...VALID_EXPECTATION,
    runAttempt: 3,
    runId: 42,
  })

  for (const bad of [
    { ...VALID_EXPECTATION, repository: 'invalid' },
    { ...VALID_EXPECTATION, repository: '.bad/repo' },
    { ...VALID_EXPECTATION, repository: 'org/.bad' },
    { ...VALID_EXPECTATION, repository: 'org/repo/extra' },
    { ...VALID_EXPECTATION, repository: 123 as unknown as string },
    { ...VALID_EXPECTATION, sourceSha: 'abc' },
    { ...VALID_EXPECTATION, sourceSha: 'g'.repeat(40) },
    { ...VALID_EXPECTATION, workflowPath: 'bad.yml' },
    { ...VALID_EXPECTATION, runId: 0 },
    { ...VALID_EXPECTATION, runId: -1 },
    { ...VALID_EXPECTATION, runId: 1.5 },
    { ...VALID_EXPECTATION, runId: Number.MAX_SAFE_INTEGER + 1 },
    { ...VALID_EXPECTATION, runAttempt: 0 },
    { ...VALID_EXPECTATION, runAttempt: -2 },
    { ...VALID_EXPECTATION, runAttempt: 1.5 },
  ]) {
    assert.throws(
      () => validateNpmArtifactExpectation(bad),
      /Invalid npm artifact run expectation\./,
    )
  }
})

test('validateNpmArtifactRun validates payload shape, identity, and run numbers', () => {
  assert.deepEqual(
    validateNpmArtifactRun(makeRunPayload(), {
      ...VALID_EXPECTATION,
      runAttempt: 2,
      runId: 101,
    }),
    {
      runAttempt: 2,
      runId: 101,
      sourceSha: SOURCE_SHA,
    },
  )

  assert.throws(
    () =>
      validateNpmArtifactRun(makeRunPayload(), {
        ...VALID_EXPECTATION,
        repository: 'bad',
      }),
    /Invalid npm artifact run expectation\./,
  )

  for (const nonRecord of [null, undefined, [], 'str', 123]) {
    assert.throws(
      () => validateNpmArtifactRun(nonRecord, VALID_EXPECTATION),
      /Invalid npm artifact workflow run\./,
    )
  }

  for (const invalidPayload of [
    makeRunPayload({ repository: null }),
    makeRunPayload({ repository: [] }),
    makeRunPayload({ head_repository: null }),
    makeRunPayload({ repository: { full_name: 'other/repo' } }),
    makeRunPayload({ head_repository: { full_name: 'other/repo' } }),
    makeRunPayload({ event: 'push' }),
    makeRunPayload({ status: 'in_progress' }),
    makeRunPayload({ conclusion: 'failure' }),
    makeRunPayload({ path: '.github/workflows/other.yml' }),
    makeRunPayload({ head_sha: 'not-a-sha' }),
    makeRunPayload({ head_sha: 'b'.repeat(40) }),
    makeRunPayload({ id: 0 }),
    makeRunPayload({ id: 1.5 }),
    makeRunPayload({ run_attempt: 0 }),
    makeRunPayload({ run_attempt: '2' }),
  ]) {
    assert.throws(
      () => validateNpmArtifactRun(invalidPayload, VALID_EXPECTATION),
      /Invalid npm artifact workflow run\./,
    )
  }

  assert.throws(
    () =>
      validateNpmArtifactRun(makeRunPayload(), {
        ...VALID_EXPECTATION,
        runId: 999,
      }),
    /Invalid npm artifact workflow run\./,
  )
  assert.throws(
    () =>
      validateNpmArtifactRun(makeRunPayload(), {
        ...VALID_EXPECTATION,
        runAttempt: 3,
      }),
    /Invalid npm artifact workflow run\./,
  )
})
