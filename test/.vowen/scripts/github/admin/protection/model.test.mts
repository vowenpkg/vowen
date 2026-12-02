import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AUDIT_EXEMPTION_PROPERTY,
  TEMPORARY_CUSTOMER_PROPERTY,
  UNSET_GITHUB_CUSTOM_PROPERTY,
  adminProtectionChanges,
  buildProtectionRestorationPlan,
  isExpectedProtectionBaseline,
  protectionRestorationConflictMessage,
  sameProtectionValues,
  shouldEnableReviewExemption,
  snapshotProtectionValues,
} from '../../../../../../.vowen/scripts/github/admin/protection/model.mts'
import type { AdminPushRecoveryRecord } from '../../../../../../.vowen/scripts/state/db.mts'

function makePushRecord(
  overrides: Partial<
    Extract<AdminPushRecoveryRecord, { kind?: 'push' | undefined }>
  > = {},
): AdminPushRecoveryRecord {
  return {
    auditFallbackUsed: false,
    branch: 'main',
    changedProperties: [],
    expectedRemoteSha: 'a'.repeat(40),
    host: 'github.com',
    kind: 'push',
    operationId: 'op-1',
    originalProperties: {},
    owner: 'acme',
    phase: 'restoring',
    pushStarted: false,
    repo: 'widget',
    sourceSha: 'b'.repeat(40),
    version: 1,
    visibility: 'public',
    ...overrides,
  }
}

test('admin protection property constants match GitHub custom property names', () => {
  assert.equal(UNSET_GITHUB_CUSTOM_PROPERTY, null)
  assert.equal(
    TEMPORARY_CUSTOMER_PROPERTY,
    'temporarily-doesnt-touch-customers',
  )
  assert.equal(AUDIT_EXEMPTION_PROPERTY, 'disable-github-actions-security')
})

test('adminProtectionChanges selects review and audit exemptions based on options and properties', () => {
  assert.deepEqual(adminProtectionChanges({}), [])
  assert.deepEqual(
    adminProtectionChanges({ [AUDIT_EXEMPTION_PROPERTY]: 'true' }),
    [],
  )
  assert.deepEqual(
    adminProtectionChanges({ [AUDIT_EXEMPTION_PROPERTY]: 'false' }),
    [AUDIT_EXEMPTION_PROPERTY],
  )
  assert.deepEqual(
    adminProtectionChanges(
      { [AUDIT_EXEMPTION_PROPERTY]: 'false' },
      { needsAudit: false, needsReview: true },
    ),
    [TEMPORARY_CUSTOMER_PROPERTY],
  )
  assert.deepEqual(
    adminProtectionChanges(
      { [AUDIT_EXEMPTION_PROPERTY]: 'false' },
      { needsAudit: true, needsReview: true },
    ),
    [TEMPORARY_CUSTOMER_PROPERTY, AUDIT_EXEMPTION_PROPERTY],
  )
})

test('sameProtectionValues compares properties treating missing values as unset null', () => {
  assert.equal(sameProtectionValues({}, {}, []), true)
  assert.equal(
    sameProtectionValues(
      { a: 'true', b: null },
      { a: 'true', b: null, c: null },
      ['a', 'b', 'c'],
    ),
    true,
  )
  assert.equal(
    sameProtectionValues({ a: 'false' }, { a: 'true' }, ['a']),
    false,
  )
  assert.equal(sameProtectionValues({}, { a: 'true' }, ['a']), false)
})

test('snapshotProtectionValues captures current values and normalizes missing keys to null', () => {
  assert.deepEqual(snapshotProtectionValues({ a: 'false' }, []), {})
  assert.deepEqual(
    snapshotProtectionValues({ a: 'false', b: null }, ['a', 'b', 'c']),
    { a: 'false', b: null, c: null },
  )
})

test('buildProtectionRestorationPlan separates unchanged values, restorable patches, and conflicts', () => {
  const emptyPlan = buildProtectionRestorationPlan({}, makePushRecord())
  assert.deepEqual(emptyPlan, { conflicts: [], patch: {} })

  const record = makePushRecord({
    changedProperties: [
      TEMPORARY_CUSTOMER_PROPERTY,
      AUDIT_EXEMPTION_PROPERTY,
      'extra-unset',
      'conflict-changed',
      'conflict-cleared',
    ],
    originalProperties: {
      [TEMPORARY_CUSTOMER_PROPERTY]: 'false',
      [AUDIT_EXEMPTION_PROPERTY]: null,
      'extra-unset': null,
      'conflict-changed': 'false',
      'conflict-cleared': 'false',
    },
  })

  const plan = buildProtectionRestorationPlan(
    {
      [TEMPORARY_CUSTOMER_PROPERTY]: 'true',
      [AUDIT_EXEMPTION_PROPERTY]: 'true',
      'conflict-changed': 'false',
      'conflict-cleared': 'other',
    },
    record,
  )
  assert.deepEqual(plan, {
    conflicts: ['conflict-cleared'],
    patch: {
      [TEMPORARY_CUSTOMER_PROPERTY]: 'false',
      [AUDIT_EXEMPTION_PROPERTY]: null,
    },
  })

  const nullConflictRecord = makePushRecord({
    changedProperties: [AUDIT_EXEMPTION_PROPERTY],
    originalProperties: { [AUDIT_EXEMPTION_PROPERTY]: 'false' },
  })
  assert.deepEqual(buildProtectionRestorationPlan({}, nullConflictRecord), {
    conflicts: [AUDIT_EXEMPTION_PROPERTY],
    patch: {},
  })
})

test('shouldEnableReviewExemption requires public visibility and customer-touching repo', () => {
  assert.equal(
    shouldEnableReviewExemption({
      properties: { 'doesnt-touch-customers': 'false' },
      visibility: 'public',
    }),
    true,
  )
  assert.equal(
    shouldEnableReviewExemption({
      properties: { 'doesnt-touch-customers': 'true' },
      visibility: 'public',
    }),
    false,
  )
  assert.equal(
    shouldEnableReviewExemption({
      properties: { 'doesnt-touch-customers': 'false' },
      visibility: 'private',
    }),
    false,
  )
  assert.equal(
    shouldEnableReviewExemption({
      properties: { 'doesnt-touch-customers': 'false' },
      visibility: 'internal',
    }),
    false,
  )
})

test('isExpectedProtectionBaseline validates required properties by visibility', () => {
  assert.equal(
    isExpectedProtectionBaseline({
      properties: {
        [AUDIT_EXEMPTION_PROPERTY]: 'false',
        'ce-projects': 'false',
        'doesnt-touch-customers': 'false',
        [TEMPORARY_CUSTOMER_PROPERTY]: 'false',
      },
      visibility: 'public',
    }),
    true,
  )
  assert.equal(
    isExpectedProtectionBaseline({
      properties: {
        [AUDIT_EXEMPTION_PROPERTY]: 'true',
        'ce-projects': 'false',
        'doesnt-touch-customers': 'true',
        [TEMPORARY_CUSTOMER_PROPERTY]: 'true',
      },
      visibility: 'private',
    }),
    true,
  )
  assert.equal(
    isExpectedProtectionBaseline({
      properties: {
        [AUDIT_EXEMPTION_PROPERTY]: 'true',
        'ce-projects': 'false',
        'doesnt-touch-customers': 'true',
        [TEMPORARY_CUSTOMER_PROPERTY]: 'true',
      },
      visibility: 'internal',
    }),
    true,
  )
  assert.equal(
    isExpectedProtectionBaseline({
      properties: {
        [AUDIT_EXEMPTION_PROPERTY]: null,
        'ce-projects': 'false',
        'doesnt-touch-customers': 'false',
        [TEMPORARY_CUSTOMER_PROPERTY]: 'false',
      },
      visibility: 'public',
    }),
    false,
  )
  assert.equal(
    isExpectedProtectionBaseline({
      properties: {
        [AUDIT_EXEMPTION_PROPERTY]: 'false',
        'ce-projects': 'true',
        'doesnt-touch-customers': 'false',
        [TEMPORARY_CUSTOMER_PROPERTY]: 'false',
      },
      visibility: 'public',
    }),
    false,
  )
  assert.equal(
    isExpectedProtectionBaseline({
      properties: {
        [AUDIT_EXEMPTION_PROPERTY]: 'false',
        'ce-projects': 'false',
        'doesnt-touch-customers': null,
        [TEMPORARY_CUSTOMER_PROPERTY]: 'false',
      },
      visibility: 'public',
    }),
    false,
  )
  assert.equal(
    isExpectedProtectionBaseline({
      properties: {
        [AUDIT_EXEMPTION_PROPERTY]: 'false',
        'ce-projects': 'false',
        'doesnt-touch-customers': 'false',
        [TEMPORARY_CUSTOMER_PROPERTY]: 'true',
      },
      visibility: 'public',
    }),
    false,
  )
})

test('protectionRestorationConflictMessage lists conflicting property names', () => {
  const message = protectionRestorationConflictMessage([
    TEMPORARY_CUSTOMER_PROPERTY,
    AUDIT_EXEMPTION_PROPERTY,
  ])
  assert.match(
    message,
    /temporarily-doesnt-touch-customers, disable-github-actions-security/,
  )
  assert.match(message, /remains pending/)
})
