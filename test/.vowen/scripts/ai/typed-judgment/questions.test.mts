import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  createChoiceQuestion,
  createNoulQuestion,
  createScoreQuestion,
} from '../../../../../.vowen/scripts/ai/typed-judgment/questions.mts'

describe('typed-judgment questions', () => {
  it('creates noul questions with shorthand criteria or options', () => {
    const bare = createNoulQuestion('Is the diff safe?')
    assert.deepEqual(bare, {
      instructions: 'Is the diff safe?',
      statePaths: [],
      type: 'noul',
    })
    assert.equal(Object.isFrozen(bare), true)

    const shorthand = createNoulQuestion('Should this pass?', {
      false: 'Reject',
      true: 'Accept',
    })
    assert.deepEqual(shorthand, {
      criteria: { false: 'Reject', true: 'Accept' },
      instructions: 'Should this pass?',
      statePaths: [],
      type: 'noul',
    })

    const withOptions = createNoulQuestion('Should this pass?', {
      criteria: { false: 'No', true: 'Yes' },
      statePaths: ['diff.summary'],
    })
    assert.deepEqual(withOptions, {
      criteria: { false: 'No', true: 'Yes' },
      instructions: 'Should this pass?',
      statePaths: ['diff.summary'],
      type: 'noul',
    })

    const withPathsOnly = createNoulQuestion('Is it valid?', {
      statePaths: ['state.status'],
    })
    assert.deepEqual(withPathsOnly, {
      instructions: 'Is it valid?',
      statePaths: ['state.status'],
      type: 'noul',
    })
  })

  it('creates choice questions with optional openSet and statePaths', () => {
    const closed = createChoiceQuestion('Classify outcome', {
      fail: 'Build failed',
      pass: 'Build succeeded',
    })
    assert.equal(Object.getPrototypeOf(closed.criteria), null)
    assert.deepEqual(
      {
        ...closed,
        criteria: { ...closed.criteria },
      },
      {
        criteria: { fail: 'Build failed', pass: 'Build succeeded' },
        instructions: 'Classify outcome',
        statePaths: [],
        type: 'choice',
      },
    )

    const open = createChoiceQuestion(
      'Classify outcome',
      { other: 'Something else', pass: 'Build succeeded' },
      { openSet: true, statePaths: ['run.result'] },
    )
    assert.equal(Object.getPrototypeOf(open.criteria), null)
    assert.deepEqual(
      {
        ...open,
        criteria: { ...open.criteria },
      },
      {
        criteria: { other: 'Something else', pass: 'Build succeeded' },
        instructions: 'Classify outcome',
        openSet: true,
        statePaths: ['run.result'],
        type: 'choice',
      },
    )

    const explicitClosed = createChoiceQuestion(
      'Classify outcome',
      { fail: 'Build failed', pass: 'Build succeeded' },
      { openSet: false },
    )
    assert.equal('openSet' in explicitClosed, false)
  })

  it('creates score questions with default and custom statePaths', () => {
    const levels = [
      { label: 'low', score: 0, situation: 'Broken behavior' },
      { label: 'high', score: 1, situation: 'Clean behavior' },
    ] as const

    const basic = createScoreQuestion('Evaluate behavior quality', levels)
    assert.deepEqual(basic, {
      instructions: 'Evaluate behavior quality',
      levels: [...levels],
      statePaths: [],
      type: 'score',
    })

    const scoped = createScoreQuestion('Evaluate behavior quality', levels, {
      statePaths: ['metrics.health'],
    })
    assert.deepEqual(scoped, {
      instructions: 'Evaluate behavior quality',
      levels: [...levels],
      statePaths: ['metrics.health'],
      type: 'score',
    })
  })
})
