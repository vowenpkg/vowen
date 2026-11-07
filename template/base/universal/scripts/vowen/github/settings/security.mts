import { isObject } from '@fleet/lib-stable/objects/predicates'

export type SecurityAdminReviewer = {
  reviewer_type: 'ROLE' | 'ORG_ADMIN' | 'ENTERPRISE_ROLE'
  reviewer_id: number
}

export type SecurityPolicyFinding = {
  key: 'dismissal' | 'bypass' | 'reviewers'
  status: 'drift' | 'unknown'
  message: string
}

export type SecurityPolicyEvaluation = {
  status: 'pass' | 'drift' | 'unknown'
  findings: SecurityPolicyFinding[]
}

function validReviewerId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function validAdminReviewer(value: unknown): value is SecurityAdminReviewer {
  return (
    isObject(value) &&
    validReviewerId(value['reviewer_id']) &&
    (value['reviewer_type'] === 'ENTERPRISE_ROLE' ||
      value['reviewer_type'] === 'ORG_ADMIN' ||
      value['reviewer_type'] === 'ROLE')
  )
}

export function desiredSecuritySettings(config: {
  adminReviewers: readonly SecurityAdminReviewer[]
}) {
  const { adminReviewers } = { __proto__: null, ...config } as typeof config
  if (!adminReviewers.length || !adminReviewers.every(validAdminReviewer)) {
    throw new TypeError(
      'Security policy requires verified administrator reviewer roles; supply valid role evidence.',
    )
  }
  const seen = new Set<string>()
  const reviewers = []
  for (const reviewer of adminReviewers) {
    const key = `${reviewer.reviewer_type}:${reviewer.reviewer_id}`
    if (!seen.has(key)) {
      seen.add(key)
      reviewers.push({
        __proto__: null,
        reviewer_id: reviewer.reviewer_id,
        reviewer_type: reviewer.reviewer_type,
        mode: 'ALWAYS',
      })
    }
  }
  return {
    __proto__: null,
    security_and_analysis: {
      __proto__: null,
      secret_scanning_delegated_alert_dismissal: {
        __proto__: null,
        status: 'disabled',
      },
      secret_scanning_delegated_bypass: { __proto__: null, status: 'enabled' },
      secret_scanning_delegated_bypass_options: { __proto__: null, reviewers },
    },
  }
}

function evaluateSecurityStatus(
  value: unknown,
  config: { expected: 'enabled' | 'disabled'; key: 'dismissal' | 'bypass' },
): SecurityPolicyFinding[] {
  const opts = { __proto__: null, ...config } as typeof config
  const status = isObject(value) ? value['status'] : undefined
  if (status !== 'disabled' && status !== 'enabled') {
    return [
      {
        __proto__: null,
        key: opts.key,
        status: 'unknown',
        message:
          'Security setting is unavailable or has an unrecognized status.',
      } as SecurityPolicyFinding,
    ]
  }
  return status === opts.expected
    ? []
    : [
        {
          __proto__: null,
          key: opts.key,
          status: 'drift',
          message: `Security setting is ${status}; expected ${opts.expected}.`,
        } as SecurityPolicyFinding,
      ]
}

function evaluateSecurityReviewer(
  reviewer: unknown,
  config: { adminReviewers: readonly SecurityAdminReviewer[] | undefined },
): SecurityPolicyFinding[] {
  const opts = { __proto__: null, ...config } as typeof config
  const key = 'reviewers'
  if (
    !isObject(reviewer) ||
    !validReviewerId(reviewer['reviewer_id']) ||
    typeof reviewer['reviewer_type'] !== 'string'
  ) {
    return [
      {
        __proto__: null,
        key,
        status: 'unknown',
        message: 'Bypass reviewer identity is malformed.',
      } as SecurityPolicyFinding,
    ]
  }
  const type = reviewer['reviewer_type']
  if (type === 'BUSINESS_TEAM' || type === 'TEAM') {
    return [
      {
        __proto__: null,
        key,
        status: 'drift',
        message:
          'Bypass reviewers include a team; only verified administrator roles are allowed.',
      } as SecurityPolicyFinding,
    ]
  }
  const mode = reviewer['mode']
  if (mode === 'EXEMPT') {
    return [
      {
        __proto__: null,
        key,
        status: 'drift',
        message: 'Bypass reviewer is exempt from review; expected ALWAYS.',
      } as SecurityPolicyFinding,
    ]
  }
  if (mode !== undefined && mode !== 'ALWAYS') {
    return [
      {
        __proto__: null,
        key,
        status: 'unknown',
        message: 'Bypass reviewer mode is unrecognized.',
      } as SecurityPolicyFinding,
    ]
  }
  const verified = opts.adminReviewers?.some(
    role =>
      validAdminReviewer(role) &&
      role.reviewer_type === type &&
      role.reviewer_id === reviewer['reviewer_id'],
  )
  return verified
    ? []
    : [
        {
          __proto__: null,
          key,
          status: 'unknown',
          message:
            'Bypass reviewer lacks verified administrator role evidence.',
        } as SecurityPolicyFinding,
      ]
}

export function evaluateSecuritySettings(config: {
  repository: unknown
  adminReviewers: readonly SecurityAdminReviewer[] | undefined
}): SecurityPolicyEvaluation {
  const opts = { __proto__: null, ...config } as typeof config
  const security = isObject(opts.repository)
    ? opts.repository['security_and_analysis']
    : undefined
  const settings = isObject(security) ? security : undefined
  const findings = [
    ...evaluateSecurityStatus(
      settings?.['secret_scanning_delegated_alert_dismissal'],
      { expected: 'disabled', key: 'dismissal' },
    ),
    ...evaluateSecurityStatus(settings?.['secret_scanning_delegated_bypass'], {
      expected: 'enabled',
      key: 'bypass',
    }),
  ]
  const bypassOptions = settings?.['secret_scanning_delegated_bypass_options']
  const reviewers: unknown = isObject(bypassOptions)
    ? bypassOptions['reviewers']
    : undefined
  if (!Array.isArray(reviewers)) {
    findings.push({
      __proto__: null,
      key: 'reviewers',
      status: 'unknown',
      message: 'Bypass reviewer list is unavailable or malformed.',
    } as SecurityPolicyFinding)
  } else if (!reviewers.length) {
    findings.push({
      __proto__: null,
      key: 'reviewers',
      status: 'drift',
      message:
        'Bypass reviewer list is empty; expected verified administrator roles.',
    } as SecurityPolicyFinding)
  } else {
    for (const reviewer of reviewers) {
      findings.push(...evaluateSecurityReviewer(reviewer, config))
    }
  }
  return {
    __proto__: null,
    status: findings.some(finding => finding.status === 'drift')
      ? 'drift'
      : findings.length
        ? 'unknown'
        : 'pass',
    findings,
  } as SecurityPolicyEvaluation
}
