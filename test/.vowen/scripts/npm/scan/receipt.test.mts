import assert from 'node:assert/strict'
import test from 'node:test'

import {
  hasPassingNpmScanPolicyCounts,
  NPM_SCAN_RECEIPT_ARTIFACT_PREFIX,
  NPM_SCAN_RECEIPT_FILE,
  npmScanReceiptArtifactName,
  parseNpmPublishSourceEvidence,
  parseNpmRemoteScanReceipt,
  verifyNpmPreparedSourceBinding,
  verifyNpmScanSourceBinding,
} from '../../../../../.vowen/scripts/npm/scan/receipt.mts'

const SOURCE_SHA = 'a'.repeat(40)
const RUN_HEAD = 'b'.repeat(40)
const STAGE_SHA1 = 'c'.repeat(40)
const STAGE_ID = '11111111-2222-3333-4444-555555555555'

function makeReceipt(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 2,
    repository: 'vowen-org/vowen',
    workflow: 'publish-npm.yml',
    runId: 101,
    runAttempt: 1,
    sourceSha: SOURCE_SHA,
    publishRunId: 55,
    packageName: '@vowen/pkg',
    packageVersion: '1.2.3',
    stageId: STAGE_ID,
    stageSha1: STAGE_SHA1,
    scanId: 'scan-123',
    verdict: 'passed',
    policy: {
      gate: 'malware',
      blockingAlerts: 0,
      errorAlerts: 1,
      totalAlerts: 3,
      warnAlerts: 2,
    },
    ...overrides,
  }
}

test('exports expected receipt constants and builds valid artifact names', () => {
  assert.equal(NPM_SCAN_RECEIPT_ARTIFACT_PREFIX, 'npm-stage-scan-receipt')
  assert.equal(NPM_SCAN_RECEIPT_FILE, 'npm-stage-scan-receipt.json')
  assert.equal(npmScanReceiptArtifactName(42, 2), 'npm-stage-scan-receipt-42-2')

  for (const [runId, runAttempt] of [
    [0, 1],
    [-1, 1],
    [1.5, 1],
    [Number.NaN, 1],
    [1, 0],
    [1, -2],
    [1, 1.2],
  ] as const) {
    assert.throws(
      () => npmScanReceiptArtifactName(runId, runAttempt),
      /npm scan receipt artifact identity is invalid\./,
    )
  }
})

test('parseNpmPublishSourceEvidence parses committed, resumed, and prepared logs', () => {
  assert.deepEqual(
    parseNpmPublishSourceEvidence({
      logs: [
        '2026-01-01 [bump] committed deadbeef1234 for v1.2.3 via the release App.',
        '2026-01-01 [bump] committed deadbeef1234 for v1.2.3 via the release App.',
      ].join('\n'),
    }),
    { __proto__: null, kind: 'committed', prefix: 'deadbeef1234' },
  )

  assert.deepEqual(
    parseNpmPublishSourceEvidence({
      logs: '[bump] resuming reserved 1.2.3 from cafe0123.',
    }),
    { __proto__: null, kind: 'resumed', prefix: 'cafe0123' },
  )

  assert.deepEqual(
    parseNpmPublishSourceEvidence({
      logs: [
        'Bump already applied: releasing prepared version 1.2.3.',
        '[release-branch] opened npm-publish-v1.2.3 at feedface.',
      ].join('\n'),
    }),
    { kind: 'prepared', prefix: 'feedface' },
  )

  assert.deepEqual(
    parseNpmPublishSourceEvidence({
      logs: [
        'Bump already applied: releasing prepared version 2.0.0.',
        '[release-branch] opened npm-publish-v1.9.9 at 1234567.',
        '[release-branch] opened npm-publish-v2.0.0 at 89abcdef.',
      ].join('\n'),
      version: '2.0.0',
    }),
    { kind: 'prepared', prefix: '89abcdef' },
  )
})

test('parseNpmPublishSourceEvidence rejects ambiguous, conflicting, or missing evidence', () => {
  const errorRe =
    /Publish logs do not contain one unique reserved source commit\./

  for (const config of [
    { logs: '' },
    {
      logs: [
        '[bump] committed abcdef1 x via the release App.',
        '[bump] committed 1234567 y via the release App.',
      ].join('\n'),
    },
    {
      logs: [
        '[bump] committed abcdef1 x via the release App.',
        '[bump] resuming reserved 1.0.0 from abcdef1.',
      ].join('\n'),
    },
    {
      logs: [
        '[bump] committed abcdef1 x via the release App.',
        'Bump already applied: releasing prepared version 1.0.0.',
      ].join('\n'),
    },
    {
      logs: [
        'Bump already applied: releasing prepared version 1.0.0.',
        'Bump already applied: releasing prepared version 1.0.0.',
        '[release-branch] opened npm-publish-v1.0.0 at abcdef1.',
      ].join('\n'),
    },
    {
      logs: [
        'Bump already applied: releasing prepared version 1.0.0.',
        '[release-branch] opened npm-publish-v1.0.0 at abcdef1.',
      ].join('\n'),
      version: '1.0.1',
    },
    {
      logs: 'Bump already applied: releasing prepared version 1.0.0.',
    },
    {
      logs: [
        'Bump already applied: releasing prepared version 1.0.0.',
        '[release-branch] opened npm-publish-v1.0.0 at abcdef1.',
        '[release-branch] opened npm-publish-v1.0.0 at 1234567.',
      ].join('\n'),
    },
  ]) {
    assert.throws(() => parseNpmPublishSourceEvidence(config), errorRe)
  }
})

test('verifyNpmPreparedSourceBinding checks 40-hex SHA and exact runHead equality', () => {
  verifyNpmPreparedSourceBinding({ runHead: SOURCE_SHA, sourceSha: SOURCE_SHA })

  assert.throws(
    () =>
      verifyNpmPreparedSourceBinding({
        runHead: 'short',
        sourceSha: 'short',
      }),
    /Prepared release source does not match the publish workflow head\./,
  )
  assert.throws(
    () =>
      verifyNpmPreparedSourceBinding({
        runHead: RUN_HEAD,
        sourceSha: SOURCE_SHA,
      }),
    /Prepared release source does not match the publish workflow head\./,
  )
})

test('verifyNpmScanSourceBinding accepts prepared, exact runHead, resumed reserved-source, and fetched bump child', () => {
  verifyNpmScanSourceBinding({
    sourceSha: SOURCE_SHA,
    runHead: SOURCE_SHA,
    parents: [],
    version: '1.2.3',
    logs: [
      'Bump already applied: releasing prepared version 1.2.3.',
      `[release-branch] opened npm-publish-v1.2.3 at ${SOURCE_SHA.slice(0, 10)}.`,
    ].join('\n'),
  })

  verifyNpmScanSourceBinding({
    sourceSha: RUN_HEAD,
    runHead: RUN_HEAD,
    parents: [],
    logs: `[bump] committed ${RUN_HEAD.slice(0, 8)} bump via the release App.`,
  })

  verifyNpmScanSourceBinding({
    sourceSha: SOURCE_SHA,
    runHead: RUN_HEAD,
    parents: [],
    logs: [
      `[bump] resuming reserved 1.2.3 from ${SOURCE_SHA.slice(0, 8)}.`,
      `[reserved-source] ${SOURCE_SHA}`,
    ].join('\r\n'),
  })

  verifyNpmScanSourceBinding({
    sourceSha: SOURCE_SHA,
    runHead: RUN_HEAD,
    parents: [RUN_HEAD],
    logs: [
      `[bump] committed ${SOURCE_SHA.slice(0, 12)} bump via the release App.`,
      ` * branch ${SOURCE_SHA} -> FETCH_HEAD`,
    ].join('\n'),
  })
})

test('verifyNpmScanSourceBinding rejects malformed SHAs, prefix mismatches, and unbound sources', () => {
  assert.throws(
    () =>
      verifyNpmScanSourceBinding({
        sourceSha: 'bad',
        runHead: RUN_HEAD,
        parents: [],
        logs: `[bump] committed ${SOURCE_SHA.slice(0, 8)} x via the release App.`,
      }),
    /Scan source has no unique release receipt in the original publish run\./,
  )

  assert.throws(
    () =>
      verifyNpmScanSourceBinding({
        sourceSha: SOURCE_SHA,
        runHead: 'bad',
        parents: [],
        logs: `[bump] committed ${SOURCE_SHA.slice(0, 8)} x via the release App.`,
      }),
    /Scan source has no unique release receipt in the original publish run\./,
  )

  assert.throws(
    () =>
      verifyNpmScanSourceBinding({
        sourceSha: SOURCE_SHA,
        runHead: RUN_HEAD,
        parents: [],
        logs: `[bump] committed ${'d'.repeat(8)} x via the release App.`,
      }),
    /Scan source has no unique release receipt in the original publish run\./,
  )

  assert.throws(
    () =>
      verifyNpmScanSourceBinding({
        sourceSha: SOURCE_SHA,
        runHead: RUN_HEAD,
        parents: [],
        logs: [
          'Bump already applied: releasing prepared version 1.2.3.',
          `[release-branch] opened npm-publish-v1.2.3 at ${SOURCE_SHA.slice(0, 8)}.`,
        ].join('\n'),
      }),
    /Prepared release source does not match the publish workflow head\./,
  )

  assert.throws(
    () =>
      verifyNpmScanSourceBinding({
        sourceSha: SOURCE_SHA,
        runHead: RUN_HEAD,
        parents: [RUN_HEAD],
        logs: `[bump] resuming reserved 1.2.3 from ${SOURCE_SHA.slice(0, 8)}.`,
      }),
    /Scan source is neither the reserved source nor a fetched bump child of the original run\./,
  )

  assert.throws(
    () =>
      verifyNpmScanSourceBinding({
        sourceSha: SOURCE_SHA,
        runHead: RUN_HEAD,
        parents: [RUN_HEAD, 'd'.repeat(40)],
        logs: [
          `[bump] committed ${SOURCE_SHA.slice(0, 8)} x via the release App.`,
          ` * branch ${SOURCE_SHA} -> FETCH_HEAD`,
        ].join('\n'),
      }),
    /Scan source is neither the reserved source nor a fetched bump child of the original run\./,
  )

  assert.throws(
    () =>
      verifyNpmScanSourceBinding({
        sourceSha: SOURCE_SHA,
        runHead: RUN_HEAD,
        parents: [RUN_HEAD],
        logs: `[bump] committed ${SOURCE_SHA.slice(0, 8)} x via the release App.`,
      }),
    /Scan source is neither the reserved source nor a fetched bump child of the original run\./,
  )
})

test('hasPassingNpmScanPolicyCounts enforces malware gate and integer alert bounds', () => {
  assert.equal(
    hasPassingNpmScanPolicyCounts({
      gate: 'malware',
      blockingAlerts: 0,
      errorAlerts: 0,
      warnAlerts: 0,
      totalAlerts: 0,
    }),
    true,
  )
  assert.equal(
    hasPassingNpmScanPolicyCounts({
      gate: 'malware',
      blockingAlerts: 0,
      errorAlerts: 1,
      warnAlerts: 2,
      totalAlerts: 3,
    }),
    true,
  )

  for (const bad of [
    null,
    [],
    'invalid',
    {
      gate: 'license',
      blockingAlerts: 0,
      errorAlerts: 0,
      warnAlerts: 0,
      totalAlerts: 0,
    },
    {
      gate: 'malware',
      blockingAlerts: 1,
      errorAlerts: 0,
      warnAlerts: 0,
      totalAlerts: 0,
    },
    {
      gate: 'malware',
      blockingAlerts: 0,
      errorAlerts: -1,
      warnAlerts: 0,
      totalAlerts: 0,
    },
    {
      gate: 'malware',
      blockingAlerts: 0,
      errorAlerts: 0,
      warnAlerts: 1.5,
      totalAlerts: 2,
    },
    {
      gate: 'malware',
      blockingAlerts: 0,
      errorAlerts: 2,
      warnAlerts: 0,
      totalAlerts: 1,
    },
    {
      gate: 'malware',
      blockingAlerts: 0,
      errorAlerts: 1,
      warnAlerts: 2,
      totalAlerts: 2,
    },
  ]) {
    assert.equal(hasPassingNpmScanPolicyCounts(bad), false)
  }
})

test('parseNpmRemoteScanReceipt validates every receipt field and policy', () => {
  const valid = makeReceipt()
  assert.deepEqual(parseNpmRemoteScanReceipt(valid), valid)

  assert.throws(
    () => parseNpmRemoteScanReceipt(null),
    /Remote npm scan receipt is malformed or non-passing\./,
  )

  for (const overrides of [
    { schemaVersion: 1 },
    { repository: 123 },
    { workflow: 'other.yml' },
    { runId: 0 },
    { runAttempt: 0 },
    { sourceSha: 'bad' },
    { publishRunId: -1 },
    { packageName: '' },
    { packageVersion: '' },
    { stageId: 'not-a-uuid' },
    { stageSha1: 'bad' },
    { scanId: '' },
    { verdict: 'failed' },
    {
      policy: {
        gate: 'malware',
        blockingAlerts: 1,
        errorAlerts: 0,
        totalAlerts: 1,
        warnAlerts: 0,
      },
    },
  ]) {
    assert.throws(
      () => parseNpmRemoteScanReceipt(makeReceipt(overrides)),
      /Remote npm scan receipt is malformed or non-passing\./,
    )
  }
})
