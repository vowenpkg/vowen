import assert from 'node:assert/strict'
import test from 'node:test'

import {
  detectDivergedMain,
  detectRemovableWorktrees,
  detectUnsignedCommits,
  formatDivergedMainFinding,
  formatRemovableWorktreesFinding,
  formatUnsignedCommitsFinding,
  parseWorktrees,
} from '../../../../../.vowen/scripts/doctor/git/gap.mts'

test('detectUnsignedCommits returns undefined when empty or all commits have valid signatures', () => {
  assert.equal(detectUnsignedCommits(''), undefined)
  assert.equal(
    detectUnsignedCommits('   \n\r\nmalformed-line-no-tab\n'),
    undefined,
  )
  assert.equal(
    detectUnsignedCommits(
      [
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\tG',
        'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\tU',
        'cccccccccccccccccccccccccccccccccccccccc\tX',
        'dddddddddddddddddddddddddddddddddddddddd\tY',
        'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee\tR',
        '\tN',
      ].join('\n'),
    ),
    undefined,
  )
})

test('detectUnsignedCommits flags B, E, and N commits with 12-char SHAs', () => {
  const log = [
    '111111111111aaaa\tG',
    '222222222222bbbb\tN',
    '333333333333cccc\tE',
    '444444444444dddd\tB',
  ].join('\r\n')

  const finding = detectUnsignedCommits(log)
  assert.ok(finding)
  assert.equal(finding.fixable, false)
  assert.equal(
    finding.where,
    'git log origin/<default>..HEAD (unpushed commits)',
  )
  assert.equal(
    finding.what,
    'Unsigned commits on default branch: 3 commit(s) lack a valid signature',
  )
  assert.equal(
    finding.saw,
    'unsigned commit(s) in origin/<default>..HEAD: 222222222222, 333333333333, 444444444444',
  )
  assert.match(finding.fix, /git rebase --exec/)
})

test('formatUnsignedCommitsFinding formats finding directly', () => {
  const finding = formatUnsignedCommitsFinding(['abc123def456'])
  assert.equal(finding.fixable, false)
  assert.match(finding.what, /1 commit\(s\)/)
  assert.match(finding.saw, /abc123def456/)
})

test('detectDivergedMain handles ahead-only, squashHistory, and diverged states', () => {
  assert.equal(detectDivergedMain(3, 0), undefined)
  assert.equal(detectDivergedMain(0, -1), undefined)
  assert.equal(detectDivergedMain(2, 4, { squashHistory: true }), undefined)

  const finding = detectDivergedMain(2, 5, { squashHistory: false })
  assert.ok(finding)
  assert.equal(finding.fixable, false)
  assert.equal(
    finding.what,
    'Diverged default branch: local is 5 commit(s) behind origin',
  )
  assert.equal(
    finding.saw,
    'local branch is 2 ahead and 5 behind origin/<default> — diverged, not fast-forwardable',
  )
  assert.match(finding.fix, /--last 2 --push --local/)

  assert.deepEqual(detectDivergedMain(1, 1), formatDivergedMainFinding(1, 1))
})

test('parseWorktrees skips main worktree and detached worktrees and parses secondary branches', () => {
  assert.deepEqual(parseWorktrees(''), [])

  const porcelain = [
    'worktree /repo',
    'HEAD 1111111111111111111111111111111111111111',
    'branch refs/heads/main',
    '',
    'worktree /repo/.wt/detached',
    'HEAD 2222222222222222222222222222222222222222',
    'detached',
    '',
    'worktree /repo/.wt/sync-1',
    'HEAD 3333333333333333333333333333333333333333',
    'branch refs/heads/chore/vowen-deadbeef',
    '',
    'worktree /repo/.wt/feature',
    'HEAD 4444444444444444444444444444444444444444',
    'branch refs/heads/feat/my-branch',
  ].join('\r\n')

  assert.deepEqual(parseWorktrees(porcelain), [
    { branch: 'chore/vowen-deadbeef', path: '/repo/.wt/sync-1' },
    { branch: 'feat/my-branch', path: '/repo/.wt/feature' },
  ])
})

test('detectRemovableWorktrees flags only chore/vowen-<hex> branches', () => {
  const none = [
    'worktree /repo',
    'HEAD 1111',
    'branch refs/heads/main',
    '',
    'worktree /repo/.wt/feature',
    'HEAD 2222',
    'branch refs/heads/feat/other',
    '',
    'worktree /repo/.wt/nonhex',
    'HEAD 3333',
    'branch refs/heads/chore/vowen-nothex',
  ].join('\n')
  assert.equal(detectRemovableWorktrees(none), undefined)

  const some = [
    'worktree /repo',
    'HEAD 1111',
    'branch refs/heads/main',
    '',
    'worktree /repo/.wt/sync-a',
    'HEAD 2222',
    'branch refs/heads/chore/vowen-0123abcd',
    '',
    'worktree /repo/.wt/sync-b',
    'HEAD 3333',
    'branch refs/heads/chore/vowen-fedcba98',
  ].join('\n')

  const finding = detectRemovableWorktrees(some)
  assert.ok(finding)
  assert.deepEqual(
    finding,
    formatRemovableWorktreesFinding([
      { branch: 'chore/vowen-0123abcd', path: '/repo/.wt/sync-a' },
      { branch: 'chore/vowen-fedcba98', path: '/repo/.wt/sync-b' },
    ]),
  )
  assert.equal(finding.fixable, false)
  assert.equal(finding.where, 'git worktree list --porcelain')
  assert.equal(
    finding.what,
    'Removable sync worktrees: 2 superseded worktree(s) detected',
  )
  assert.match(finding.saw, /chore\/vowen-0123abcd {2}\/repo\/\.wt\/sync-a/)
  assert.match(finding.fix, /cleanup-stranded\.mts/)
})
