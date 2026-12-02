import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  classifyAttribution,
  findUntaggedReverts,
  isRevertSubject,
} from '../../../../.vowen/scripts/auditing-history/patch-id.mts'
import type { WindowCommit } from '../../../../.vowen/scripts/auditing-history/types.mts'

function makeCommit(overrides: Partial<WindowCommit> = {}): WindowCommit {
  return {
    sha: 'abc1234',
    subject: 'feat: sample change',
    authorName: 'Alice',
    authorEmail: 'alice@example.com',
    when: '2026-11-28T12:00:00.000Z',
    isRevertTagged: false,
    patchId: 'patch-1',
    ...overrides,
  }
}

describe('classifyAttribution', () => {
  it('returns cross-author when author emails differ', () => {
    const a = makeCommit({ authorEmail: 'alice@example.com' })
    const b = makeCommit({ authorEmail: 'bob@example.com' })
    assert.equal(classifyAttribution(a, b), 'cross-author')
  })

  it('returns same-session when same author commits within 6 hours', () => {
    const a = makeCommit({ when: '2026-11-28T10:00:00.000Z' })
    const b = makeCommit({ when: '2026-11-28T15:59:59.000Z' })
    assert.equal(classifyAttribution(a, b), 'same-session')
  })

  it('returns same-session at exact 6 hour boundary and regardless of order', () => {
    const a = makeCommit({ when: '2026-11-28T18:00:00.000Z' })
    const b = makeCommit({ when: '2026-11-28T12:00:00.000Z' })
    assert.equal(classifyAttribution(a, b), 'same-session')
  })

  it('returns cross-session when same author commits more than 6 hours apart', () => {
    const a = makeCommit({ when: '2026-11-28T10:00:00.000Z' })
    const b = makeCommit({ when: '2026-11-28T16:00:00.001Z' })
    assert.equal(classifyAttribution(a, b), 'cross-session')
  })
})

describe('findUntaggedReverts', () => {
  it('returns empty array for empty input or commits without patchId', () => {
    assert.deepEqual(findUntaggedReverts([]), [])
    assert.deepEqual(
      findUntaggedReverts([
        makeCommit({ sha: 'c1', patchId: undefined }),
        makeCommit({ sha: 'c2', patchId: undefined }),
      ]),
      [],
    )
  })

  it('pairs untagged commits sharing a patchId and computes attribution', () => {
    const orig = makeCommit({
      sha: 'c1',
      authorEmail: 'alice@example.com',
      when: '2026-11-28T10:00:00.000Z',
      patchId: 'pid-1',
    })
    const noise = makeCommit({
      sha: 'c2',
      patchId: undefined,
    })
    const other = makeCommit({
      sha: 'c3',
      patchId: 'pid-2',
    })
    const undo = makeCommit({
      sha: 'c4',
      authorEmail: 'bob@example.com',
      when: '2026-11-28T10:05:00.000Z',
      isRevertTagged: false,
      patchId: 'pid-1',
    })

    const pairs = findUntaggedReverts([orig, noise, other, undo])
    assert.deepEqual(pairs, [
      {
        kind: 'untagged-revert',
        original: orig,
        undo,
        attribution: 'cross-author',
      },
    ])
  })

  it('skips revert-tagged undo and re-arms on subsequent same-patchId commits', () => {
    const c1 = makeCommit({
      sha: 'c1',
      when: '2026-11-28T01:00:00.000Z',
      patchId: 'pid-a',
    })
    const c2TaggedUndo = makeCommit({
      sha: 'c2',
      when: '2026-11-28T02:00:00.000Z',
      isRevertTagged: true,
      patchId: 'pid-a',
    })
    const c3Reapply = makeCommit({
      sha: 'c3',
      when: '2026-11-28T03:00:00.000Z',
      patchId: 'pid-a',
    })
    const c4UntaggedUndo = makeCommit({
      sha: 'c4',
      when: '2026-11-28T12:00:00.000Z',
      isRevertTagged: false,
      patchId: 'pid-a',
    })

    const pairs = findUntaggedReverts([
      c1,
      c2TaggedUndo,
      c3Reapply,
      c4UntaggedUndo,
    ])
    assert.deepEqual(pairs, [
      {
        kind: 'untagged-revert',
        original: c3Reapply,
        undo: c4UntaggedUndo,
        attribution: 'cross-session',
      },
    ])
  })
})

describe('isRevertSubject', () => {
  it('matches conventional revert prefixes case-insensitively with optional scope, bang, and leading whitespace', () => {
    assert.equal(isRevertSubject('revert: undo change'), true)
    assert.equal(isRevertSubject('Revert: undo change'), true)
    assert.equal(isRevertSubject('REVERT(auth): drop token check'), true)
    assert.equal(isRevertSubject('revert!: breaking undo'), true)
    assert.equal(isRevertSubject('revert(core/api)!: undo v2'), true)
    assert.equal(isRevertSubject('  revert: indented subject'), true)
  })

  it('rejects non-revert subjects and malformed prefixes', () => {
    assert.equal(isRevertSubject(''), false)
    assert.equal(isRevertSubject('feat: revert previous change'), false)
    assert.equal(isRevertSubject('reverted: old change'), false)
    assert.equal(isRevertSubject('revert without colon'), false)
    assert.equal(isRevertSubject('revert : space before colon'), false)
    assert.equal(isRevertSubject('revert(unclosed: missing paren'), false)
  })
})
