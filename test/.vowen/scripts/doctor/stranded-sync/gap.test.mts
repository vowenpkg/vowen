import assert from 'node:assert/strict'
import test from 'node:test'

import {
  detectStrandedSync,
  formatStrandedSyncFinding,
  parseStrandedOutput,
  strandedBailReason,
  stripLoggerPrefix,
} from '../../../../../.vowen/scripts/doctor/stranded-sync/gap.mts'

test('stripLoggerPrefix strips ANSI escapes and leading logger glyphs', () => {
  assert.equal(
    stripLoggerPrefix('\x1b[94mℹ\x1b[39m [repo] stranded local commits (1):'),
    '[repo] stranded local commits (1):',
  )
  assert.equal(
    stripLoggerPrefix('⚠ [repo] not cleaning up: dirty tree'),
    '[repo] not cleaning up: dirty tree',
  )
  assert.equal(stripLoggerPrefix('plain line'), 'plain line')
})

test('parseStrandedOutput parses commits, worktrees, bail reasons, and terminators', () => {
  const output = [
    '',
    'ignored preamble line',
    '\x1b[94mℹ\x1b[39m [repo] stranded local commits (2):',
    '  abc123456789  chore(vowen): sync template@deadbeef',
    '  def987654321  chore(vowen): sync template@cafebabe',
    '⚠ [repo] stranded worktrees (1):',
    '  chore/vowen-deadbeef  /tmp/wt-1',
    '[repo] --dry-run: nothing applied.',
    'ignored trailing line after dry-run',
  ].join('\r\n')

  assert.deepEqual(parseStrandedOutput(output), {
    bailReason: undefined,
    strandedCommits: [
      'abc123456789  chore(vowen): sync template@deadbeef',
      'def987654321  chore(vowen): sync template@cafebabe',
    ],
    strandedWorktrees: ['chore/vowen-deadbeef  /tmp/wt-1'],
  })
})

test('parseStrandedOutput handles bail line and clean output', () => {
  const bailed = [
    '[repo] stranded local commits (1):',
    '[repo] not cleaning up: non-sync commit present',
    'should not be collected after bail',
  ].join('\n')

  assert.deepEqual(parseStrandedOutput(bailed), {
    bailReason: 'non-sync commit present',
    strandedCommits: [],
    strandedWorktrees: [],
  })

  const clean = [
    '[repo] stranded local commits (0):',
    'no stranded sync artifacts found.',
    'post-clean line',
  ].join('\n')

  assert.deepEqual(parseStrandedOutput(clean), {
    bailReason: undefined,
    strandedCommits: [],
    strandedWorktrees: [],
  })
})

test('strandedBailReason allows sync commits and blank entries, rejects non-sync commits', () => {
  assert.equal(strandedBailReason([]), undefined)
  assert.equal(
    strandedBailReason([
      '   ',
      'abc1234 chore(vowen): sync template@0123456789abcdef',
    ]),
    undefined,
  )

  assert.equal(
    strandedBailReason([
      'abc1234 chore(vowen): sync template@deadbeef',
      '0123456789abcdef1234 feat: real user work',
    ]),
    'non-sync commit 0123456789ab present locally — not safe to auto-clean',
  )

  const longSubject =
    'feat: some unprefixed subject that exceeds forty characters in length'
  assert.equal(
    strandedBailReason([longSubject]),
    `non-sync commit ${longSubject.slice(0, 40)} present locally — not safe to auto-clean`,
  )
})

test('detectStrandedSync returns undefined on bail or clean output, finding when stranded', () => {
  assert.equal(
    detectStrandedSync('no stranded sync artifacts found.'),
    undefined,
  )
  assert.equal(
    detectStrandedSync(
      '[repo] stranded local commits (1):\nabc1234 chore(vowen): sync template@deadbeef\n[repo] not cleaning up: dirty',
    ),
    undefined,
  )

  const finding = detectStrandedSync(
    '[repo] stranded worktrees (1):\nchore/vowen-123  /tmp/wt',
  )
  assert.ok(finding)
  assert.equal(finding.fixable, false)
  assert.match(finding.what, /0 commit\(s\), 1 worktree\(s\)/)
  assert.match(finding.saw, /1 stranded sync artifact\(s\) detected:/)
  assert.match(finding.saw, /Stranded worktrees:\n  chore\/vowen-123/)
  assert.doesNotMatch(finding.saw, /Stranded commits:/)
})

test('formatStrandedSyncFinding formats commits-only and combined reports', () => {
  const commitsOnly = formatStrandedSyncFinding({
    bailReason: undefined,
    strandedCommits: ['abc123 chore(vowen): sync template@111'],
    strandedWorktrees: [],
  })
  assert.equal(commitsOnly.fixable, false)
  assert.equal(
    commitsOnly.where,
    'scripts/repo/cleanup-stranded.mts --target . --dry-run',
  )
  assert.match(commitsOnly.what, /1 commit\(s\), 0 worktree\(s\)/)
  assert.match(commitsOnly.saw, /Stranded commits:\n  abc123/)
  assert.doesNotMatch(commitsOnly.saw, /Stranded worktrees:/)
  assert.match(commitsOnly.fix, /cleanup-stranded\.mts --target \./)
  assert.match(commitsOnly.wanted, /no local-only chore\(vowen\): sync commits/)

  const both = formatStrandedSyncFinding({
    bailReason: undefined,
    strandedCommits: ['abc123 commit'],
    strandedWorktrees: ['wt-1'],
  })
  assert.match(both.what, /1 commit\(s\), 1 worktree\(s\)/)
  assert.match(both.saw, /2 stranded sync artifact\(s\) detected:/)
  assert.match(both.saw, /Stranded commits:/)
  assert.match(both.saw, /Stranded worktrees:/)
})
