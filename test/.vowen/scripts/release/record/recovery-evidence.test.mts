import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'

import {
  isLedgerRecoveryHistoryResult,
  LEDGER_RECOVERY_MAX_AGE_MS,
  ledgerRecoveryObject,
  ledgerRecoveryPolicy,
  ledgerRecoveryTimestamp,
  LEGACY_LEDGER_PACK,
  LEGACY_LEDGER_SOURCE_SHA256,
  validateLedgerRecoveryAttempt,
  validateLedgerRecoveryEvaluations,
  validateLedgerRecoveryEvidence,
  validateLedgerRecoveryHistory,
  validateLedgerRecoveryHistoryRow,
  validateLedgerRecoveryLog,
  validateLedgerRecoveryTrace,
  validateLedgerRecoveryVersion,
} from '../../../../../.vowen/scripts/release/record/recovery-evidence.mts'
import type { LedgerRecoveryEvidenceConfig } from '../../../../../.vowen/scripts/release/record/recovery-evidence.mts'

const REPOSITORY = 'Vowen/vowen'
const REPOSITORY_ID = 101
const RULESET_ID = 202
const VERSION_ID = 303
const FAILED_SUITE_ID = 404
const ACTOR_ID = 505
const CREATED_AT = '2026-04-01T00:00:00Z'
const UPDATED_AT = '2026-04-01T00:00:05Z'
const PUSHED_AT = '2026-04-01T00:00:10Z'
const NOW = Date.parse('2026-04-01T01:00:00Z')
const ZERO_SHA = '0'.repeat(40)
const FAILED_SHA = 'a'.repeat(40)
const OTHER_SHA = 'b'.repeat(40)
const LOG_SHA256 = 'c'.repeat(64)

function makeValidLog(
  repository = REPOSITORY,
  lineEnding: '\n' | '\r\n' = '\n',
): string {
  const payload = JSON.stringify({
    ok: false,
    exitCode: 1,
    error: `Release record API refused POST repos/${repository}/git/refs (HTTP 422). No registry mutation is authorized; reconcile the record and retry.`,
  })
  return [
    '$ node .vowen/scripts/npm/publish/run.mts --json',
    'remote npm publish — dist-tag latest',
    'gh: Not Found (HTTP 404)',
    'gh: Not Found (HTTP 404)',
    'gh: Reference update failed (HTTP 422)',
    'gh: Not Found (HTTP 404)',
    payload,
    '[ELIFECYCLE] Command failed with exit code 1.',
  ].join(lineEnding)
}

function makeRuleset(overrides: Record<string, unknown> = {}) {
  return {
    id: RULESET_ID,
    name: 'vowen-release-ledger',
    target: 'branch',
    source_type: 'Repository',
    source: REPOSITORY,
    enforcement: 'active',
    conditions: {
      ref_name: {
        include: ['refs/heads/vowen-release-ledger'],
        exclude: [],
      },
    },
    bypass_actors: [],
    rules: [
      { type: 'required_linear_history' },
      { type: 'deletion' },
      { type: 'non_fast_forward' },
    ],
    created_at: CREATED_AT,
    updated_at: UPDATED_AT,
    ...overrides,
  }
}

function makeVersion(overrides: Record<string, unknown> = {}) {
  return {
    version_id: VERSION_ID,
    updated_at: UPDATED_AT,
    actor: { id: ACTOR_ID, type: 'User' },
    state: makeRuleset(),
    ...overrides,
  }
}

function makeSuite(overrides: Record<string, unknown> = {}) {
  return {
    id: FAILED_SUITE_ID,
    repository_id: REPOSITORY_ID,
    ref: 'refs/heads/vowen-release-ledger',
    result: 'fail',
    before_sha: ZERO_SHA,
    after_sha: FAILED_SHA,
    pushed_at: PUSHED_AT,
    actor_id: ACTOR_ID,
    rule_evaluations: [
      { rule_type: 'required_signatures', result: 'pass' },
      {
        rule_type: 'required_linear_history',
        result: 'fail',
        enforcement: 'active',
        rule_source: { id: RULESET_ID },
      },
    ],
    ...overrides,
  }
}

function makeEvidenceConfig(
  overrides: Partial<LedgerRecoveryEvidenceConfig> = {},
): LedgerRecoveryEvidenceConfig {
  const version = makeVersion()
  const suite = makeSuite()
  return {
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    rulesetId: RULESET_ID,
    failedSuiteId: FAILED_SUITE_ID,
    ruleset: makeRuleset(),
    versions: [
      {
        version_id: version.version_id,
        updated_at: version.updated_at,
        actor: version.actor,
      },
    ],
    version,
    suites: [suite],
    failedSuite: suite,
    now: NOW,
    logSha256: LOG_SHA256,
    ...overrides,
  }
}

test('ledgerRecoveryObject validates plain objects', () => {
  const obj = { ok: true }
  assert.equal(ledgerRecoveryObject(obj), obj)
  for (const invalid of [null, undefined, 'str', 42, [], new Date()]) {
    assert.throws(
      () => ledgerRecoveryObject(invalid),
      /Release ledger recovery evidence is not an object\./,
    )
  }
})

test('ledgerRecoveryTimestamp parses valid UTC timestamps and rejects invalid ones', () => {
  assert.equal(ledgerRecoveryTimestamp(CREATED_AT), Date.parse(CREATED_AT))
  assert.equal(
    ledgerRecoveryTimestamp('2026-04-01T02:00:00+02:00'),
    Date.parse('2026-04-01T00:00:00Z'),
  )
  for (const invalid of [123, null, '', 'not-a-timestamp', '2026-04-01']) {
    assert.throws(
      () => ledgerRecoveryTimestamp(invalid),
      /Release ledger recovery timestamp is invalid\./,
    )
  }
})

test('ledgerRecoveryPolicy validates exact append-only protection policy', () => {
  const normalized = ledgerRecoveryPolicy(makeRuleset(), REPOSITORY)
  assert.deepEqual(normalized, {
    name: 'vowen-release-ledger',
    target: 'branch',
    source_type: 'Repository',
    source: REPOSITORY,
    enforcement: 'active',
    conditions: {
      ref_name: {
        include: ['refs/heads/vowen-release-ledger'],
        exclude: [],
      },
    },
    bypass_actors: [],
    rules: ['deletion', 'non_fast_forward', 'required_linear_history'],
  })

  assert.throws(
    () =>
      ledgerRecoveryPolicy(
        makeRuleset({ enforcement: 'evaluate' }),
        REPOSITORY,
      ),
    /protection does not match its initial policy\./,
  )
  assert.throws(
    () => ledgerRecoveryPolicy(makeRuleset({ rules: 'not-array' }), REPOSITORY),
    /requires the exact append-only policy\./,
  )
  assert.throws(
    () =>
      ledgerRecoveryPolicy(
        makeRuleset({ rules: [{ type: 'deletion' }] }),
        REPOSITORY,
      ),
    /requires the exact append-only policy\./,
  )
  assert.throws(
    () =>
      ledgerRecoveryPolicy(
        makeRuleset({
          rules: [
            { type: 'deletion', extra: true },
            { type: 'non_fast_forward' },
            { type: 'required_linear_history' },
          ],
        }),
        REPOSITORY,
      ),
    /rule is invalid\./,
  )
  assert.throws(
    () =>
      ledgerRecoveryPolicy(
        makeRuleset({
          rules: [
            { type: 123 },
            { type: 'non_fast_forward' },
            { type: 'required_linear_history' },
          ],
        }),
        REPOSITORY,
      ),
    /rule is invalid\./,
  )
  assert.throws(
    () =>
      ledgerRecoveryPolicy(
        makeRuleset({
          rules: [
            { type: 'deletion' },
            { type: 'non_fast_forward' },
            { type: 'pull_request' },
          ],
        }),
        REPOSITORY,
      ),
    /requires the exact append-only policy\./,
  )
})

test('validateLedgerRecoveryLog and validateLedgerRecoveryTrace validate source and log', () => {
  const log = makeValidLog()
  const expectedLogSha = crypto.createHash('sha256').update(log).digest('hex')
  assert.equal(
    validateLedgerRecoveryTrace(REPOSITORY, LEGACY_LEDGER_SOURCE_SHA256, log),
    expectedLogSha,
  )

  const crlfLog = `${makeValidLog(REPOSITORY, '\r\n')}\r\n`
  const expectedCrlfSha = crypto
    .createHash('sha256')
    .update(crlfLog)
    .digest('hex')
  assert.equal(
    validateLedgerRecoveryTrace(
      REPOSITORY,
      LEGACY_LEDGER_SOURCE_SHA256,
      crlfLog,
    ),
    expectedCrlfSha,
  )

  assert.throws(
    () => validateLedgerRecoveryLog(REPOSITORY, 'wrong-source', log),
    /source does not match the reviewed published implementation\./,
  )

  assert.throws(
    () =>
      validateLedgerRecoveryTrace(
        REPOSITORY,
        LEGACY_LEDGER_SOURCE_SHA256,
        'too\nfew\nlines',
      ),
    /log does not identify the reviewed failed setup path\./,
  )
  assert.throws(
    () =>
      validateLedgerRecoveryTrace(
        REPOSITORY,
        LEGACY_LEDGER_SOURCE_SHA256,
        log.replace('gh: Not Found (HTTP 404)', 'gh: Other'),
      ),
    /log does not identify the reviewed failed setup path\./,
  )

  assert.throws(
    () =>
      validateLedgerRecoveryTrace(
        REPOSITORY,
        LEGACY_LEDGER_SOURCE_SHA256,
        log.replace('"ok":false', '"ok":true'),
      ),
    /log does not match this repository and failure\./,
  )
  assert.throws(
    () =>
      validateLedgerRecoveryTrace(
        REPOSITORY,
        LEGACY_LEDGER_SOURCE_SHA256,
        log.replace('"exitCode":1', '"exitCode":2'),
      ),
    /log does not match this repository and failure\./,
  )
  assert.throws(
    () =>
      validateLedgerRecoveryTrace(
        REPOSITORY,
        LEGACY_LEDGER_SOURCE_SHA256,
        makeValidLog('other/repo').replace('other/repo', 'wrong/repo'),
      ),
    /log does not match this repository and failure\./,
  )
  assert.throws(
    () =>
      validateLedgerRecoveryTrace(
        REPOSITORY,
        LEGACY_LEDGER_SOURCE_SHA256,
        log.replace('exit code 1.', 'exit code 2.'),
      ),
    /log does not match this repository and failure\./,
  )
})

test('validateLedgerRecoveryEvidence succeeds for valid evidence and rejects invalid identity/lifetime', () => {
  const evidence = validateLedgerRecoveryEvidence(makeEvidenceConfig())
  assert.deepEqual(evidence, {
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    rulesetId: RULESET_ID,
    rulesetVersionId: VERSION_ID,
    failedSuiteId: FAILED_SUITE_ID,
    failedSha: FAILED_SHA,
    failedAt: PUSHED_AT,
    rulesetCreatedAt: CREATED_AT,
    sourceSha256: LEGACY_LEDGER_SOURCE_SHA256,
    sourcePack: LEGACY_LEDGER_PACK,
    logSha256: LOG_SHA256,
  })

  for (const bad of [
    { repositoryId: 0 },
    { rulesetId: -1 },
    { failedSuiteId: 1.5 },
    { now: Number.NaN },
    { logSha256: 'not-sha256' },
  ]) {
    assert.throws(
      () => validateLedgerRecoveryEvidence(makeEvidenceConfig(bad)),
      /identity is invalid\./,
    )
  }

  for (const bad of [
    { ruleset: makeRuleset({ id: 999 }) },
    { now: Date.parse(CREATED_AT) - 1 },
    { now: Date.parse(CREATED_AT) + LEDGER_RECOVERY_MAX_AGE_MS + 1 },
    { versions: [] },
  ]) {
    assert.throws(
      () => validateLedgerRecoveryEvidence(makeEvidenceConfig(bad)),
      /cannot establish a single recent protection lifetime\./,
    )
  }
})

test('validateLedgerRecoveryVersion detects version mismatches and state drift', () => {
  const config = makeEvidenceConfig()
  const rule = makeRuleset()
  assert.equal(validateLedgerRecoveryVersion(config, rule), config.version)

  for (const versionOverrides of [
    { version_id: 0 },
    { version_id: '303' },
    { version_id: 999 },
    { updated_at: '2026-04-01T00:00:06Z' },
    { actor: { id: 999, type: 'User' } },
  ]) {
    assert.throws(
      () =>
        validateLedgerRecoveryVersion(
          makeEvidenceConfig({ version: makeVersion(versionOverrides) }),
          rule,
        ),
      /protection history is inconsistent\./,
    )
  }

  assert.throws(
    () =>
      validateLedgerRecoveryVersion(
        makeEvidenceConfig({
          version: makeVersion({ state: makeRuleset({ id: 999 }) }),
        }),
        rule,
      ),
    /protection changed after creation\./,
  )
})

test('validateLedgerRecoveryAttempt validates timing and actor bounds', () => {
  const config = makeEvidenceConfig()
  const rule = makeRuleset()
  const version = makeVersion()
  const suite = makeSuite()
  const created = Date.parse(CREATED_AT)
  validateLedgerRecoveryAttempt(config, rule, version, suite, created)

  const cases: Array<{
    config?: Partial<LedgerRecoveryEvidenceConfig>
    rule?: Record<string, unknown>
    version?: Record<string, unknown>
    suite?: Record<string, unknown>
  }> = [
    { suite: { pushed_at: '2026-03-31T23:59:59Z' } },
    { suite: { pushed_at: '2026-04-01T00:01:01Z' } },
    { config: { now: Date.parse(PUSHED_AT) - 1 } },
    { version: { updated_at: '2026-03-31T23:59:59Z' } },
    { version: { updated_at: '2026-04-01T00:00:11Z' } },
    { rule: { updated_at: '2026-03-31T23:59:59Z' } },
    { rule: { updated_at: '2026-04-01T00:00:11Z' } },
    { version: { actor: { id: ACTOR_ID, type: 'Bot' } } },
    { suite: { actor_id: 999 } },
    { suite: { id: 999 } },
  ]
  for (const item of cases) {
    assert.throws(
      () =>
        validateLedgerRecoveryAttempt(
          makeEvidenceConfig(item.config),
          makeRuleset(item.rule),
          makeVersion(item.version),
          makeSuite(item.suite),
          created,
        ),
      /does not identify the initial failed creation\./,
    )
  }
})

test('isLedgerRecoveryHistoryResult and history validators enforce suite integrity', () => {
  assert.equal(
    isLedgerRecoveryHistoryResult({ result: 'fail' }, undefined),
    true,
  )
  assert.equal(
    isLedgerRecoveryHistoryResult(
      { result: 'pass', after_sha: OTHER_SHA },
      OTHER_SHA,
    ),
    true,
  )
  assert.equal(
    isLedgerRecoveryHistoryResult(
      { result: 'pass', after_sha: OTHER_SHA },
      FAILED_SHA,
    ),
    false,
  )
  assert.equal(
    isLedgerRecoveryHistoryResult({ result: 'skip' }, undefined),
    false,
  )

  const created = Date.parse(CREATED_AT)
  const config = makeEvidenceConfig({
    successfulRecoverySha: OTHER_SHA,
    suites: [
      makeSuite(),
      makeSuite({
        id: 405,
        result: 'pass',
        after_sha: OTHER_SHA,
        pushed_at: '2026-04-01T00:10:00Z',
      }),
    ],
  })
  validateLedgerRecoveryHistory(config, makeSuite(), created)

  assert.throws(
    () =>
      validateLedgerRecoveryHistory(
        makeEvidenceConfig({ suites: [] }),
        makeSuite(),
        created,
      ),
    /failed suite is absent or differs from its history\./,
  )
  assert.throws(
    () =>
      validateLedgerRecoveryHistory(
        makeEvidenceConfig({
          suites: [makeSuite({ after_sha: OTHER_SHA })],
        }),
        makeSuite(),
        created,
      ),
    /failed suite is absent or differs from its history\./,
  )

  const badRows: Array<Record<string, unknown>> = [
    { id: '404' },
    { id: 1.5 },
    { id: 0 },
    { repository_id: 999 },
    { ref: 'refs/heads/main' },
    { result: 'pass' },
    { before_sha: FAILED_SHA },
    { pushed_at: '2026-03-31T23:59:59Z' },
    { pushed_at: '2026-04-01T02:00:00Z' },
    { after_sha: 123 },
    { after_sha: 'not-sha1' },
    { after_sha: ZERO_SHA },
  ]
  for (const overrides of badRows) {
    assert.throws(
      () =>
        validateLedgerRecoveryHistoryRow(
          config,
          makeSuite(overrides),
          new Set(),
          created,
        ),
      /history includes an unknown or successful write\./,
    )
  }
  assert.throws(
    () =>
      validateLedgerRecoveryHistoryRow(
        config,
        makeSuite(),
        new Set([FAILED_SUITE_ID]),
        created,
      ),
    /history includes an unknown or successful write\./,
  )
})

test('validateLedgerRecoveryEvaluations enforces signed linear-history failure', () => {
  validateLedgerRecoveryEvaluations(makeSuite(), RULESET_ID)

  assert.throws(
    () =>
      validateLedgerRecoveryEvaluations(
        makeSuite({ rule_evaluations: 'bad' }),
        RULESET_ID,
      ),
    /rule evaluations are missing\./,
  )

  for (const evaluations of [
    [
      { rule_type: 'required_signatures', result: 'pass' },
      {
        rule_type: 'required_linear_history',
        result: 'fail',
        enforcement: 'active',
        rule_source: { id: RULESET_ID },
      },
      {
        rule_type: 'required_linear_history',
        result: 'fail',
        enforcement: 'active',
        rule_source: { id: RULESET_ID },
      },
    ],
    [
      { rule_type: 'required_signatures', result: 'pass' },
      {
        rule_type: 'deletion',
        result: 'fail',
        enforcement: 'active',
        rule_source: { id: RULESET_ID },
      },
    ],
    [
      { rule_type: 'required_signatures', result: 'pass' },
      {
        rule_type: 'required_linear_history',
        result: 'fail',
        enforcement: 'active',
        rule_source: { id: 999 },
      },
    ],
    [
      { rule_type: 'required_signatures', result: 'pass' },
      {
        rule_type: 'required_linear_history',
        result: 'fail',
        enforcement: 'evaluate',
        rule_source: { id: RULESET_ID },
      },
    ],
  ]) {
    assert.throws(
      () =>
        validateLedgerRecoveryEvaluations(
          makeSuite({ rule_evaluations: evaluations }),
          RULESET_ID,
        ),
      /failed for an unrelated rule\./,
    )
  }

  assert.throws(
    () =>
      validateLedgerRecoveryEvaluations(
        makeSuite({
          rule_evaluations: [
            { rule_type: 'required_signatures', result: 'skip' },
          ],
        }),
        RULESET_ID,
      ),
    /rule result is unknown\./,
  )

  for (const evaluations of [
    [{ rule_type: 'required_signatures', result: 'pass' }],
    [
      {
        rule_type: 'required_linear_history',
        result: 'fail',
        enforcement: 'active',
        rule_source: { id: RULESET_ID },
      },
    ],
  ]) {
    assert.throws(
      () =>
        validateLedgerRecoveryEvaluations(
          makeSuite({ rule_evaluations: evaluations }),
          RULESET_ID,
        ),
      /lacks the expected signed creation failure\./,
    )
  }
})
