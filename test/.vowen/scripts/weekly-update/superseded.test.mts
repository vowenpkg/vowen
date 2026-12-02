import assert from 'node:assert/strict'
import test from 'node:test'

import {
  REQUIRED_LABELS,
  closingComment,
  isSuperseded,
  supersededPrNumbers,
} from '../../../../.vowen/scripts/weekly-update/superseded.mts'

test('REQUIRED_LABELS contains the automation label pair', () => {
  assert.deepEqual(REQUIRED_LABELS, ['dependencies', 'automation'])
})

test('isSuperseded requires non-rolling branch, bot author, and all required labels', () => {
  const basePr = {
    number: 42,
    headRefName: 'daily-deps-update-2026-01-01',
    labels: ['dependencies', 'automation'],
    authorIsBot: true,
  }

  assert.equal(isSuperseded(basePr, 'weekly-update'), true)
  assert.equal(
    isSuperseded(
      { ...basePr, labels: ['extra', 'automation', 'dependencies'] },
      'weekly-update',
    ),
    true,
  )

  assert.equal(
    isSuperseded({ ...basePr, headRefName: 'weekly-update' }, 'weekly-update'),
    false,
  )
  assert.equal(
    isSuperseded({ ...basePr, authorIsBot: false }, 'weekly-update'),
    false,
  )
  assert.equal(
    isSuperseded({ ...basePr, labels: ['dependencies'] }, 'weekly-update'),
    false,
  )
  assert.equal(
    isSuperseded({ ...basePr, labels: ['automation'] }, 'weekly-update'),
    false,
  )
  assert.equal(isSuperseded({ ...basePr, labels: [] }, 'weekly-update'), false)
})

test('supersededPrNumbers filters matching PRs and sorts numerically ascending', () => {
  const prs = [
    {
      number: 100,
      headRefName: 'deps/a',
      labels: ['dependencies', 'automation'],
      authorIsBot: true,
    },
    {
      number: 1,
      headRefName: 'weekly-update',
      labels: ['dependencies', 'automation'],
      authorIsBot: true,
    },
    {
      number: 2,
      headRefName: 'deps/b',
      labels: ['dependencies', 'automation'],
      authorIsBot: true,
    },
    {
      number: 5,
      headRefName: 'deps/human',
      labels: ['dependencies', 'automation'],
      authorIsBot: false,
    },
    {
      number: 10,
      headRefName: 'deps/c',
      labels: ['automation', 'dependencies'],
      authorIsBot: true,
    },
  ]

  assert.deepEqual(supersededPrNumbers(prs, 'weekly-update'), [2, 10, 100])
  assert.deepEqual(supersededPrNumbers([], 'weekly-update'), [])
})

test('closingComment references the rolling branch', () => {
  const comment = closingComment('weekly-update')
  assert.match(comment, /^Superseded by the rolling dependency PR\./)
  assert.match(comment, /`weekly-update` branch/)
})
