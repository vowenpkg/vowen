import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { GOVERNANCE_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/governance.mts'

describe('GOVERNANCE_RULES', () => {
  it('defines the frozen enforcement assurance rule family', () => {
    assert.equal(Object.isFrozen(GOVERNANCE_RULES), true)
    assert.deepEqual(
      GOVERNANCE_RULES.map(rule => rule.id),
      ['GV-01', 'GV-02', 'GV-03', 'GV-04', 'GV-05', 'GV-06', 'GV-07', 'GV-08'],
    )

    for (const rule of GOVERNANCE_RULES) {
      assert.equal(Object.isFrozen(rule), true)
      assert.equal(Object.isFrozen(rule.sources), true)
      assert.equal(Object.isFrozen(rule.methods), true)
      assert.equal(Object.isFrozen(rule.surfaces), true)
      assert.equal(Object.isFrozen(rule.exclusions), true)
      assert.equal(Object.isFrozen(rule.subchecks), true)
      assert.equal(Object.isFrozen(rule.fixtures), true)
      assert.equal(Object.isFrozen(rule.fixtures.ids), true)

      assert.equal(rule.family, 'Enforcement assurance')
      assert.deepEqual(rule.surfaces, [
        'policy-audit',
        'integration-audit',
        'repository-audit',
      ])
      assert.deepEqual(rule.exclusions, [])
      assert.equal(rule.severity, 'error')
      assert.equal(rule.subject, 'policy')
      assert.equal(
        rule.evaluator,
        'policy.mts + receipt.mts + fix.mts + policy/wiring/parity checks',
      )
      assert.equal(rule.owner, 'governance')
      assert.equal(rule.implementation, 'planned')
      assert.equal(rule.fixtures.state, 'planned')
      assert.equal(
        rule.fixtures.testSuite,
        'test/repo/unit/prose/policy/governance.test.mts',
      )

      const prefix = rule.id.toLowerCase()
      assert.deepEqual(rule.fixtures.ids, [
        `${prefix}.violating`,
        `${prefix}.valid`,
        `${prefix}.exception`,
      ])
    }
  })

  it('captures rule contracts and subchecks for all eight rules', () => {
    assert.deepEqual(
      GOVERNANCE_RULES.map(rule => ({
        acceptance: rule.acceptance,
        id: rule.id,
        methods: rule.methods,
        requirement: rule.requirement,
        sources: rule.sources,
        subchecks: rule.subchecks,
      })),
      [
        {
          id: 'GV-01',
          requirement:
            'Register every adopted rule with source, scope, evaluator, and owner.',
          sources: ['F'],
          methods: ['deterministic'],
          acceptance: 'Fail a prose-only rule; require a complete descriptor.',
          subchecks: [
            'register every adopted rule',
            'name each source',
            'name each scope',
            'name each evaluator',
            'name each owner',
          ],
        },
        {
          id: 'GV-02',
          requirement: 'Record an explicit result for every applicable rule.',
          sources: ['F'],
          methods: ['deterministic'],
          acceptance:
            'Fail an audit that omits semantic rows; unresolved rows make it incomplete.',
          subchecks: [
            'record every applicable rule result',
            'include semantic rows',
            'treat unresolved rows as incomplete',
          ],
        },
        {
          id: 'GV-03',
          requirement:
            'Keep one catalog and detector implementation per concern.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail divergent word lists; require shared detectors and policy IDs.',
          subchecks: [
            'keep one catalog per concern',
            'keep one detector implementation per concern',
            'bind detectors to policy IDs',
          ],
        },
        {
          id: 'GV-04',
          requirement:
            'Execute violating, valid, and exception tests for every rule.',
          sources: ['F'],
          methods: ['deterministic'],
          acceptance:
            'Fail a test that checks only rule-ID presence; require observed behavior.',
          subchecks: [
            'execute a violating fixture',
            'execute a valid fixture',
            'execute an exception fixture',
            'assert observed behavior',
          ],
        },
        {
          id: 'GV-05',
          requirement:
            'Verify generated and installed artifacts as well as source.',
          sources: ['F'],
          methods: ['deterministic'],
          acceptance:
            'Fail a stale bundle; check policy digests and behavioral canaries.',
          subchecks: [
            'verify source',
            'verify generated artifacts',
            'verify installed artifacts',
            'check policy digests',
            'run behavioral canaries',
          ],
        },
        {
          id: 'GV-06',
          requirement:
            "Declare and prove each host's actual enforcement boundary.",
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail counting a logged warning as a veto; report the actual capability.',
          subchecks: [
            'declare each host boundary',
            'prove each host boundary',
            'distinguish warnings from vetoes',
          ],
        },
        {
          id: 'GV-07',
          requirement:
            'Bind receipts to every decision input and protect private information.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Invalidate identical-text results after evidence/profile changes; reject untrusted receipts and redact secrets.',
          subchecks: [
            'bind every decision input',
            'invalidate changed-input receipts',
            'reject untrusted receipts',
            'exclude private information',
          ],
        },
        {
          id: 'GV-08',
          requirement: 'Make fixes transactional, safe, and idempotent.',
          sources: ['F'],
          methods: ['deterministic'],
          acceptance:
            'Fail a changed version or negation; verify protected bytes and a stable second run.',
          subchecks: [
            'apply fixes transactionally',
            'preserve protected bytes',
            'preserve meaning',
            'produce an idempotent second run',
          ],
        },
      ],
    )
  })
})
