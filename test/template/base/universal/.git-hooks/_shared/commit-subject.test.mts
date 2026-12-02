import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  commitSubject,
  commitSubjectVerdict,
  isPlaceholderSubject,
} from '../../../../../../template/base/universal/.git-hooks/_shared/commit-subject.mts'

test('commitSubject skips leading blank and comment lines', () => {
  assert.equal(commitSubject(''), '')
  assert.equal(commitSubject('\n\n# comment\n  # indented comment\n'), '')
  assert.equal(
    commitSubject('# header\r\n\r\n  feat: real subject  \r\n\r\nbody line'),
    'feat: real subject',
  )
})

test('commitSubjectVerdict distinguishes empty, placeholder, and ok subjects', () => {
  assert.equal(commitSubjectVerdict(''), 'empty')
  assert.equal(commitSubjectVerdict('   '), 'empty')
  assert.equal(commitSubjectVerdict('.'), 'empty')

  for (const subject of [
    '..',
    'WIP',
    'wip.',
    'Initial Commit',
    '  Temp.  ',
    'fix',
    'updates',
  ]) {
    assert.equal(commitSubjectVerdict(subject), 'placeholder', subject)
  }

  for (const subject of [
    'feat: implement subject check',
    'fix parser edge case',
  ]) {
    assert.equal(commitSubjectVerdict(subject), 'ok', subject)
  }
})

test('isPlaceholderSubject returns true only for unusable subjects', () => {
  assert.equal(isPlaceholderSubject(''), true)
  assert.equal(isPlaceholderSubject('wip'), true)
  assert.equal(isPlaceholderSubject('docs: document hook flow'), false)
})
