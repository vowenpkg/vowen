import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ACCESSIBILITY_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/accessibility.mts'

describe('ACCESSIBILITY_RULES', () => {
  it('defines the frozen accessible communication rule family', () => {
    assert.equal(Object.isFrozen(ACCESSIBILITY_RULES), true)
    assert.deepEqual(
      ACCESSIBILITY_RULES.map(rule => rule.id),
      ['AC-01', 'AC-02', 'AC-03', 'AC-04', 'AC-05', 'AC-06'],
    )

    for (const rule of ACCESSIBILITY_RULES) {
      assert.equal(Object.isFrozen(rule), true)
      assert.equal(Object.isFrozen(rule.sources), true)
      assert.equal(Object.isFrozen(rule.methods), true)
      assert.equal(Object.isFrozen(rule.surfaces), true)
      assert.equal(Object.isFrozen(rule.exclusions), true)
      assert.equal(Object.isFrozen(rule.subchecks), true)
      assert.equal(Object.isFrozen(rule.fixtures), true)
      assert.equal(Object.isFrozen(rule.fixtures.ids), true)

      assert.equal(rule.family, 'Accessible communication')
      assert.deepEqual(rule.surfaces, [
        'detailed-answer',
        'documentation',
        'external-message',
        'cli-text',
      ])
      assert.deepEqual(rule.exclusions, [
        'plain text has no rendered navigation or keyboard surface',
        'decorative images require an explicit classification',
      ])
      assert.equal(rule.severity, 'error')
      assert.equal(rule.subject, 'content')
      assert.equal(rule.evaluator, 'rules/structure.mts + review.mts')
      assert.equal(rule.owner, 'accessibility')
      assert.equal(rule.implementation, 'planned')
      assert.equal(rule.fixtures.state, 'planned')
      assert.equal(
        rule.fixtures.testSuite,
        'test/repo/unit/prose/rules/accessibility.test.mts',
      )
      const prefix = rule.id.toLowerCase()
      assert.deepEqual(rule.fixtures.ids, [
        `${prefix}.violating`,
        `${prefix}.valid`,
        `${prefix}.exception`,
      ])
    }
  })

  it('captures sources, methods, requirements, acceptance, and subchecks for each rule', () => {
    assert.deepEqual(
      ACCESSIBILITY_RULES.map(rule => ({
        acceptance: rule.acceptance,
        id: rule.id,
        methods: rule.methods,
        requirement: rule.requirement,
        sources: rule.sources,
        subchecks: rule.subchecks,
      })),
      [
        {
          id: 'AC-01',
          requirement: 'Provide alternatives for meaningful images.',
          sources: ['G-access'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail a missing alternative; review its adequacy and decorative-image classification.',
          subchecks: [
            'identify meaningful images',
            'require an alternative',
            'review alternative adequacy',
            'classify decorative images',
          ],
        },
        {
          id: 'AC-02',
          requirement:
            'Make labels and navigation meaningful outside visual context.',
          sources: ['G-access', 'G-links'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Flag the unlabeled blue icon; accept the actual accessible label.',
          subchecks: [
            'require meaningful labels',
            'require meaningful navigation outside visual context',
          ],
        },
        {
          id: 'AC-03',
          requirement:
            'Do not convey essential state only by color, position, or symbol.',
          sources: ['G-access'],
          methods: ['heuristic', 'review'],
          acceptance: 'Flag color-only success; provide equivalent text.',
          subchecks: [
            'detect state conveyed only visually',
            'require equivalent text',
          ],
        },
        {
          id: 'AC-04',
          requirement:
            'Explain unfamiliar abbreviations at first useful mention.',
          sources: ['G-global', 'F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Flag a new unexplained acronym; allow established audience terminology.',
          subchecks: [
            'identify unfamiliar abbreviations',
            'require expansion at first useful mention',
            'allow established audience terminology',
          ],
        },
        {
          id: 'AC-05',
          requirement:
            'Verify applicable rendered reading order and keyboard access.',
          sources: ['G-access'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Missing required rendered evidence remains review-required; plain text may be not-applicable.',
          subchecks: [
            'verify rendered reading order when applicable',
            'verify keyboard access when applicable',
            'require rendered evidence',
            'allow plain-text non-applicability',
          ],
        },
        {
          id: 'AC-06',
          requirement:
            'Use inclusive language without assumptions about the reader.',
          sources: ['G-global', 'G-pronouns', 'F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Flag an inferred reader trait; preserve a genuine quotation with context.',
          subchecks: [
            'detect assumptions about the reader',
            'use inclusive language',
            'preserve genuine quotations with context',
          ],
        },
      ],
    )
  })
})
