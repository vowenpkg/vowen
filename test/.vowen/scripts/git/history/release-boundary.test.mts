import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  findHistoryReleaseBoundary,
  type HistoryCommit,
  type HistoryReleaseTag,
} from '../../../../../.vowen/scripts/git/history/release-boundary.mts'

function tag(commitSha: string, name = `v-${commitSha}`): HistoryReleaseTag {
  return {
    ref: `refs/tags/${name}`,
    objectSha: `tag-${commitSha}`,
    commitSha,
  }
}

describe('findHistoryReleaseBoundary', () => {
  it('rejects shallow history', () => {
    const result = findHistoryReleaseBoundary({
      tip: 'c1',
      commits: [{ sha: 'c1', parents: [] }],
      tags: [tag('c1')],
      shallow: true,
      tagsVerified: true,
    })

    assert.deepEqual(result, {
      protectedTags: [],
      reason: 'Commit history is shallow.',
    })
  })

  it('rejects unverified release tags', () => {
    const result = findHistoryReleaseBoundary({
      tip: 'c1',
      commits: [{ sha: 'c1', parents: [] }],
      tags: [tag('c1')],
      shallow: false,
      tagsVerified: false,
    })

    assert.deepEqual(result, {
      protectedTags: [],
      reason: 'Release tags are not verified.',
    })
  })

  it('rejects when tip commit is missing', () => {
    const result = findHistoryReleaseBoundary({
      tip: 'missing',
      commits: [{ sha: 'c1', parents: [] }],
      tags: [tag('c1')],
      shallow: false,
      tagsVerified: true,
    })

    assert.deepEqual(result, {
      protectedTags: [],
      reason: 'Tip commit is missing.',
    })
  })

  it('rejects when reachable commit graph is incomplete', () => {
    const result = findHistoryReleaseBoundary({
      tip: 'c2',
      commits: [{ sha: 'c2', parents: ['c1'] }],
      tags: [],
      shallow: false,
      tagsVerified: true,
    })

    assert.deepEqual(result, {
      protectedTags: [],
      reason: 'Reachable commit graph is incomplete.',
    })
  })

  it('rejects when a published artifact source SHA is not reachable from tip', () => {
    const commits: HistoryCommit[] = [
      { sha: 'c1', parents: [] },
      { sha: 'c2', parents: ['c1'] },
      { sha: 'side', parents: [] },
    ]
    const result = findHistoryReleaseBoundary({
      tip: 'c2',
      commits,
      tags: [tag('c1')],
      sourceShas: ['side'],
      shallow: false,
      tagsVerified: true,
    })

    assert.deepEqual(result, {
      protectedTags: [],
      reason: 'A published artifact source SHA is not reachable from tip.',
    })
  })

  it('reports when no published release anchor is reachable from tip', () => {
    const commits: HistoryCommit[] = [
      { sha: 'c1', parents: [] },
      { sha: 'c2', parents: ['c1'] },
      { sha: 'other', parents: [] },
    ]
    const result = findHistoryReleaseBoundary({
      tip: 'c2',
      commits,
      tags: [tag('other')],
      shallow: false,
      tagsVerified: true,
    })

    assert.deepEqual(result, {
      protectedTags: [],
      reason: 'No published release anchor is reachable from tip.',
    })
  })

  it('rejects commit graphs containing a cycle on the first-parent chain', () => {
    const commits: HistoryCommit[] = [
      { sha: 'c1', parents: ['c2'] },
      { sha: 'c2', parents: ['c1'] },
    ]
    const result = findHistoryReleaseBoundary({
      tip: 'c2',
      commits,
      tags: [tag('c1')],
      shallow: false,
      tagsVerified: true,
    })

    assert.deepEqual(result, {
      protectedTags: [],
      reason: 'Commit graph contains a cycle.',
    })
  })

  it('finds the earliest first-parent boundary covering diamond merges, tags, and source SHAs', () => {
    const commits: HistoryCommit[] = [
      { sha: 'c1', parents: [] },
      { sha: 'c2', parents: ['c1'] },
      { sha: 'b1', parents: ['c1'] },
      { sha: 'b2', parents: ['b1'] },
      { sha: 'c3', parents: ['c2', 'b2'] },
      { sha: 'c4', parents: ['c3'] },
    ]
    const t1 = tag('c1', 'v1.0.0')
    const t2 = tag('b1', 'v1.1.0')
    const unreachableTag = tag('outside', 'v0.1.0')

    const result = findHistoryReleaseBoundary({
      tip: 'c4',
      commits,
      tags: [t1, t2, unreachableTag],
      sourceShas: ['b2'],
      shallow: false,
      tagsVerified: true,
    })

    assert.deepEqual(result, {
      boundary: 'c3',
      protectedTags: [t1, t2],
    })
  })

  it('finds boundary when only sourceShas are provided without protected tags', () => {
    const commits: HistoryCommit[] = [
      { sha: 'c1', parents: [] },
      { sha: 'c2', parents: ['c1'] },
      { sha: 'c3', parents: ['c2'] },
    ]

    const result = findHistoryReleaseBoundary({
      tip: 'c3',
      commits,
      tags: [],
      sourceShas: ['c2'],
      shallow: false,
      tagsVerified: true,
    })

    assert.deepEqual(result, {
      boundary: 'c2',
      protectedTags: [],
    })
  })
})
