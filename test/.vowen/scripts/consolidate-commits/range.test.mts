import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RANGE_LOG_FORMAT,
  type RangeCommit,
  breakingChangeRefusal,
  conventionalCommitType,
  findBreakingCommits,
  findLessSpecificRegroups,
  isBreakingCommit,
  parseRangeCommits,
} from '../../../../.vowen/scripts/consolidate-commits/range.mts'

const FS = '\u001f'
const RS = '\u001e'

test('RANGE_LOG_FORMAT uses ASCII field and record separators', () => {
  assert.equal(RANGE_LOG_FORMAT, `--format=%H${FS}%s${FS}%b${RS}`)
})

test('parseRangeCommits parses records, skips blanks/missing shas, and defaults missing fields', () => {
  assert.deepEqual(parseRangeCommits(''), [])
  assert.deepEqual(parseRangeCommits(`   ${RS}${RS}\n`), [])

  const raw = [
    `${FS}missing sha${FS}body`,
    `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa${FS}feat: one${FS}line1\nline2`,
    `bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`,
    `cccccccccccccccccccccccccccccccccccccccc${FS}fix(cli): two${FS}`,
  ].join(RS)

  assert.deepEqual(parseRangeCommits(`${raw}${RS}`), [
    {
      body: 'line1\nline2',
      sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      subject: 'feat: one',
    },
    {
      body: '',
      sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      subject: '',
    },
    {
      body: '',
      sha: 'cccccccccccccccccccccccccccccccccccccccc',
      subject: 'fix(cli): two',
    },
  ])
})

test('isBreakingCommit and findBreakingCommits detect ! subjects and BREAKING footers', () => {
  const c1: RangeCommit = {
    body: '',
    sha: '1111111111111111',
    subject: 'feat!: drop legacy api',
  }
  const c2: RangeCommit = {
    body: '',
    sha: '2222222222222222',
    subject: 'refactor(core)!: change signature',
  }
  const c3: RangeCommit = {
    body: 'Details here.\n\nBREAKING CHANGE: removed flag',
    sha: '3333333333333333',
    subject: 'feat: update flags',
  }
  const c4: RangeCommit = {
    body: 'BREAKING-CHANGE: hyphenated footer',
    sha: '4444444444444444',
    subject: 'fix: adjust config',
  }
  const c5: RangeCommit = {
    body: 'Mentions BREAKING CHANGE: inline not at line start',
    sha: '5555555555555555',
    subject: 'chore: clean up',
  }

  assert.equal(isBreakingCommit(c1), true)
  assert.equal(isBreakingCommit(c2), true)
  assert.equal(isBreakingCommit(c3), true)
  assert.equal(isBreakingCommit(c4), true)
  assert.equal(isBreakingCommit(c5), false)

  assert.deepEqual(findBreakingCommits([c1, c5, c3]), [c1, c3])
  assert.deepEqual(findBreakingCommits([c5]), [])
})

test('breakingChangeRefusal returns undefined when none and formats refusal otherwise', () => {
  assert.equal(
    breakingChangeRefusal({
      base: 'base1234567890',
      breaking: [],
      workTip: 'tip1234567890',
    }),
    undefined,
  )

  const refusal = breakingChangeRefusal({
    base: 'base1234567890abcdef',
    breaking: [
      { body: '', sha: 'aaaa1111bbbb2222cccc', subject: 'feat!: one' },
      {
        body: 'BREAKING CHANGE: x',
        sha: 'dddd3333eeee4444ffff',
        subject: 'fix: two',
      },
    ],
    workTip: 'work9999888877776666',
  })
  assert.ok(refusal)
  assert.match(refusal, /carries 2 breaking-change commit\(s\)/)
  assert.match(refusal, /base12345678\.\.work99998888/)
  assert.match(refusal, /aaaa1111bbbb  feat!: one/)
  assert.match(refusal, /dddd3333eeee  fix: two/)
  assert.match(refusal, /--base aaaa1111bbbb/)
})

test('conventionalCommitType extracts leading type or returns undefined', () => {
  assert.equal(conventionalCommitType('feat: add thing'), 'feat')
  assert.equal(conventionalCommitType('fix(scope)!: bug'), 'fix')
  assert.equal(conventionalCommitType('Merge pull request #1'), undefined)
  assert.equal(conventionalCommitType('WIP'), undefined)
})

test('findLessSpecificRegroups flags semantic types absent from generated subjects', () => {
  const commits: RangeCommit[] = [
    { body: '', sha: '1', subject: 'feat: new endpoint' },
    { body: '', sha: '2', subject: 'fix(auth): token check' },
    { body: '', sha: '3', subject: 'perf: faster hash' },
    { body: '', sha: '4', subject: 'revert: undo bad change' },
    { body: '', sha: '5', subject: 'security: patch xss' },
    { body: '', sha: '6', subject: 'chore: format files' },
    { body: '', sha: '7', subject: 'unconventional subject' },
  ]

  const flagged = findLessSpecificRegroups(commits, [
    'chore(api): regroup',
    'fix(auth): regroup',
    'non-conventional generated subject',
  ])

  assert.deepEqual(
    flagged.map(c => c.sha),
    ['1', '3', '4', '5'],
  )
})
