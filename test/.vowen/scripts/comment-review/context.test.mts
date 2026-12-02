import assert from 'node:assert/strict'
import test from 'node:test'

import { commentContext } from '../../../../.vowen/scripts/comment-review/context.mts'
import type { CommentUnit } from '../../../../.vowen/scripts/comment-review/types.mts'

function makeUnit(line: number): CommentUnit {
  return {
    attachment: 'statement',
    column: 1,
    endColumn: 10,
    endLine: line,
    endOffset: 10,
    extraction: 'fallback',
    kind: 'line',
    language: 'typescript',
    line,
    offset: 0,
    path: 'sample.ts',
    protected: false,
    snapshotHash: 'hash',
    text: 'note',
  }
}

test('commentContext slices surrounding lines using default and custom radius', () => {
  const lines = Array.from({ length: 25 }, (_, index) => `line-${index + 1}`)
  const source = lines.join('\r\n')

  const defaultEvidence = commentContext(makeUnit(12), source)
  assert.equal(defaultEvidence.length, 17)
  assert.equal(defaultEvidence[0]?.id, 'L4')
  assert.equal(defaultEvidence[0]?.text, 'line-4')
  assert.equal(defaultEvidence.at(-1)?.id, 'L20')
  assert.equal(Object.getPrototypeOf(defaultEvidence[0]), null)

  const nearStart = commentContext(makeUnit(1), source, { radius: 2 })
  assert.deepEqual(
    nearStart.map(item => item.id),
    ['L1', 'L2', 'L3'],
  )

  const nearEnd = commentContext(makeUnit(25), source, { radius: 1 })
  assert.deepEqual(
    nearEnd.map(item => item.id),
    ['L24', 'L25'],
  )

  const singleLine = commentContext(makeUnit(5), source, { radius: 0 })
  assert.deepEqual(
    singleLine.map(item => ({ id: item.id, text: item.text })),
    [{ id: 'L5', text: 'line-5' }],
  )
})

test('commentContext truncates lines longer than 1024 characters', () => {
  const longLine = 'a'.repeat(1500)
  const evidence = commentContext(makeUnit(1), `${longLine}\nsecond`, {
    radius: 1,
  })
  assert.equal(evidence.length, 2)
  assert.equal(evidence[0]?.text.length, 1024)
  assert.equal(evidence[1]?.text, 'second')
})
