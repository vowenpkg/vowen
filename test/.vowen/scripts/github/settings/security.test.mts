import assert from 'node:assert/strict'
import test from 'node:test'

import {
  desiredSecuritySettings,
  evaluateSecuritySettings,
} from '../../../../../.vowen/scripts/github/settings/security.mts'

test('desiredSecuritySettings builds deduplicated payload for valid admin reviewers', () => {
  const payload = desiredSecuritySettings({
    adminReviewers: [
      { reviewer_type: 'ROLE', reviewer_id: 5 },
      { reviewer_type: 'ORG_ADMIN', reviewer_id: 12 },
      { reviewer_type: 'ROLE', reviewer_id: 5 },
      { reviewer_type: 'ENTERPRISE_ROLE', reviewer_id: 99 },
    ],
  })

  assert.deepEqual(payload, {
    __proto__: null,
    security_and_analysis: {
      __proto__: null,
      secret_scanning_delegated_alert_dismissal: {
        __proto__: null,
        status: 'disabled',
      },
      secret_scanning_delegated_bypass: {
        __proto__: null,
        status: 'enabled',
      },
      secret_scanning_delegated_bypass_options: {
        __proto__: null,
        reviewers: [
          {
            __proto__: null,
            reviewer_id: 5,
            reviewer_type: 'ROLE',
            mode: 'ALWAYS',
          },
          {
            __proto__: null,
            reviewer_id: 12,
            reviewer_type: 'ORG_ADMIN',
            mode: 'ALWAYS',
          },
          {
            __proto__: null,
            reviewer_id: 99,
            reviewer_type: 'ENTERPRISE_ROLE',
            mode: 'ALWAYS',
          },
        ],
      },
    },
  })
})

test('desiredSecuritySettings rejects empty or invalid reviewer lists', () => {
  assert.throws(
    () => desiredSecuritySettings({ adminReviewers: [] }),
    TypeError,
  )
  assert.throws(
    () =>
      desiredSecuritySettings({
        adminReviewers: [{ reviewer_type: 'ROLE', reviewer_id: 0 }],
      }),
    TypeError,
  )
  assert.throws(
    () =>
      desiredSecuritySettings({
        adminReviewers: [{ reviewer_type: 'ROLE', reviewer_id: 1.5 }],
      }),
    TypeError,
  )
  assert.throws(
    () =>
      desiredSecuritySettings({
        adminReviewers: [{ reviewer_type: 'TEAM' as 'ROLE', reviewer_id: 5 }],
      }),
    TypeError,
  )
  assert.throws(
    () =>
      desiredSecuritySettings({
        adminReviewers: [
          null as unknown as { reviewer_type: 'ROLE'; reviewer_id: number },
        ],
      }),
    TypeError,
  )
})

test('evaluateSecuritySettings passes for compliant repository settings', () => {
  const result = evaluateSecuritySettings({
    repository: {
      security_and_analysis: {
        secret_scanning_delegated_alert_dismissal: { status: 'disabled' },
        secret_scanning_delegated_bypass: { status: 'enabled' },
        secret_scanning_delegated_bypass_options: {
          reviewers: [
            { reviewer_type: 'ROLE', reviewer_id: 5, mode: 'ALWAYS' },
            { reviewer_type: 'ORG_ADMIN', reviewer_id: 12 },
          ],
        },
      },
    },
    adminReviewers: [
      { reviewer_type: 'ROLE', reviewer_id: 5 },
      { reviewer_type: 'ORG_ADMIN', reviewer_id: 12 },
    ],
  })

  assert.equal(result.status, 'pass')
  assert.deepEqual(result.findings, [])
})

test('evaluateSecuritySettings reports unknown when repository or security_and_analysis is missing', () => {
  const missingRepo = evaluateSecuritySettings({
    repository: undefined,
    adminReviewers: undefined,
  })
  assert.equal(missingRepo.status, 'unknown')
  assert.deepEqual(
    missingRepo.findings.map(finding => [finding.key, finding.status]),
    [
      ['dismissal', 'unknown'],
      ['bypass', 'unknown'],
      ['reviewers', 'unknown'],
    ],
  )

  const badSecurity = evaluateSecuritySettings({
    repository: { security_and_analysis: 'invalid' },
    adminReviewers: [{ reviewer_type: 'ROLE', reviewer_id: 5 }],
  })
  assert.equal(badSecurity.status, 'unknown')
  assert.equal(badSecurity.findings.length, 3)
})

test('evaluateSecuritySettings detects drift on dismissal, bypass, and empty reviewers', () => {
  const result = evaluateSecuritySettings({
    repository: {
      security_and_analysis: {
        secret_scanning_delegated_alert_dismissal: { status: 'enabled' },
        secret_scanning_delegated_bypass: { status: 'disabled' },
        secret_scanning_delegated_bypass_options: { reviewers: [] },
      },
    },
    adminReviewers: [{ reviewer_type: 'ROLE', reviewer_id: 5 }],
  })

  assert.equal(result.status, 'drift')
  assert.deepEqual(
    result.findings.map(finding => [finding.key, finding.status]),
    [
      ['dismissal', 'drift'],
      ['bypass', 'drift'],
      ['reviewers', 'drift'],
    ],
  )
})

test('evaluateSecuritySettings classifies reviewer identity, team, mode, and verification findings', () => {
  const result = evaluateSecuritySettings({
    repository: {
      security_and_analysis: {
        secret_scanning_delegated_alert_dismissal: { status: 'disabled' },
        secret_scanning_delegated_bypass: { status: 'enabled' },
        secret_scanning_delegated_bypass_options: {
          reviewers: [
            null,
            { reviewer_type: 'ROLE', reviewer_id: -1 },
            { reviewer_type: 42, reviewer_id: 5 },
            { reviewer_type: 'TEAM', reviewer_id: 10 },
            { reviewer_type: 'BUSINESS_TEAM', reviewer_id: 11 },
            { reviewer_type: 'ROLE', reviewer_id: 5, mode: 'EXEMPT' },
            { reviewer_type: 'ROLE', reviewer_id: 5, mode: 'CONDITIONAL' },
            { reviewer_type: 'ROLE', reviewer_id: 99, mode: 'ALWAYS' },
          ],
        },
      },
    },
    adminReviewers: [{ reviewer_type: 'ROLE', reviewer_id: 5 }],
  })

  assert.equal(result.status, 'drift')
  assert.deepEqual(
    result.findings.map(finding => [finding.status, finding.message]),
    [
      ['unknown', 'Bypass reviewer identity is malformed.'],
      ['unknown', 'Bypass reviewer identity is malformed.'],
      ['unknown', 'Bypass reviewer identity is malformed.'],
      [
        'drift',
        'Bypass reviewers include a team; only verified administrator roles are allowed.',
      ],
      [
        'drift',
        'Bypass reviewers include a team; only verified administrator roles are allowed.',
      ],
      ['drift', 'Bypass reviewer is exempt from review; expected ALWAYS.'],
      ['unknown', 'Bypass reviewer mode is unrecognized.'],
      [
        'unknown',
        'Bypass reviewer lacks verified administrator role evidence.',
      ],
    ],
  )
})

test('evaluateSecuritySettings reports unknown when adminReviewers evidence is missing or invalid', () => {
  const result = evaluateSecuritySettings({
    repository: {
      security_and_analysis: {
        secret_scanning_delegated_alert_dismissal: { status: 'disabled' },
        secret_scanning_delegated_bypass: { status: 'enabled' },
        secret_scanning_delegated_bypass_options: {
          reviewers: [
            { reviewer_type: 'ROLE', reviewer_id: 5, mode: 'ALWAYS' },
          ],
        },
      },
    },
    adminReviewers: undefined,
  })

  assert.equal(result.status, 'unknown')
  assert.equal(result.findings.length, 1)
  assert.equal(
    result.findings[0]?.message,
    'Bypass reviewer lacks verified administrator role evidence.',
  )
})
