import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { BrewTapPin } from '../../../../.vowen/scripts/constants/brew-tap-pins.mts'
import {
  advanceTapPins,
  brewTapPinsPath,
  brewfilePath,
  buildUntilCutoff,
  checkBrewToolAges,
  commitsApiPath,
  daysBetween,
  dedupeBrewTools,
  findBrewToolSites,
  findManifestBrewSites,
  isBrewScanFile,
  isUnderSoak,
  isUnquotedPosition,
  isValidBrewToken,
  joinLineContinuations,
  parseBrewInstallCommands,
  parseBrewInstallStatement,
  parseBrewfile,
  parseCommitDate,
  parsePinFromCommitsResponse,
  renderBrewTapPinsFile,
  renderBrewfile,
  splitShellStatements,
  stripLineComment,
  tapFileCandidates,
} from '../../../../.vowen/scripts/update/brew-parse.mts'

test('isValidBrewToken validates plain and tap-qualified brew tokens', () => {
  assert.equal(isValidBrewToken('pnpm'), true)
  assert.equal(isValidBrewToken('foo/bar/baz-1.2_a+b@3'), true)
  assert.equal(isValidBrewToken('owner/tap'), true)
  assert.equal(isValidBrewToken(''), false)
  assert.equal(isValidBrewToken('-flag'), false)
  assert.equal(isValidBrewToken('UPPER'), false)
  assert.equal(isValidBrewToken('a/b/c/d'), false)
})

test('isUnquotedPosition tracks single and double quotes accurately', () => {
  assert.equal(isUnquotedPosition('brew install jq '), true)
  assert.equal(isUnquotedPosition('echo "it\'s open'), false)
  assert.equal(isUnquotedPosition('echo \'say "hi"\' '), true)
  assert.equal(isUnquotedPosition("echo 'unclosed"), false)
  assert.equal(isUnquotedPosition('echo "closed"'), true)
})

test('joinLineContinuations splices LF and CRLF backslash continuations', () => {
  assert.equal(
    joinLineContinuations('brew install \\\njq \\\r\ngh'),
    'brew install jq gh',
  )
  assert.equal(joinLineContinuations('brew install jq'), 'brew install jq')
})

test('stripLineComment removes unquoted # and // comments while keeping URLs and quoted text', () => {
  assert.equal(stripLineComment('# whole line'), '')
  assert.equal(stripLineComment('// js style'), '')
  assert.equal(
    stripLineComment('brew install jq # trailing'),
    'brew install jq ',
  )
  assert.equal(
    stripLineComment('brew install jq\t// tab comment'),
    'brew install jq\t',
  )
  assert.equal(
    stripLineComment('curl https://example.com/a#b'),
    'curl https://example.com/a',
  )
  assert.equal(
    stripLineComment('echo "https://example.com # keep" // drop'),
    'echo "https://example.com # keep" ',
  )
  assert.equal(stripLineComment("echo 'keep // too'"), "echo 'keep // too'")
})

test('splitShellStatements splits only on unquoted separators', () => {
  assert.deepEqual(
    splitShellStatements(
      'brew install jq && (brew install gh; echo "a|b&c") | cat\necho \'x;y\'',
    ),
    [
      'brew install jq ',
      '',
      ' ',
      'brew install gh',
      ' echo "a|b&c"',
      ' ',
      ' cat',
      "echo 'x;y'",
    ],
  )
})

test('parseBrewInstallStatement parses prefixes, flags, redirections, and rejects non-leading brew', () => {
  assert.deepEqual(parseBrewInstallStatement(''), [])
  assert.deepEqual(parseBrewInstallStatement('echo brew install jq'), [])
  assert.deepEqual(parseBrewInstallStatement('brew upgrade jq'), [])
  assert.deepEqual(
    parseBrewInstallStatement(
      'sudo env HOME=/tmp brew install --quiet jq --cask iterm2 --formula gh --not-valid INVALID > out.log',
    ),
    [
      { cask: false, explicit: false, name: 'jq' },
      { cask: true, explicit: true, name: 'iterm2' },
      { cask: false, explicit: false, name: 'gh' },
    ],
  )
  assert.deepEqual(
    parseBrewInstallStatement('run: brew install --casks raycast 2>&1'),
    [{ cask: true, explicit: true, name: 'raycast' }],
  )
})

test('parseBrewInstallCommands processes multi-line shell scripts with continuations and comments', () => {
  const script = [
    '# comment brew install ignored',
    'HOMEBREW_NO_AUTO_UPDATE=1 brew install \\\r\n  jq \\',
    '  gh # inline comment',
    'echo "brew install fake" && brew install --cask font-fira-code',
  ].join('\n')
  assert.deepEqual(parseBrewInstallCommands(script), [
    { cask: false, explicit: false, name: 'jq' },
    { cask: false, explicit: false, name: 'gh' },
    { cask: true, explicit: true, name: 'font-fira-code' },
  ])
})

test('parseBrewfile extracts explicit brew and cask entries', () => {
  const content = [
    '# comment',
    'tap "homebrew/cask"',
    'brew "ripgrep"',
    "cask 'iterm2'",
    'mas "Xcode", id: 497799835',
  ].join('\n')
  assert.deepEqual(parseBrewfile(content), [
    { cask: false, explicit: true, name: 'ripgrep' },
    { cask: true, explicit: true, name: 'iterm2' },
  ])
})

test('dedupeBrewTools prefers explicit entries and sorts by name', () => {
  const deduped = dedupeBrewTools([
    { cask: false, explicit: false, name: 'zeta' },
    { cask: false, explicit: true, name: 'zeta' },
    { cask: false, explicit: false, name: 'zeta' },
    { cask: true, explicit: true, name: 'alpha' },
    { cask: false, explicit: false, name: 'alpha' },
  ])
  assert.deepEqual(deduped, [
    { cask: true, explicit: true, name: 'alpha' },
    { cask: false, explicit: false, name: 'alpha' },
    { cask: false, explicit: true, name: 'zeta' },
  ])
})

test('tapFileCandidates and commitsApiPath build tap resolution candidates', () => {
  const thirdParty = tapFileCandidates({
    cask: false,
    explicit: true,
    name: 'oven-sh/bun/bun',
  })
  assert.deepEqual(thirdParty, [
    { path: 'Formula/bun.rb', repo: 'oven-sh/homebrew-bun' },
    { path: 'bun.rb', repo: 'oven-sh/homebrew-bun' },
    { path: 'Casks/bun.rb', repo: 'oven-sh/homebrew-bun' },
    { path: 'Formula/b/bun.rb', repo: 'oven-sh/homebrew-bun' },
  ])
  assert.equal(
    commitsApiPath(thirdParty[0]!),
    'repos/oven-sh/homebrew-bun/commits?path=Formula/bun.rb&per_page=1',
  )

  assert.deepEqual(
    tapFileCandidates({ cask: true, explicit: true, name: 'iterm2' }),
    [{ path: 'Casks/i/iterm2.rb', repo: 'Homebrew/homebrew-cask' }],
  )
  assert.deepEqual(
    tapFileCandidates({ cask: false, explicit: false, name: 'jq' }),
    [
      { path: 'Formula/j/jq.rb', repo: 'Homebrew/homebrew-core' },
      { path: 'Casks/j/jq.rb', repo: 'Homebrew/homebrew-cask' },
    ],
  )
})

test('parseCommitDate, daysBetween, isUnderSoak, and checkBrewToolAges compute soak status', async () => {
  assert.equal(parseCommitDate('   \n '), undefined)
  assert.equal(parseCommitDate('not-a-date'), undefined)
  const date = parseCommitDate(' 2026-11-20T00:00:00Z ')
  assert.ok(date instanceof Date)

  const now = new Date('2026-11-29T00:00:00Z')
  assert.equal(daysBetween(date, now), 9)
  assert.equal(isUnderSoak(undefined, 7, now), true)
  assert.equal(isUnderSoak(new Date('2026-11-25T00:00:00Z'), 7, now), true)
  assert.equal(isUnderSoak(date, 7, now), false)

  const statuses = await checkBrewToolAges(
    [
      { cask: false, explicit: false, name: 'jq' },
      { cask: true, explicit: true, name: 'fresh' },
      { cask: false, explicit: true, name: 'missing' },
    ],
    7,
    now,
    async tool => {
      if (tool.name === 'jq') {
        return new Date('2026-11-20T00:00:00Z')
      }
      if (tool.name === 'fresh') {
        return new Date('2026-11-27T00:00:00Z')
      }
      return undefined
    },
  )

  assert.deepEqual(statuses, [
    {
      ageDays: 9,
      cask: false,
      explicit: false,
      name: 'jq',
      resolved: true,
      soakCleared: true,
    },
    {
      ageDays: 2,
      cask: true,
      explicit: true,
      name: 'fresh',
      resolved: true,
      soakCleared: false,
    },
    {
      ageDays: undefined,
      cask: false,
      explicit: true,
      name: 'missing',
      resolved: false,
      soakCleared: false,
    },
  ])
})

test('isBrewScanFile, findBrewToolSites, and findManifestBrewSites scan expected repo surfaces', t => {
  assert.equal(isBrewScanFile('Brewfile'), true)
  assert.equal(isBrewScanFile('ci.yml'), true)
  assert.equal(isBrewScanFile('setup.zsh'), true)
  assert.equal(isBrewScanFile('README.md'), false)

  const emptyRoot = mkdtempSync(path.join(os.tmpdir(), 'brew-parse-empty-'))
  t.after(() => rmSync(emptyRoot, { force: true, recursive: true }))
  assert.deepEqual(findBrewToolSites(emptyRoot), [])
  assert.deepEqual(findManifestBrewSites(emptyRoot), [])

  const root = mkdtempSync(path.join(os.tmpdir(), 'brew-parse-repo-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true })
  mkdirSync(path.join(root, 'scripts'), { recursive: true })
  mkdirSync(path.join(root, '.config', 'repo'), { recursive: true })

  writeFileSync(
    path.join(root, '.github', 'workflows', 'ci.yml'),
    'run: brew install jq\n',
    'utf8',
  )
  writeFileSync(
    path.join(root, '.github', 'workflows', 'notes.md'),
    'brew install ignored\n',
    'utf8',
  )
  writeFileSync(
    path.join(root, 'scripts', 'dev.sh'),
    'brew install --cask iterm2\n',
    'utf8',
  )
  writeFileSync(brewfilePath(root), 'brew "gh"\n', 'utf8')

  assert.deepEqual(findManifestBrewSites(root), [
    { cask: false, explicit: false, name: 'jq' },
  ])
  assert.deepEqual(findBrewToolSites(root), [
    { cask: false, explicit: false, name: 'jq' },
    { cask: true, explicit: true, name: 'iterm2' },
    { cask: false, explicit: true, name: 'gh' },
  ])
})

test('renderBrewfile, buildUntilCutoff, parsePinFromCommitsResponse, renderBrewTapPinsFile, advanceTapPins, and brewTapPinsPath', async () => {
  const rendered = renderBrewfile(
    [
      { cask: true, explicit: true, name: 'iterm2' },
      { cask: false, explicit: false, name: 'jq' },
    ],
    7,
  )
  assert.equal(
    rendered,
    [
      '# generated by .vowen/scripts/update/brew.mts — do not hand-edit.',
      '# soak-days: 7 (mirrors SOAK_DAYS; installs come from a tap pinned >= this many days old).',
      'cask "iterm2"',
      'brew "jq"',
      '',
    ].join('\n'),
  )

  const now = new Date('2026-11-29T12:00:00.000Z')
  assert.equal(buildUntilCutoff(now, 7), '2026-11-22T12:00:00.000Z')

  assert.deepEqual(
    parsePinFromCommitsResponse([
      {
        commit: { committer: { date: '2026-11-22T10:00:00Z' } },
        sha: 'abc123',
      },
    ]),
    { committedAt: '2026-11-22T10:00:00Z', sha: 'abc123' },
  )

  for (const bad of [
    undefined,
    null,
    {},
    [],
    [null],
    [{ sha: 'abc' }],
    [{ commit: { committer: { date: 123 } }, sha: 'abc' }],
  ]) {
    assert.throws(
      () => parsePinFromCommitsResponse(bad),
      /Homebrew tap-pin query returned no usable commit/,
    )
  }

  const initialPins: BrewTapPin[] = [
    {
      committedAt: '2026-11-01T00:00:00Z',
      sha: 'oldcore',
      tap: 'Homebrew/homebrew-core',
    },
    {
      committedAt: '2026-11-01T00:00:00Z',
      sha: 'oldcask',
      tap: 'Homebrew/homebrew-cask',
    },
    {
      committedAt: '2026-11-01T00:00:00Z',
      sha: 'oldcask2',
      tap: 'Homebrew/homebrew-cask',
    },
  ]

  const pinsFile = renderBrewTapPinsFile(initialPins)
  assert.match(pinsFile, /export const BREW_TAP_PINS/)
  assert.ok(
    pinsFile.indexOf("tap: 'Homebrew/homebrew-cask'") <
      pinsFile.indexOf("tap: 'Homebrew/homebrew-core'"),
  )

  const calls: Array<{ tap: string; until: string }> = []
  const advanced = await advanceTapPins(
    initialPins.slice(0, 2),
    7,
    now,
    async (tap, until) => {
      calls.push({ tap, until })
      return [
        {
          commit: { committer: { date: '2026-11-22T11:00:00Z' } },
          sha: tap.endsWith('core') ? 'newcore' : 'newcask',
        },
      ]
    },
  )
  assert.deepEqual(calls, [
    { tap: 'Homebrew/homebrew-core', until: '2026-11-22T12:00:00.000Z' },
    { tap: 'Homebrew/homebrew-cask', until: '2026-11-22T12:00:00.000Z' },
  ])
  assert.deepEqual(advanced, [
    {
      committedAt: '2026-11-22T11:00:00Z',
      sha: 'newcore',
      tap: 'Homebrew/homebrew-core',
    },
    {
      committedAt: '2026-11-22T11:00:00Z',
      sha: 'newcask',
      tap: 'Homebrew/homebrew-cask',
    },
  ])

  assert.equal(
    brewTapPinsPath().endsWith(
      path.join('.vowen', 'scripts', 'constants', 'brew-tap-pins.mts'),
    ),
    true,
  )
})
