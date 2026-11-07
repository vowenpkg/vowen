import crypto from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { RELEASE_RECORD_BRANCH } from './model.mts'
import { parseUtcTimestampInterval } from './initialization-timestamp.mts'

export const LEGACY_LEDGER_PACK = '0a7851608cadd9288b357438cd78125a51c79bc6'
export const LEGACY_LEDGER_SOURCE_SHA256 =
  '08e9cbc532b20188c651bc5d03eb68629df0ab18d1d36d7ea67a638e40f142b5'
export const LEDGER_RECOVERY_MAX_AGE_MS = 24 * 60 * 60 * 1000
// Require a complete lowercase hexadecimal SHA-256 digest.
export const LEDGER_RECOVERY_SHA256_RE = /^[a-f0-9]{64}$/u
// GitHub exposes these commit object IDs as lowercase SHA-1 values.
export const LEDGER_RECOVERY_SHA1_RE = /^[a-f0-9]{40}$/u

export interface LedgerRecoveryEvidence {
  repository: string
  repositoryId: number
  rulesetId: number
  rulesetVersionId: number
  failedSuiteId: number
  failedSha: string
  failedAt: string
  rulesetCreatedAt: string
  sourceSha256: string
  sourcePack: string
  logSha256: string
}

export function ledgerRecoveryObject(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new Error('Release ledger recovery evidence is not an object.')
  }
  return value
}

export function ledgerRecoveryTimestamp(value: unknown): number {
  if (typeof value !== 'string') {
    throw new Error('Release ledger recovery timestamp is invalid.')
  }
  const timestamp = parseUtcTimestampInterval(value)
  if (!timestamp) {
    throw new Error('Release ledger recovery timestamp is invalid.')
  }
  return timestamp.earliest
}

export function ledgerRecoveryPolicy(
  value: unknown,
  repository: string,
): unknown {
  const rule = ledgerRecoveryObject(value)
  const expected = {
    name: RELEASE_RECORD_BRANCH,
    target: 'branch',
    source_type: 'Repository',
    source: repository,
    enforcement: 'active',
    conditions: {
      ref_name: {
        include: [`refs/heads/${RELEASE_RECORD_BRANCH}`],
        exclude: [],
      },
    },
    bypass_actors: [],
  }
  for (const [key, wanted] of Object.entries(expected)) {
    if (!isDeepStrictEqual(rule[key], wanted)) {
      throw new Error(
        'Release ledger recovery protection does not match its initial policy.',
      )
    }
  }
  if (!Array.isArray(rule['rules']) || rule['rules'].length !== 3) {
    throw new Error(
      'Release ledger recovery requires the exact append-only policy.',
    )
  }
  const types = rule['rules']
    .map(item => {
      const entry = ledgerRecoveryObject(item)
      if (
        Object.keys(entry).length !== 1 ||
        typeof entry['type'] !== 'string'
      ) {
        throw new Error('Release ledger recovery rule is invalid.')
      }
      return entry['type']
    })
    .toSorted()
  if (
    !isDeepStrictEqual(types, [
      'deletion',
      'non_fast_forward',
      'required_linear_history',
    ])
  ) {
    throw new Error(
      'Release ledger recovery requires the exact append-only policy.',
    )
  }
  return { ...expected, rules: types }
}

export function validateLedgerRecoveryLog(
  repository: string,
  source: string,
  log: string,
): string {
  return validateLedgerRecoveryTrace(
    repository,
    crypto.createHash('sha256').update(source).digest('hex'),
    log,
  )
}

export function validateLedgerRecoveryTrace(
  repository: string,
  sourceSha256: string,
  log: string,
): string {
  if (sourceSha256 !== LEGACY_LEDGER_SOURCE_SHA256) {
    throw new Error(
      'Release ledger recovery source does not match the reviewed published implementation.',
    )
  }
  // Match LF and CRLF line endings in the preserved process output.
  const lines = log.replaceAll('\r\n', '\n').trimEnd().split(/\r?\n/u)
  const expected = [
    '$ node scripts/vowen/npm/publish/run.mts --json',
    'remote npm publish — dist-tag latest',
    'gh: Not Found (HTTP 404)',
    'gh: Not Found (HTTP 404)',
    'gh: Reference update failed (HTTP 422)',
    'gh: Not Found (HTTP 404)',
  ]
  if (
    lines.length !== 8 ||
    !expected.every((line, index) => line === lines[index])
  ) {
    throw new Error(
      'Release ledger recovery log does not identify the reviewed failed setup path.',
    )
  }
  const result = ledgerRecoveryObject(JSON.parse(lines[6]!))
  if (
    result['ok'] !== false ||
    result['exitCode'] !== 1 ||
    result['error'] !==
      `Release record API refused POST repos/${repository}/git/refs (HTTP 422). No registry mutation is authorized; reconcile the record and retry.` ||
    lines[7] !== '[ELIFECYCLE] Command failed with exit code 1.'
  ) {
    throw new Error(
      'Release ledger recovery log does not match this repository and failure.',
    )
  }
  return crypto.createHash('sha256').update(log).digest('hex')
}

export interface LedgerRecoveryEvidenceConfig {
  repository: string
  repositoryId: number
  rulesetId: number
  failedSuiteId: number
  ruleset: unknown
  versions: unknown[]
  version: unknown
  suites: unknown[]
  failedSuite: unknown
  now: number
  logSha256: string
  successfulRecoverySha?: string | undefined
}

export function validateLedgerRecoveryEvidence(
  config: LedgerRecoveryEvidenceConfig,
): LedgerRecoveryEvidence {
  const { repository, repositoryId, rulesetId, failedSuiteId, now } = config
  if (
    ![repositoryId, rulesetId, failedSuiteId].every(
      value => Number.isSafeInteger(value) && value > 0,
    ) ||
    !Number.isFinite(now) ||
    !LEDGER_RECOVERY_SHA256_RE.test(config.logSha256)
  ) {
    throw new Error('Release ledger recovery identity is invalid.')
  }
  const rule = ledgerRecoveryObject(config.ruleset)
  const created = ledgerRecoveryTimestamp(rule['created_at'])
  if (
    rule['id'] !== rulesetId ||
    created > now ||
    now - created > LEDGER_RECOVERY_MAX_AGE_MS ||
    config.versions.length !== 1
  ) {
    throw new Error(
      'Release ledger recovery cannot establish a single recent protection lifetime.',
    )
  }
  ledgerRecoveryPolicy(rule, repository)
  const version = validateLedgerRecoveryVersion(config, rule)
  const versionId = version['version_id']
  const suite = ledgerRecoveryObject(config.failedSuite)
  validateLedgerRecoveryAttempt(config, rule, version, suite, created)
  validateLedgerRecoveryHistory(config, suite, created)
  validateLedgerRecoveryEvaluations(suite, rulesetId)
  return {
    repository,
    repositoryId,
    rulesetId,
    rulesetVersionId: Number(versionId),
    failedSuiteId,
    failedSha: String(suite['after_sha']),
    failedAt: String(suite['pushed_at']),
    rulesetCreatedAt: String(rule['created_at']),
    sourceSha256: LEGACY_LEDGER_SOURCE_SHA256,
    sourcePack: LEGACY_LEDGER_PACK,
    logSha256: config.logSha256,
  }
}

export function validateLedgerRecoveryVersion(
  config: LedgerRecoveryEvidenceConfig,
  rule: Record<string, unknown>,
): Record<string, unknown> {
  const { repository, rulesetId } = config
  const version = ledgerRecoveryObject(config.version)
  const listedVersion = ledgerRecoveryObject(config.versions[0])
  const versionId = version['version_id']
  if (
    !Number.isSafeInteger(versionId) ||
    Number(versionId) < 1 ||
    versionId !== listedVersion['version_id'] ||
    version['updated_at'] !== listedVersion['updated_at'] ||
    !isDeepStrictEqual(version['actor'], listedVersion['actor'])
  ) {
    throw new Error(
      'Release ledger recovery protection history is inconsistent.',
    )
  }
  const state = ledgerRecoveryObject(version['state'])
  if (
    state['id'] !== rulesetId ||
    !isDeepStrictEqual(
      ledgerRecoveryPolicy(state, repository),
      ledgerRecoveryPolicy(rule, repository),
    )
  ) {
    throw new Error(
      'Release ledger recovery protection changed after creation.',
    )
  }
  return version
}

export function validateLedgerRecoveryAttempt(
  config: LedgerRecoveryEvidenceConfig,
  rule: Record<string, unknown>,
  version: Record<string, unknown>,
  suite: Record<string, unknown>,
  created: number,
): void {
  const { failedSuiteId, now } = config
  const failed = ledgerRecoveryTimestamp(suite['pushed_at'])
  const versionTime = ledgerRecoveryTimestamp(version['updated_at'])
  const updated = ledgerRecoveryTimestamp(rule['updated_at'])
  const actor = ledgerRecoveryObject(version['actor'])
  if (
    failed < created ||
    failed - created > 60_000 ||
    failed > now ||
    versionTime < created ||
    versionTime > failed ||
    updated < created ||
    updated > failed ||
    actor['type'] !== 'User' ||
    actor['id'] !== suite['actor_id'] ||
    suite['id'] !== failedSuiteId
  ) {
    throw new Error(
      'Release ledger recovery does not identify the initial failed creation.',
    )
  }
}

export function validateLedgerRecoveryHistory(
  config: LedgerRecoveryEvidenceConfig,
  suite: Record<string, unknown>,
  created: number,
): void {
  const { failedSuiteId } = config
  const ids = new Set<number>()
  let selected: Record<string, unknown> | undefined
  for (const raw of config.suites) {
    const item = ledgerRecoveryObject(raw)
    const id = item['id']
    const checkedId = validateLedgerRecoveryHistoryRow(
      config,
      item,
      ids,
      created,
    )
    ids.add(checkedId)
    if (id === failedSuiteId) {
      selected = item
    }
  }
  if (
    !selected ||
    !Object.entries(selected).every(([key, value]) =>
      isDeepStrictEqual(suite[key], value),
    )
  ) {
    throw new Error(
      'Release ledger recovery failed suite is absent or differs from its history.',
    )
  }
}

export function isLedgerRecoveryHistoryResult(
  item: Record<string, unknown>,
  successfulRecoverySha: string | undefined,
): boolean {
  return (
    item['result'] === 'fail' ||
    (item['result'] === 'pass' && item['after_sha'] === successfulRecoverySha)
  )
}

export function validateLedgerRecoveryHistoryRow(
  config: LedgerRecoveryEvidenceConfig,
  item: Record<string, unknown>,
  ids: Set<number>,
  created: number,
): number {
  const { repositoryId, now } = config
  const id = item['id']
  const pushed = ledgerRecoveryTimestamp(item['pushed_at'])
  if (
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    ids.has(id) ||
    item['repository_id'] !== repositoryId ||
    item['ref'] !== `refs/heads/${RELEASE_RECORD_BRANCH}` ||
    !isLedgerRecoveryHistoryResult(item, config.successfulRecoverySha) ||
    item['before_sha'] !== '0'.repeat(40) ||
    pushed < created ||
    pushed > now ||
    typeof item['after_sha'] !== 'string' ||
    !LEDGER_RECOVERY_SHA1_RE.test(item['after_sha']) ||
    item['after_sha'] === '0'.repeat(40)
  ) {
    throw new Error(
      'Release ledger recovery history includes an unknown or successful write.',
    )
  }
  return id
}

export function validateLedgerRecoveryEvaluations(
  suite: Record<string, unknown>,
  rulesetId: number,
): void {
  const evaluations = suite['rule_evaluations']
  if (!Array.isArray(evaluations)) {
    throw new Error('Release ledger recovery rule evaluations are missing.')
  }
  let signaturePassed = false
  let linearFailed = false
  for (const raw of evaluations) {
    const evaluation = ledgerRecoveryObject(raw)
    if (
      evaluation['rule_type'] === 'required_signatures' &&
      evaluation['result'] === 'pass'
    ) {
      signaturePassed = true
    }
    if (evaluation['result'] === 'fail') {
      const source = ledgerRecoveryObject(evaluation['rule_source'])
      if (
        linearFailed ||
        evaluation['rule_type'] !== 'required_linear_history' ||
        source['id'] !== rulesetId ||
        evaluation['enforcement'] !== 'active'
      ) {
        throw new Error('Release ledger recovery failed for an unrelated rule.')
      }
      linearFailed = true
    } else if (evaluation['result'] !== 'pass') {
      throw new Error('Release ledger recovery rule result is unknown.')
    }
  }
  if (!signaturePassed || !linearFailed) {
    throw new Error(
      'Release ledger recovery lacks the expected signed creation failure.',
    )
  }
}
