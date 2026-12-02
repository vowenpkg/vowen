import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { SCOPE_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/scope.mts'

describe('SCOPE_RULES', () => {
  it('defines the frozen scope and sources rule family', () => {
    assert.equal(Object.isFrozen(SCOPE_RULES), true)
    assert.deepEqual(
      SCOPE_RULES.map(rule => rule.id),
      ['SC-01', 'SC-02', 'SC-03', 'SC-04', 'SC-05', 'SC-06'],
    )

    for (const rule of SCOPE_RULES) {
      assert.equal(Object.isFrozen(rule), true)
      assert.equal(Object.isFrozen(rule.sources), true)
      assert.equal(Object.isFrozen(rule.methods), true)
      assert.equal(Object.isFrozen(rule.surfaces), true)
      assert.equal(Object.isFrozen(rule.exclusions), true)
      assert.equal(Object.isFrozen(rule.subchecks), true)
      assert.equal(Object.isFrozen(rule.fixtures), true)
      assert.equal(Object.isFrozen(rule.fixtures.ids), true)

      assert.equal(rule.family, 'Scope and sources')
      assert.deepEqual(rule.surfaces, [
        'agent-progress',
        'agent-status',
        'agent-final',
        'detailed-answer',
        'documentation',
        'external-message',
        'cli-text',
        'policy-audit',
        'integration-audit',
        'repository-audit',
      ])
      assert.deepEqual(rule.exclusions, [])
      assert.equal(rule.severity, 'error')
      assert.equal(rule.subject, 'policy')
      assert.equal(rule.evaluator, 'profiles.mts + document.mts + policy.mts')
      assert.equal(rule.owner, 'policy')
      assert.equal(rule.implementation, 'planned')
      assert.equal(rule.fixtures.state, 'planned')
      assert.equal(
        rule.fixtures.testSuite,
        'test/repo/unit/prose/policy/scope.test.mts',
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
      SCOPE_RULES.map(rule => ({
        acceptance: rule.acceptance,
        id: rule.id,
        methods: rule.methods,
        requirement: rule.requirement,
        sources: rule.sources,
        subchecks: rule.subchecks,
      })),
      [
        {
          id: 'SC-01',
          requirement:
            'Select profiles from trusted task and destination metadata.',
          sources: ['F'],
          methods: ['deterministic'],
          acceptance:
            'Reject a draft-selected exemption; accept a trusted detailed-answer request.',
          subchecks: [
            'select profile from trusted metadata',
            'reject draft-selected exemptions',
          ],
        },
        {
          id: 'SC-02',
          requirement:
            'Preserve exact code, identifiers, URLs, quotations, and legal text.',
          sources: ['G-code', 'F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail a rewritten version inside a quotation; preserve its bytes.',
          subchecks: [
            'preserve code',
            'preserve identifiers',
            'preserve URLs',
            'preserve quotations',
            'preserve legal text',
          ],
        },
        {
          id: 'SC-03',
          requirement: 'Scope generated and vendored content by provenance.',
          sources: ['F'],
          methods: ['deterministic'],
          acceptance:
            'Reject skipping an entire mixed document; evaluate its authored regions.',
          subchecks: [
            'classify content by provenance',
            'evaluate authored regions in mixed documents',
          ],
        },
        {
          id: 'SC-04',
          requirement:
            'Preserve explicit user requirements and higher-priority instructions.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail truncation of a requested complete inventory; allow the requested detail.',
          subchecks: [
            'preserve explicit user requirements',
            'preserve higher-priority instructions',
          ],
        },
        {
          id: 'SC-05',
          requirement:
            'Report unsupported syntax, parse failure, and unavailable inputs.',
          sources: ['F'],
          methods: ['deterministic'],
          acceptance:
            'Unknown MDX cannot become a clean scan; affected rules become not-checked.',
          subchecks: [
            'report unsupported syntax',
            'report parse failure',
            'report unavailable inputs',
            'mark affected rules not-checked',
          ],
        },
        {
          id: 'SC-06',
          requirement: 'Distinguish adopted source rules from Vowen additions.',
          sources: ['G-scope', 'STE', 'F'],
          methods: ['deterministic'],
          acceptance:
            'Fail a Vowen preference labelled STE law; require accurate provenance.',
          subchecks: [
            'identify adopted source rules',
            'identify Vowen additions',
            'report provenance accurately',
          ],
        },
      ],
    )
  })
})
