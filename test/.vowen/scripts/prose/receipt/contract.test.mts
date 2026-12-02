import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  PROSE_RECEIPT_SCHEMA_VERSION,
  PROSE_RESULT_STATUSES,
  createProseReceipt,
  serializeProseReceipt,
  sha256ProseDigest,
  type CreateProseReceiptInput,
  type ProseEvidenceReference,
  type ProseReceiptLimitation,
  type ProseReceiptScope,
  type ProseRuleResult,
} from '../../../../../.vowen/scripts/prose/receipt/contract.mts'

function validInput(
  overrides: Partial<CreateProseReceiptInput> = {},
): CreateProseReceiptInput {
  return {
    configuration: '{"profile":"default"}',
    content: 'Lead with the point.',
    fullComplianceAssessed: true,
    policy: 'prose-policy-v1',
    results: [
      {
        evaluator: 'deterministic',
        ruleId: 'rule-a',
        status: 'pass',
      },
    ],
    scope: {
      adapter: 'github',
      boundary: 'pr-body',
      destination: 'pull-request',
      profile: 'pr-body',
      subject: 'content',
    },
    versions: {
      checker: '1.0.0',
      parser: '1.0.0',
      policy: '1.0.0',
    },
    ...overrides,
  }
}

describe('sha256ProseDigest', () => {
  it('formats a sha256 digest with lowercase hex', () => {
    const digest = sha256ProseDigest('hello')
    assert.equal(
      digest,
      'sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    )
  })
})

describe('createProseReceipt', () => {
  it('builds a deeply frozen receipt with sorted arrays and binding hashes', () => {
    const frozenResult: ProseRuleResult = Object.freeze({
      evaluator: 'semantic',
      finding: 'minor note',
      ruleId: 'b-rule',
      status: 'not-applicable',
    })
    const input = validInput({
      evidence: [
        {
          id: 'ev-2',
          sha256: sha256ProseDigest('second'),
        },
        {
          id: 'ev-1',
          sha256: sha256ProseDigest('first'),
        },
      ],
      limitations: [
        { code: 'lim-b', detail: 'b detail' },
        { code: 'lim-a', detail: 'a detail' },
      ],
      results: [
        frozenResult,
        {
          evaluator: 'deterministic',
          finding: undefined,
          ruleId: 'a-rule',
          status: 'pass',
        },
      ],
      scope: {
        adapter: 'github',
        boundary: 'pr-body',
        destination: 'pull-request',
        profile: 'pr-body',
        repositoryRevision: 'abc1234',
        subject: 'repository',
      },
    })

    const receipt = createProseReceipt(input)

    assert.equal(receipt.schemaVersion, PROSE_RECEIPT_SCHEMA_VERSION)
    assert.deepEqual(PROSE_RESULT_STATUSES, [
      'pass',
      'fail',
      'review-required',
      'not-applicable',
      'not-checked',
      'error',
    ])
    assert.equal(
      receipt.binding.configurationSha256,
      sha256ProseDigest(input.configuration),
    )
    assert.equal(
      receipt.binding.contentSha256,
      sha256ProseDigest(input.content),
    )
    assert.equal(receipt.binding.policySha256, sha256ProseDigest(input.policy))
    assert.deepEqual(
      receipt.binding.evidence.map(item => item.id),
      ['ev-1', 'ev-2'],
    )
    assert.deepEqual(
      receipt.limits.limitations.map(item => item.code),
      ['lim-a', 'lim-b'],
    )
    assert.deepEqual(
      receipt.results.map(item => item.ruleId),
      ['a-rule', 'b-rule'],
    )
    assert.deepEqual(receipt.limits, {
      assessedRuleCount: 1,
      declaredRuleCount: 2,
      excludedRuleCount: 1,
      fullComplianceAssessed: true,
      limitations: [
        { code: 'lim-a', detail: 'a detail' },
        { code: 'lim-b', detail: 'b detail' },
      ],
      uncheckedRuleCount: 0,
    })
    assert.equal(receipt.stageStatus, 'pass')
    // Non-empty limitations downgrades fullComplianceStatus to not-checked.
    assert.equal(receipt.fullComplianceStatus, 'not-checked')

    assert.equal(Object.isFrozen(receipt), true)
    assert.equal(Object.isFrozen(receipt.binding), true)
    assert.equal(Object.isFrozen(receipt.binding.evidence), true)
    assert.equal(Object.isFrozen(receipt.limits), true)
    assert.equal(Object.isFrozen(receipt.results), true)
    assert.equal(Object.isFrozen(receipt.scope), true)
    assert.equal(Object.isFrozen(receipt.versions), true)
  })

  it('computes stageStatus and fullComplianceStatus precedence across statuses', () => {
    const fullyAssessedPass = createProseReceipt(
      validInput({
        fullComplianceAssessed: true,
        results: [
          { evaluator: 'deterministic', ruleId: 'r1', status: 'pass' },
          { evaluator: 'assurance', ruleId: 'r2', status: 'not-applicable' },
        ],
      }),
    )
    assert.equal(fullyAssessedPass.stageStatus, 'pass')
    assert.equal(fullyAssessedPass.fullComplianceStatus, 'pass')

    const partialPass = createProseReceipt(
      validInput({
        fullComplianceAssessed: false,
        results: [{ evaluator: 'deterministic', ruleId: 'r1', status: 'pass' }],
      }),
    )
    assert.equal(partialPass.stageStatus, 'pass')
    assert.equal(partialPass.fullComplianceStatus, 'not-checked')

    const emptyResults = createProseReceipt(validInput({ results: [] }))
    assert.equal(emptyResults.stageStatus, 'not-checked')
    assert.equal(emptyResults.fullComplianceStatus, 'not-checked')

    const precedenceCases: ReadonlyArray<{
      statuses: Array<ProseRuleResult['status']>
      expected: string
    }> = [
      { statuses: ['pass', 'not-checked'], expected: 'not-checked' },
      {
        statuses: ['not-checked', 'review-required'],
        expected: 'review-required',
      },
      { statuses: ['review-required', 'fail'], expected: 'fail' },
      { statuses: ['fail', 'error'], expected: 'error' },
    ]
    for (const testCase of precedenceCases) {
      const receipt = createProseReceipt(
        validInput({
          results: testCase.statuses.map((status, index) => ({
            evaluator: 'deterministic',
            ruleId: `rule-${index}`,
            status,
          })),
        }),
      )
      assert.equal(receipt.stageStatus, testCase.expected)
      assert.equal(receipt.fullComplianceStatus, testCase.expected)
    }

    const uncheckedCountReceipt = createProseReceipt(
      validInput({
        results: [
          { evaluator: 'deterministic', ruleId: 'r1', status: 'not-checked' },
          { evaluator: 'deterministic', ruleId: 'r2', status: 'pass' },
        ],
      }),
    )
    assert.equal(uncheckedCountReceipt.limits.uncheckedRuleCount, 1)
    assert.equal(uncheckedCountReceipt.limits.assessedRuleCount, 1)
  })

  it('rejects invalid versions and scope fields', () => {
    assert.throws(
      () =>
        createProseReceipt(
          validInput({
            versions: { checker: '1.0.0', parser: '1.0.0', policy: ' 1.0.0' },
          }),
        ),
      /TypeError: Invalid prose receipt\. Where: versions\.policy\.|Invalid prose receipt\. Where: versions\.policy\./,
    )
    assert.throws(
      () =>
        createProseReceipt(
          validInput({
            versions: { checker: '', parser: '1.0.0', policy: '1.0.0' },
          }),
        ),
      /Where: versions\.checker\./,
    )
    assert.throws(
      () =>
        createProseReceipt(
          validInput({
            versions: { checker: '1.0.0', parser: '1.0.0 ', policy: '1.0.0' },
          }),
        ),
      /Where: versions\.parser\./,
    )

    const badScopeFields: Array<keyof ProseReceiptScope> = [
      'adapter',
      'boundary',
      'destination',
      'profile',
      'repositoryRevision',
    ]
    for (const field of badScopeFields) {
      assert.throws(
        () =>
          createProseReceipt(
            validInput({
              scope: {
                adapter: 'github',
                boundary: 'pr-body',
                destination: 'pull-request',
                profile: 'pr-body',
                subject: 'content',
                [field]: '   ',
              },
            }),
          ),
        new RegExp(`Where: scope\\.${field}\\.`),
      )
    }

    assert.throws(
      () =>
        createProseReceipt(
          validInput({
            scope: {
              adapter: 'github',
              boundary: 'pr-body',
              destination: 'pull-request',
              profile: 'pr-body',
              subject: 'unknown' as ProseReceiptScope['subject'],
            },
          }),
        ),
      /Where: scope\.subject\./,
    )
  })

  it('rejects invalid rule results, evaluators, statuses, duplicates, and findings', () => {
    assert.throws(
      () =>
        createProseReceipt(
          validInput({
            results: [
              { evaluator: 'deterministic', ruleId: ' bad', status: 'pass' },
            ],
          }),
        ),
      /Where: results\.ruleId\./,
    )
    assert.throws(
      () =>
        createProseReceipt(
          validInput({
            results: [
              {
                evaluator: 'heuristic' as ProseRuleResult['evaluator'],
                ruleId: 'rule-x',
                status: 'pass',
              },
            ],
          }),
        ),
      /Where: results\.rule-x\.evaluator\./,
    )
    assert.throws(
      () =>
        createProseReceipt(
          validInput({
            results: [
              {
                evaluator: 'deterministic',
                ruleId: 'rule-x',
                status: 'warn' as ProseRuleResult['status'],
              },
            ],
          }),
        ),
      /Where: results\.rule-x\.status\./,
    )
    assert.throws(
      () =>
        createProseReceipt(
          validInput({
            results: [
              { evaluator: 'deterministic', ruleId: 'dup', status: 'pass' },
              { evaluator: 'semantic', ruleId: 'dup', status: 'fail' },
            ],
          }),
        ),
      /Where: results\.ruleId\. Saw: duplicate "dup"/,
    )
    assert.throws(
      () =>
        createProseReceipt(
          validInput({
            results: [
              {
                evaluator: 'deterministic',
                finding: ' trailing ',
                ruleId: 'rule-f',
                status: 'fail',
              },
            ],
          }),
        ),
      /Where: results\.rule-f\.finding\./,
    )
  })

  it('rejects invalid evidence IDs, digests, and duplicate evidence IDs', () => {
    const validSha = sha256ProseDigest('ev')
    assert.throws(
      () =>
        createProseReceipt(
          validInput({
            evidence: [{ id: '-bad-id', sha256: validSha }],
          }),
        ),
      /Where: binding\.evidence\.id\./,
    )
    assert.throws(
      () =>
        createProseReceipt(
          validInput({
            evidence: [{ id: 'ev-1', sha256: 'sha256:NOTHEX' }],
          }),
        ),
      /Where: binding\.evidence\.ev-1\.sha256\./,
    )
    // Duplicate IDs with different digests also exercise compareEvidence digest tie-breaker.
    const duplicateEvidence: ProseEvidenceReference[] = [
      { id: 'ev-dup', sha256: sha256ProseDigest('b') },
      { id: 'ev-dup', sha256: sha256ProseDigest('a') },
    ]
    assert.throws(
      () => createProseReceipt(validInput({ evidence: duplicateEvidence })),
      /Where: binding\.evidence\.id\. Saw: duplicate "ev-dup"/,
    )
  })

  it('rejects invalid or duplicate limitations', () => {
    assert.throws(
      () =>
        createProseReceipt(
          validInput({
            limitations: [{ code: '', detail: 'detail' }],
          }),
        ),
      /Where: limits\.limitations\.code\./,
    )
    assert.throws(
      () =>
        createProseReceipt(
          validInput({
            limitations: [{ code: 'lim-1', detail: ' bad' }],
          }),
        ),
      /Where: limits\.limitations\.lim-1\.detail\./,
    )
    const duplicateLimitations: ProseReceiptLimitation[] = [
      { code: 'lim-dup', detail: 'one' },
      { code: 'lim-dup', detail: 'two' },
    ]
    assert.throws(
      () =>
        createProseReceipt(validInput({ limitations: duplicateLimitations })),
      /Where: limits\.limitations\.code\. Saw: duplicate "lim-dup"/,
    )
  })
})

describe('serializeProseReceipt', () => {
  it('serializes deterministic sorted JSON ending with a newline and omits undefined keys', () => {
    const receipt = createProseReceipt(
      validInput({
        results: [
          {
            evaluator: 'deterministic',
            finding: undefined,
            ruleId: 'r1',
            status: 'pass',
          },
        ],
        scope: {
          adapter: 'github',
          boundary: 'pr-body',
          destination: 'pull-request',
          profile: 'pr-body',
          repositoryRevision: undefined,
          subject: 'policy',
        },
      }),
    )

    const serialized = serializeProseReceipt(receipt)
    assert.equal(serialized.endsWith('\n'), true)
    const parsed = JSON.parse(serialized) as Record<string, unknown>
    assert.deepEqual(Object.keys(parsed), [
      'binding',
      'fullComplianceStatus',
      'limits',
      'results',
      'schemaVersion',
      'scope',
      'stageStatus',
      'versions',
    ])
    assert.equal(
      'repositoryRevision' in (parsed.scope as Record<string, unknown>),
      false,
    )
    assert.equal(
      'finding' in (parsed.results as Array<Record<string, unknown>>)[0]!,
      false,
    )
  })
})
