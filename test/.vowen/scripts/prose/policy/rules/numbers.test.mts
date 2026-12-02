import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { NUMBER_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/numbers.mts'

describe('NUMBER_RULES', () => {
  it('defines the frozen numbers and exact values rule family', () => {
    assert.equal(Object.isFrozen(NUMBER_RULES), true)
    assert.deepEqual(
      NUMBER_RULES.map(rule => rule.id),
      ['NM-01', 'NM-02', 'NM-03', 'NM-04', 'NM-05', 'NM-06', 'NM-07', 'NM-08'],
    )

    for (const rule of NUMBER_RULES) {
      assert.equal(Object.isFrozen(rule), true)
      assert.equal(Object.isFrozen(rule.sources), true)
      assert.equal(Object.isFrozen(rule.methods), true)
      assert.equal(Object.isFrozen(rule.surfaces), true)
      assert.equal(Object.isFrozen(rule.exclusions), true)
      assert.equal(Object.isFrozen(rule.subchecks), true)
      assert.equal(Object.isFrozen(rule.fixtures), true)
      assert.equal(Object.isFrozen(rule.fixtures.ids), true)

      assert.equal(rule.family, 'Numbers and exact values')
      assert.deepEqual(rule.surfaces, [
        'agent-progress',
        'agent-status',
        'agent-final',
        'detailed-answer',
        'documentation',
        'external-message',
        'cli-text',
      ])
      assert.deepEqual(rule.exclusions, [
        'protected spans retain their exact bytes',
      ])
      assert.equal(rule.severity, 'error')
      assert.equal(rule.subject, 'content')
      assert.equal(rule.evaluator, 'rules/numbers.mts + review.mts')
      assert.equal(rule.owner, 'numbers')
      assert.equal(rule.implementation, 'planned')
      assert.equal(rule.fixtures.state, 'planned')
      assert.equal(
        rule.fixtures.testSuite,
        'test/repo/unit/prose/rules/numbers.test.mts',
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
      NUMBER_RULES.map(rule => ({
        acceptance: rule.acceptance,
        id: rule.id,
        methods: rule.methods,
        requirement: rule.requirement,
        sources: rule.sources,
        subchecks: rule.subchecks,
      })),
      [
        {
          id: 'NM-01',
          requirement: 'Preserve exact identifiers and consequential values.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail a change from 7.0.2 to 2.0.7; retain the accepted value.',
          subchecks: [
            'preserve exact identifiers',
            'preserve consequential values',
          ],
        },
        {
          id: 'NM-02',
          requirement: 'Label meaningful comparisons consistently.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Flag two unlabelled versions; accept current and target labels.',
          subchecks: [
            'identify meaningful comparisons',
            'require consistent comparison labels',
          ],
        },
        {
          id: 'NM-03',
          requirement: 'Render versions and prerelease state exactly.',
          sources: ['G-numbers', 'F'],
          methods: ['deterministic', 'review'],
          acceptance:
            "Fail a dropped prerelease suffix; respect the ecosystem's version syntax.",
          subchecks: [
            'preserve version values',
            'preserve prerelease state',
            'respect ecosystem version syntax',
          ],
        },
        {
          id: 'NM-04',
          requirement: 'Attach units and currency to quantities.',
          sources: ['G-numbers', 'F'],
          methods: ['deterministic', 'review'],
          acceptance: 'Flag 180 without its timing unit; accept 180 seconds.',
          subchecks: [
            'attach units to quantities',
            'attach currency to monetary quantities',
          ],
        },
        {
          id: 'NM-05',
          requirement: 'Use unambiguous dates and relevant time zones.',
          sources: ['G-dates'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Flag an ambiguous numeric deadline; accept a month name and zone.',
          subchecks: ['use unambiguous dates', 'include relevant time zones'],
        },
        {
          id: 'NM-06',
          requirement: 'Pair task references with a subject and useful link.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Flag an opaque first reference; accept a linked reference with its subject.',
          subchecks: ['name the task subject', 'provide a useful task link'],
        },
        {
          id: 'NM-07',
          requirement:
            'Report metric scope, denominators, and appropriate precision.',
          sources: ['G-numbers', 'F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Flag an unexplained coverage number; distinguish percent from percentage points.',
          subchecks: [
            'report metric scope',
            'report denominators',
            'use appropriate precision',
            'distinguish percent from percentage points',
          ],
        },
        {
          id: 'NM-08',
          requirement:
            'Preserve accepted numeric intent and expose new consequential conflicts.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail silent target replacement; ask in words only when a new conflict matters.',
          subchecks: [
            'preserve accepted numeric intent',
            'report new consequential conflicts',
            'avoid redundant numeric confirmation',
          ],
        },
      ],
    )
  })
})
