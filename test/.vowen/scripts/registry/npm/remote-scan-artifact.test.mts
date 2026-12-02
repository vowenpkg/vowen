import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isNpmRemoteScanArtifact,
  parseSelectedNpmScanReceipt,
} from '../../../../../.vowen/scripts/registry/npm/remote-scan-artifact.mts'

const VALID_DIGEST = `sha256:${'a'.repeat(64)}`
const VALID_SHA1 = 'b'.repeat(40)
const VALID_STAGE_ID = '11111111-2222-3333-4444-555555555555'
const OTHER_STAGE_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

function makeReceipt(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    packageName: '@vowen/example',
    packageVersion: '1.2.3',
    policy: {
      blockingAlerts: 0,
      errorAlerts: 0,
      gate: 'malware',
      totalAlerts: 2,
      warnAlerts: 2,
    },
    publishRunId: 99,
    repository: 'vowen/example',
    runAttempt: 1,
    runId: 42,
    scanId: 'scan-123',
    schemaVersion: 2,
    sourceSha: 'c'.repeat(40),
    stageId: VALID_STAGE_ID,
    stageSha1: VALID_SHA1,
    verdict: 'passed',
    workflow: 'publish-npm.yml',
    ...overrides,
  }
}

test('isNpmRemoteScanArtifact validates id, expiry, workflow run id, and sha256 digest', () => {
  assert.equal(
    isNpmRemoteScanArtifact(
      {
        digest: VALID_DIGEST,
        expired: false,
        id: 101,
        workflow_run: { id: 555 },
      },
      555,
    ),
    true,
  )

  const invalidArtifacts: Array<Record<string, unknown>> = [
    {
      digest: VALID_DIGEST,
      expired: false,
      id: 0,
      workflow_run: { id: 555 },
    },
    {
      digest: VALID_DIGEST,
      expired: false,
      id: 1.5,
      workflow_run: { id: 555 },
    },
    {
      digest: VALID_DIGEST,
      expired: false,
      id: '101',
      workflow_run: { id: 555 },
    },
    {
      digest: VALID_DIGEST,
      expired: true,
      id: 101,
      workflow_run: { id: 555 },
    },
    {
      digest: VALID_DIGEST,
      expired: false,
      id: 101,
      workflow_run: { id: 999 },
    },
    {
      digest: VALID_DIGEST,
      expired: false,
      id: 101,
      workflow_run: null,
    },
    {
      digest: VALID_DIGEST,
      expired: false,
      id: 101,
      workflow_run: [],
    },
    {
      digest: VALID_DIGEST,
      expired: false,
      id: 101,
      workflow_run: 'invalid',
    },
    {
      digest: 'sha256:short',
      expired: false,
      id: 101,
      workflow_run: { id: 555 },
    },
    {
      digest: 123,
      expired: false,
      id: 101,
      workflow_run: { id: 555 },
    },
  ]

  for (const artifact of invalidArtifacts) {
    assert.equal(isNpmRemoteScanArtifact(artifact, 555), false)
  }
})

test('parseSelectedNpmScanReceipt returns selected receipts and skips unselected complete identities', () => {
  const valid = makeReceipt()
  assert.deepEqual(parseSelectedNpmScanReceipt(valid, [VALID_STAGE_ID]), valid)
  assert.equal(parseSelectedNpmScanReceipt(valid, [OTHER_STAGE_ID]), undefined)
})

test('parseSelectedNpmScanReceipt delegates non-matching or incomplete receipts to parseNpmRemoteScanReceipt', () => {
  for (const [badValue, selected] of [
    [null, [OTHER_STAGE_ID]],
    [[], [OTHER_STAGE_ID]],
    [makeReceipt({ packageName: '' }), [OTHER_STAGE_ID]],
    [makeReceipt({ packageVersion: 123 }), [OTHER_STAGE_ID]],
    [makeReceipt({ stageId: 'not-a-uuid' }), [OTHER_STAGE_ID]],
    [makeReceipt({ stageSha1: 'not-a-sha1' }), [OTHER_STAGE_ID]],
    [makeReceipt({ verdict: 'failed' }), [VALID_STAGE_ID]],
  ] as const) {
    assert.throws(
      () => parseSelectedNpmScanReceipt(badValue, selected),
      /Remote npm scan receipt is malformed or non-passing\./u,
    )
  }
})
