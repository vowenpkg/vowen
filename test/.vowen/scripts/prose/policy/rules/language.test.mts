import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { LANGUAGE_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/language.mts'

describe('LANGUAGE_RULES', () => {
  it('defines the frozen language and terminology rule family', () => {
    assert.equal(Object.isFrozen(LANGUAGE_RULES), true)
    assert.deepEqual(
      LANGUAGE_RULES.map(rule => rule.id),
      [
        'LG-01',
        'LG-02',
        'LG-03',
        'LG-04',
        'LG-05',
        'LG-06',
        'LG-07',
        'LG-08',
        'LG-09',
        'LG-10',
      ],
    )

    for (const rule of LANGUAGE_RULES) {
      assert.equal(Object.isFrozen(rule), true)
      assert.equal(Object.isFrozen(rule.sources), true)
      assert.equal(Object.isFrozen(rule.methods), true)
      assert.equal(Object.isFrozen(rule.surfaces), true)
      assert.equal(Object.isFrozen(rule.exclusions), true)
      assert.equal(Object.isFrozen(rule.subchecks), true)
      assert.equal(Object.isFrozen(rule.fixtures), true)
      assert.equal(Object.isFrozen(rule.fixtures.ids), true)

      assert.equal(rule.family, 'Language and terminology')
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
      assert.equal(rule.evaluator, 'rules/language.mts + review.mts')
      assert.equal(rule.owner, 'language')
      assert.equal(rule.implementation, 'planned')
      assert.equal(rule.fixtures.state, 'planned')
      assert.equal(
        rule.fixtures.testSuite,
        'test/repo/unit/prose/rules/language.test.mts',
      )

      const prefix = rule.id.toLowerCase()
      assert.deepEqual(rule.fixtures.ids, [
        `${prefix}.violating`,
        `${prefix}.valid`,
        `${prefix}.exception`,
      ])
    }
  })

  it('captures rule contracts and subchecks for all ten rules', () => {
    assert.deepEqual(
      LANGUAGE_RULES.map(rule => ({
        acceptance: rule.acceptance,
        id: rule.id,
        methods: rule.methods,
        requirement: rule.requirement,
        sources: rule.sources,
        subchecks: rule.subchecks,
      })),
      [
        {
          id: 'LG-01',
          requirement: 'Prefer active voice when it clarifies responsibility.',
          sources: ['G-tone', 'STE'],
          methods: ['heuristic', 'review'],
          acceptance:
            'Flag an unclear actor; allow passive wording when the actor is unknown.',
          subchecks: [
            'detect unclear responsibility',
            'allow passive wording when the actor is unknown',
          ],
        },
        {
          id: 'LG-02',
          requirement:
            'Target 20 words per instruction and 25 per description.',
          sources: ['STE', 'F'],
          methods: ['deterministic', 'heuristic'],
          acceptance:
            'Flag avoidable length; review a necessary long command reference without rewriting it.',
          subchecks: [
            'classify instructions and descriptions',
            'apply the 20-word instruction target',
            'apply the 25-word description target',
            'protect necessary command references',
          ],
        },
        {
          id: 'LG-03',
          requirement: 'Keep sentences focused and instructions bounded.',
          sources: ['STE', 'F'],
          methods: ['heuristic', 'review'],
          acceptance:
            'Flag unrelated operations in one instruction; preserve inseparable conditions.',
          subchecks: [
            'detect unrelated sentence topics',
            'bound instruction actions',
            'preserve inseparable conditions',
          ],
        },
        {
          id: 'LG-04',
          requirement: 'Use natural tense that preserves timing and state.',
          sources: ['G-tense', 'F'],
          methods: ['heuristic', 'review'],
          acceptance:
            'Fail changing waiting to completed; accept a truthful ongoing state.',
          subchecks: [
            'use natural tense',
            'preserve event timing',
            'preserve event state',
          ],
        },
        {
          id: 'LG-05',
          requirement: 'Use literal language and avoid obscuring idioms.',
          sources: ['G-global', 'STE'],
          methods: ['heuristic', 'review'],
          acceptance:
            'Flag a metaphor replacing the failure description; preserve a literal technical term.',
          subchecks: [
            'detect obscuring idioms',
            'prefer literal language',
            'preserve literal technical terms',
          ],
        },
        {
          id: 'LG-06',
          requirement: 'Use stable terms for domain concepts.',
          sources: ['G-word', 'STE'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Flag unexplained synonym changes; accept a defined distinction between concepts.',
          subchecks: [
            'detect unexplained term variation',
            'allow defined distinctions',
          ],
        },
        {
          id: 'LG-07',
          requirement:
            'Remove empty emphasis while preserving justified uncertainty.',
          sources: ['G-tone', 'F'],
          methods: ['heuristic', 'review'],
          acceptance:
            'Fail deleting probably from an uncertain claim; retain meaningful qualification.',
          subchecks: [
            'detect empty emphasis',
            'preserve justified uncertainty',
          ],
        },
        {
          id: 'LG-08',
          requirement: 'Give pronouns an unambiguous subject.',
          sources: ['G-pronouns'],
          methods: ['heuristic', 'review'],
          acceptance:
            'Flag it referring to either of two files; accept a named file.',
          subchecks: [
            'detect ambiguous pronouns',
            'accept an unambiguous named subject',
          ],
        },
        {
          id: 'LG-09',
          requirement:
            'Split dense noun clusters and define unfamiliar jargon.',
          sources: ['STE', 'G-global'],
          methods: ['heuristic', 'review'],
          acceptance:
            'Flag an invented noun chain; preserve an exact established API name.',
          subchecks: [
            'detect dense noun clusters',
            'require definitions for unfamiliar jargon',
            'preserve established API names',
          ],
        },
        {
          id: 'LG-10',
          requirement:
            'Preserve negation, modality, grammar, and necessary articles.',
          sources: ['G-global', 'F'],
          methods: ['review'],
          acceptance:
            'Fail changing may fail to fails; preserve the qualified meaning.',
          subchecks: [
            'preserve negation',
            'preserve modality',
            'preserve grammar',
            'preserve necessary articles',
          ],
        },
      ],
    )
  })
})
