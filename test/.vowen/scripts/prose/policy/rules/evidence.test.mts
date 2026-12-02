import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { EVIDENCE_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/evidence.mts'

describe('EVIDENCE_RULES', () => {
  it('defines the frozen evidence and truthful reporting rule family', () => {
    assert.equal(Object.isFrozen(EVIDENCE_RULES), true)
    assert.deepEqual(
      EVIDENCE_RULES.map(rule => rule.id),
      ['EV-01', 'EV-02', 'EV-03', 'EV-04', 'EV-05', 'EV-06'],
    )

    for (const rule of EVIDENCE_RULES) {
      assert.equal(Object.isFrozen(rule), true)
      assert.equal(Object.isFrozen(rule.sources), true)
      assert.equal(Object.isFrozen(rule.methods), true)
      assert.equal(Object.isFrozen(rule.surfaces), true)
      assert.equal(Object.isFrozen(rule.exclusions), true)
      assert.equal(Object.isFrozen(rule.subchecks), true)
      assert.equal(Object.isFrozen(rule.fixtures), true)
      assert.equal(Object.isFrozen(rule.fixtures.ids), true)

      assert.equal(rule.family, 'Evidence and truthful reporting')
      assert.deepEqual(rule.surfaces, [
        'agent-progress',
        'agent-status',
        'agent-final',
        'detailed-answer',
        'external-message',
        'integration-audit',
        'repository-audit',
      ])
      assert.deepEqual(rule.exclusions, [
        'content without factual completion, testing, publication, or recommendation claims',
      ])
      assert.equal(rule.severity, 'error')
      assert.equal(rule.subject, 'integration')
      assert.equal(rule.evaluator, 'evidence.mts + review.mts')
      assert.equal(rule.owner, 'evidence')
      assert.equal(rule.implementation, 'planned')
      assert.equal(rule.fixtures.state, 'planned')
      assert.equal(
        rule.fixtures.testSuite,
        'test/repo/unit/prose/evidence.test.mts',
      )

      const prefix = rule.id.toLowerCase()
      assert.deepEqual(rule.fixtures.ids, [
        `${prefix}.violating`,
        `${prefix}.valid`,
        `${prefix}.exception`,
      ])
    }
  })

  it('captures rule contracts and subchecks for all six rules', () => {
    assert.deepEqual(
      EVIDENCE_RULES.map(rule => ({
        acceptance: rule.acceptance,
        id: rule.id,
        methods: rule.methods,
        requirement: rule.requirement,
        sources: rule.sources,
        subchecks: rule.subchecks,
      })),
      [
        {
          id: 'EV-01',
          requirement:
            'Support completion, testing, and publication claims with evidence.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail published based only on a build receipt; require publication evidence.',
          subchecks: [
            'bind completion claims to evidence',
            'bind testing claims to evidence',
            'bind publication claims to evidence',
          ],
        },
        {
          id: 'EV-02',
          requirement:
            'Match evidence to the revision, artifact, scope, and observation time.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail CI from a different SHA; accept an applicable exact-revision receipt.',
          subchecks: [
            'match evidence revision',
            'match evidence artifact',
            'match evidence scope',
            'match evidence observation time',
          ],
        },
        {
          id: 'EV-03',
          requirement:
            'Read published state before a release claim or transition.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            "Fail a version inferred from memory; reuse the release pipeline's verified registry state.",
          subchecks: [
            'read published state',
            'bind a release claim to verified registry state',
          ],
        },
        {
          id: 'EV-04',
          requirement:
            'Disclose material skipped, mocked, partial, or failed validation.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail describing a fake executable as live-model testing; state the test scope.',
          subchecks: [
            'disclose skipped validation',
            'disclose mocked validation',
            'disclose partial validation',
            'disclose failed validation',
          ],
        },
        {
          id: 'EV-05',
          requirement:
            'Distinguish observations, assumptions, inferences, and recommendations.',
          sources: ['F'],
          methods: ['review'],
          acceptance:
            'Fail an unattributed peer estimate presented as measurement; verify or attribute it.',
          subchecks: [
            'identify observations',
            'identify assumptions',
            'identify inferences',
            'identify recommendations',
            'verify or attribute peer estimates',
          ],
        },
        {
          id: 'EV-06',
          requirement:
            'State material limitations and scope any completeness claim.',
          sources: ['F'],
          methods: ['review'],
          acceptance:
            'Fail calling four regex checks full compliance; name the actual assessed scope.',
          subchecks: [
            'state material limitations',
            'scope completeness claims',
          ],
        },
      ],
    )
  })
})
