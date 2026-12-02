import assert from 'node:assert/strict'
import test from 'node:test'

import { groupHistoryChanges } from '../../../../../.vowen/scripts/git/history/group.mts'
import type { HistoryChange } from '../../../../../.vowen/scripts/git/history/group.mts'

function makeCommit(
  overrides: Partial<HistoryChange> & { sha: string },
): HistoryChange {
  return {
    parents: ['p0'],
    tree: `tree-${overrides.sha}`,
    author: 'Alice <alice@example.com>',
    message: 'feat(core): change',
    files: ['src/core.ts'],
    ...overrides,
  }
}

test('groupHistoryChanges returns empty array for empty input', () => {
  assert.deepEqual(groupHistoryChanges([]), [])
})

test('groupHistoryChanges groups adjacent commits with matching concern, author, lineage, and overlapping files', () => {
  const c1 = makeCommit({
    sha: 'c1',
    parents: ['base'],
    message: 'feat(auth): add login\r\n\r\nInitial details.\r\n',
    files: ['src/auth.ts'],
  })
  const c2 = makeCommit({
    sha: 'c2',
    parents: ['c1'],
    message: 'feat(auth): handle token refresh\n\nMore details.\n',
    files: ['src/auth.ts', 'src/session.ts'],
  })
  const c3 = makeCommit({
    sha: 'c3',
    parents: ['c2'],
    message: 'feat(auth): validate session expiry',
    files: ['src/session.ts'],
  })

  const groups = groupHistoryChanges([c1, c2, c3])
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0]?.commits, [c1, c2, c3])
  assert.equal(groups[0]?.tree, 'tree-c3')
  assert.equal(
    groups[0]?.message,
    [
      'feat(auth): add login',
      'feat(auth): add login\r\n\r\nInitial details.',
      'feat(auth): handle token refresh\n\nMore details.',
      'feat(auth): validate session expiry',
    ].join('\n\n'),
  )
})

test('groupHistoryChanges keeps single-commit group message verbatim', () => {
  const solo = makeCommit({
    sha: 'c1',
    message: 'feat(ui): button\r\n\r\n',
  })

  const groups = groupHistoryChanges([solo])
  assert.equal(groups.length, 1)
  assert.equal(groups[0]?.message, 'feat(ui): button\r\n\r\n')
  assert.equal(groups[0]?.tree, 'tree-c1')
})

test('groupHistoryChanges separates commits when concern, author, parent, or files do not match', () => {
  const base = makeCommit({
    sha: 'c1',
    parents: ['root'],
    message: 'fix(api): first',
    files: ['src/a.ts'],
  })
  const diffConcern = makeCommit({
    sha: 'c2',
    parents: ['c1'],
    message: 'feat(api): second',
    files: ['src/a.ts'],
  })
  const diffAuthor = makeCommit({
    sha: 'c3',
    parents: ['c2'],
    author: 'Bob <bob@example.com>',
    message: 'feat(api): third',
    files: ['src/a.ts'],
  })
  const nonLinearParent = makeCommit({
    sha: 'c4',
    parents: ['other-sha'],
    author: 'Bob <bob@example.com>',
    message: 'feat(api): fourth',
    files: ['src/a.ts'],
  })
  const disjointFiles = makeCommit({
    sha: 'c5',
    parents: ['c4'],
    author: 'Bob <bob@example.com>',
    message: 'feat(api): fifth',
    files: ['src/b.ts'],
  })

  const groups = groupHistoryChanges([
    base,
    diffConcern,
    diffAuthor,
    nonLinearParent,
    disjointFiles,
  ])
  assert.equal(groups.length, 5)
})

test('groupHistoryChanges does not group root commits, merges, empty-file commits, breaking changes, or release/version commits', () => {
  const commits: HistoryChange[] = [
    makeCommit({
      sha: 'root',
      parents: [],
      message: 'feat(core): root',
      files: ['a.ts'],
    }),
    makeCommit({
      sha: 'merge',
      parents: ['root', 'side'],
      message: 'feat(core): merge',
      files: ['a.ts'],
    }),
    makeCommit({
      sha: 'empty-files',
      parents: ['merge'],
      message: 'feat(core): empty',
      files: [],
    }),
    makeCommit({
      sha: 'unscoped',
      parents: ['empty-files'],
      message: 'feat: unscoped',
      files: ['a.ts'],
    }),
    makeCommit({
      sha: 'breaking-space',
      parents: ['unscoped'],
      message: 'feat(core): api\n\nBREAKING CHANGE: dropped',
      files: ['a.ts'],
    }),
    makeCommit({
      sha: 'breaking-hyphen',
      parents: ['breaking-space'],
      message: 'feat(core): api2\n\nBREAKING-CHANGE: dropped',
      files: ['a.ts'],
    }),
    makeCommit({
      sha: 'release-scope',
      parents: ['breaking-hyphen'],
      message: 'chore(Release): tag',
      files: ['a.ts'],
    }),
    makeCommit({
      sha: 'version-scope',
      parents: ['release-scope'],
      message: 'chore(version): prep',
      files: ['a.ts'],
    }),
    makeCommit({
      sha: 'bump-version',
      parents: ['version-scope'],
      message: 'chore(deps): bump version to 2.0.0',
      files: ['a.ts'],
    }),
    makeCommit({
      sha: 'plain-follow',
      parents: ['bump-version'],
      message: 'feat(core): normal follow-up',
      files: ['a.ts'],
    }),
  ]

  const groups = groupHistoryChanges(commits)
  assert.equal(groups.length, commits.length)
})
