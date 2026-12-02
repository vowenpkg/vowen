import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { AGENT_RULES } from '../../../../../../.vowen/scripts/prose/policy/rules/agent.mts'

const PARTIAL_RULE_IDS = new Set(['AG-02', 'AG-04', 'AG-05', 'AG-11'])

describe('AGENT_RULES', () => {
  it('defines the frozen agent communication rule family and implementation overrides', () => {
    assert.equal(Object.isFrozen(AGENT_RULES), true)
    assert.deepEqual(
      AGENT_RULES.map(rule => rule.id),
      [
        'AG-01',
        'AG-02',
        'AG-03',
        'AG-04',
        'AG-05',
        'AG-06',
        'AG-07',
        'AG-08',
        'AG-09',
        'AG-10',
        'AG-11',
        'AG-12',
      ],
    )

    for (const rule of AGENT_RULES) {
      assert.equal(Object.isFrozen(rule), true)
      assert.equal(Object.isFrozen(rule.sources), true)
      assert.equal(Object.isFrozen(rule.methods), true)
      assert.equal(Object.isFrozen(rule.surfaces), true)
      assert.equal(Object.isFrozen(rule.exclusions), true)
      assert.equal(Object.isFrozen(rule.subchecks), true)
      assert.equal(Object.isFrozen(rule.fixtures), true)
      assert.equal(Object.isFrozen(rule.fixtures.ids), true)

      assert.equal(rule.family, 'Agent communication')
      assert.deepEqual(rule.surfaces, [
        'agent-progress',
        'agent-status',
        'agent-final',
        'detailed-answer',
      ])
      assert.deepEqual(rule.exclusions, [
        'protected spans retain their exact bytes',
      ])
      assert.equal(rule.severity, 'error')
      assert.equal(rule.subject, 'content')
      assert.equal(rule.owner, 'agent')

      if (PARTIAL_RULE_IDS.has(rule.id)) {
        assert.equal(rule.implementation, 'partial')
        assert.equal(rule.evaluator, 'evaluators/deterministic.mts')
        assert.equal(rule.fixtures.state, 'implemented')
        assert.equal(
          rule.fixtures.testSuite,
          'test/repo/unit/prose/evaluators/deterministic.test.mts',
        )
      } else {
        assert.equal(rule.implementation, 'planned')
        assert.equal(rule.evaluator, 'rules/agent.mts + review.mts')
        assert.equal(rule.fixtures.state, 'planned')
        assert.equal(
          rule.fixtures.testSuite,
          'test/repo/unit/prose/rules/agent.test.mts',
        )
      }

      const prefix = rule.id.toLowerCase()
      assert.deepEqual(rule.fixtures.ids, [
        `${prefix}.violating`,
        `${prefix}.valid`,
        `${prefix}.exception`,
      ])
    }
  })

  it('captures rule contracts and subchecks for all twelve rules', () => {
    assert.deepEqual(
      AGENT_RULES.map(rule => ({
        acceptance: rule.acceptance,
        id: rule.id,
        methods: rule.methods,
        requirement: rule.requirement,
        sources: rule.sources,
        subchecks: rule.subchecks,
      })),
      [
        {
          id: 'AG-01',
          requirement: 'Lead with the answer, result, or relevant blocker.',
          sources: ['G-tone', 'F'],
          methods: ['heuristic', 'review'],
          acceptance:
            'Flag a redundant introduction before status; accept the direct status.',
          subchecks: [
            'identify the first substantive statement',
            'require the answer, result, or relevant blocker first',
          ],
        },
        {
          id: 'AG-02',
          requirement: 'Keep routine replies within their profile budget.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail a 181-word routine final without an override; accept a complete 180-word final.',
          subchecks: [
            'apply the trusted reply profile',
            'count visible prose',
            'honor an authorized override',
            'preserve completeness during review',
          ],
        },
        {
          id: 'AG-03',
          requirement: 'Address the reader as you and identify the actor.',
          sources: ['G-pronouns', 'F'],
          methods: ['heuristic', 'review'],
          acceptance:
            'Flag the operator in a direct reply; allow you and accurate first-person reporting.',
          subchecks: [
            'address the reader as you',
            'identify the acting subject',
          ],
        },
        {
          id: 'AG-04',
          requirement:
            'Report observable progress, decisions, blockers, or elapsed waiting evidence.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail invented activity; accept accurate task-linked waiting information.',
          subchecks: [
            'require a relevant update category',
            'bind progress to observable evidence',
            'report elapsed waiting evidence accurately',
          ],
        },
        {
          id: 'AG-05',
          requirement:
            'Avoid repeated updates without a new request, correction, or required heartbeat.',
          sources: ['F'],
          methods: ['deterministic', 'heuristic', 'review'],
          acceptance:
            'Flag duplicate reassurance; allow an answer to a new status request.',
          subchecks: [
            'detect repeated update content',
            'allow a new request',
            'allow a correction',
            'allow a required heartbeat',
          ],
        },
        {
          id: 'AG-06',
          requirement:
            'Remove unrequested closing offers, recaps, and celebration.',
          sources: ['G-tone', 'F'],
          methods: ['heuristic', 'review'],
          acceptance:
            'Flag an unnecessary offer to continue; accept an ending at the result.',
          subchecks: [
            'detect unrequested closing offers',
            'detect unrequested recaps',
            'detect unrequested celebration',
          ],
        },
        {
          id: 'AG-07',
          requirement:
            'Avoid rhetorical questions, invented contrasts, and self-praise.',
          sources: ['G-tone', 'F'],
          methods: ['heuristic', 'review'],
          acceptance:
            'Flag a filler contrast; allow a comparison you requested.',
          subchecks: [
            'detect rhetorical questions',
            'detect invented contrasts',
            'detect self-praise',
            'allow requested comparisons',
          ],
        },
        {
          id: 'AG-08',
          requirement: 'Apply readability defaults without medical profiling.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail diagnosis-based formatting state; accept universal defaults.',
          subchecks: [
            'apply universal readability defaults',
            'reject medical profiling state',
          ],
        },
        {
          id: 'AG-09',
          requirement: 'Omit decorative status emoji and excessive emphasis.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Fail an emoji-only state; accept a textual state and evidence.',
          subchecks: [
            'detect decorative status emoji',
            'detect excessive emphasis',
            'allow textual state and evidence',
          ],
        },
        {
          id: 'AG-10',
          requirement:
            'State the current action and next necessary action accurately.',
          sources: ['F'],
          methods: ['review'],
          acceptance:
            'Fail a claimed active publish when only planning; accept the actual action.',
          subchecks: [
            'verify the current action',
            'verify the next necessary action',
          ],
        },
        {
          id: 'AG-11',
          requirement:
            'Retain qualifications that affect a decision or result.',
          sources: ['F'],
          methods: ['review'],
          acceptance:
            'Fail omitted skipped coverage; accept a concise material limitation.',
          subchecks: [
            'identify material qualifications',
            'retain material qualifications',
          ],
        },
        {
          id: 'AG-12',
          requirement:
            'Do not repeat resolved questions or permission requests.',
          sources: ['F'],
          methods: ['deterministic', 'review'],
          acceptance:
            'Flag asking for the same accepted version again; allow a new consequential conflict.',
          subchecks: [
            'detect resolved questions',
            'detect resolved permission requests',
            'allow a new consequential conflict',
          ],
        },
      ],
    )
  })
})
