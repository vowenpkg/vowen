import assert from 'node:assert/strict'
import test from 'node:test'

import {
  COMMIT_FIELD_SEP,
  COMMIT_LOG_FORMAT,
  COMMIT_RECORD_SEP,
  changelogCommitBumpLevel,
  changelogVersionHint,
  isPrereleaseVersion,
  nextChangelogVersion,
  parseChangelogCommit,
  parseChangelogCommits,
  resolveChangelogBumpBase,
} from '../../../../.vowen/scripts/changelog/commits.mts'

test('COMMIT_LOG_FORMAT includes field and record separators', () => {
  assert.equal(COMMIT_FIELD_SEP, '\x1f')
  assert.equal(COMMIT_RECORD_SEP, '\x1e')
  assert.equal(
    COMMIT_LOG_FORMAT,
    `%H${COMMIT_FIELD_SEP}%s${COMMIT_FIELD_SEP}%b${COMMIT_RECORD_SEP}`,
  )
})

test('parseChangelogCommit parses valid, scoped, and breaking commits', () => {
  assert.deepEqual(parseChangelogCommit('abc123', 'feat: add support', ''), {
    breaking: false,
    description: 'add support',
    hash: 'abc123',
    scope: undefined,
    type: 'feat',
  })

  assert.deepEqual(
    parseChangelogCommit('def456', '  fix( cli ):  trim spacing  ', ''),
    {
      breaking: false,
      description: 'trim spacing',
      hash: 'def456',
      scope: 'cli',
      type: 'fix',
    },
  )

  assert.deepEqual(
    parseChangelogCommit('ghi789', 'refactor(api)!: drop v1', ''),
    {
      breaking: true,
      description: 'drop v1',
      hash: 'ghi789',
      scope: 'api',
      type: 'refactor',
    },
  )

  assert.deepEqual(
    parseChangelogCommit(
      'jkl012',
      'feat: new config',
      'Details here\nBREAKING CHANGE: old config removed',
    ),
    {
      breaking: true,
      description: 'new config',
      hash: 'jkl012',
      scope: undefined,
      type: 'feat',
    },
  )

  assert.equal(
    parseChangelogCommit('mno345', 'Merge branch main', ''),
    undefined,
  )
  assert.equal(parseChangelogCommit('pqr678', '', ''), undefined)
})

test('parseChangelogCommits parses records, skips blanks and non-conventional commits', () => {
  const raw = [
    '',
    '   ',
    `h1${COMMIT_FIELD_SEP}feat(ui): render card${COMMIT_FIELD_SEP}`,
    `h2${COMMIT_FIELD_SEP}not conventional${COMMIT_FIELD_SEP}body`,
    `h3${COMMIT_FIELD_SEP}fix: patch leak`,
    'h4',
  ].join(COMMIT_RECORD_SEP)

  assert.deepEqual(parseChangelogCommits(raw), [
    {
      breaking: false,
      description: 'render card',
      hash: 'h1',
      scope: 'ui',
      type: 'feat',
    },
    {
      breaking: false,
      description: 'patch leak',
      hash: 'h3',
      scope: undefined,
      type: 'fix',
    },
  ])

  assert.deepEqual(parseChangelogCommits(''), [])
})

test('changelogCommitBumpLevel computes major, minor, patch, or undefined', () => {
  assert.equal(changelogCommitBumpLevel([]), undefined)
  assert.equal(
    changelogCommitBumpLevel([
      {
        breaking: false,
        description: 'update readme',
        hash: '1',
        scope: undefined,
        type: 'docs',
      },
      {
        breaking: false,
        description: 'tidy ci',
        hash: '2',
        scope: 'ci',
        type: 'chore',
      },
    ]),
    undefined,
  )
  assert.equal(
    changelogCommitBumpLevel([
      {
        breaking: false,
        description: 'fix bug',
        hash: '1',
        scope: undefined,
        type: 'fix',
      },
    ]),
    'patch',
  )
  assert.equal(
    changelogCommitBumpLevel([
      {
        breaking: false,
        description: 'speed up',
        hash: '1',
        scope: undefined,
        type: 'perf',
      },
      {
        breaking: false,
        description: 'undo',
        hash: '2',
        scope: undefined,
        type: 'revert',
      },
    ]),
    'patch',
  )
  assert.equal(
    changelogCommitBumpLevel([
      {
        breaking: false,
        description: 'fix bug',
        hash: '1',
        scope: undefined,
        type: 'fix',
      },
      {
        breaking: false,
        description: 'add feature',
        hash: '2',
        scope: undefined,
        type: 'feat',
      },
    ]),
    'minor',
  )
  assert.equal(
    changelogCommitBumpLevel([
      {
        breaking: false,
        description: 'add feature',
        hash: '1',
        scope: undefined,
        type: 'feat',
      },
      {
        breaking: true,
        description: 'drop old flag',
        hash: '2',
        scope: undefined,
        type: 'chore',
      },
    ]),
    'major',
  )
})

test('changelogVersionHint extracts core version only for prereleases', () => {
  assert.equal(changelogVersionHint('1.2.3-alpha.1'), '1.2.3')
  assert.equal(changelogVersionHint('1.2.3'), undefined)
  assert.equal(changelogVersionHint('not-semver'), undefined)
})

test('nextChangelogVersion increments major, minor, or patch and handles invalid input', () => {
  assert.equal(nextChangelogVersion('1.2.3', 'major'), '2.0.0')
  assert.equal(nextChangelogVersion('1.2.3', 'minor'), '1.3.0')
  assert.equal(nextChangelogVersion('1.2.3', 'patch'), '1.2.4')
  assert.equal(nextChangelogVersion('invalid', 'major'), '1.0.0')
  assert.equal(nextChangelogVersion('invalid', 'minor'), '0.1.0')
  assert.equal(nextChangelogVersion('invalid', 'patch'), '0.0.1')
})

test('resolveChangelogBumpBase picks max released version or strips manifest prerelease/build', () => {
  assert.equal(
    resolveChangelogBumpBase({
      manifestVersion: '1.0.0',
      publishedVersion: '1.2.0',
      tagVersion: 'v1.5.0',
    }),
    '1.5.0',
  )
  assert.equal(
    resolveChangelogBumpBase({
      manifestVersion: '1.0.0',
      publishedVersion: '2.1.0',
      tagVersion: 'v1.9.0',
    }),
    '2.1.0',
  )
  assert.equal(
    resolveChangelogBumpBase({
      manifestVersion: '2.3.4-beta.1+build.9',
    }),
    '2.3.4',
  )
})

test('isPrereleaseVersion detects prerelease identifiers', () => {
  assert.equal(isPrereleaseVersion('1.0.0-rc.1'), true)
  assert.equal(isPrereleaseVersion('1.0.0'), false)
  assert.equal(isPrereleaseVersion('invalid'), false)
})
