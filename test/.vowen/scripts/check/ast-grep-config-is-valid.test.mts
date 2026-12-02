import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  isContainedRelativeDir,
  main,
  scanAstGrepConfig,
  SCRIPT_META,
} from '../../../../.vowen/scripts/check/ast-grep-config-is-valid.mts'

function writeFixture(root: string, rel: string, content: string): void {
  const full = path.join(root, rel)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

test('SCRIPT_META and isContainedRelativeDir validate relative directory containment', () => {
  assert.match(SCRIPT_META.describe, /sgconfig\.yml/u)
  assert.equal(isContainedRelativeDir('.config/ast-grep/rules'), true)
  assert.equal(isContainedRelativeDir(''), false)
  assert.equal(isContainedRelativeDir('/abs/path'), false)
  assert.equal(isContainedRelativeDir('D:/abs'), false)
  assert.equal(isContainedRelativeDir('D:rel'), false)
  assert.equal(isContainedRelativeDir('../escape'), false)
})

test('scanAstGrepConfig handles absent config, YAML syntax errors, and malformed sgconfig', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sg-valid-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.deepEqual(scanAstGrepConfig(dir), {
    checkedFiles: 0,
    issues: [],
    present: false,
  })
  assert.equal(main({ argv: [], repoRoot: dir }), 0)

  // Invalid YAML syntax
  writeFixture(dir, 'sgconfig.yml', 'ruleDirs:\n  - [unterminated\n')
  const syntaxBad = scanAstGrepConfig(dir)
  assert.equal(syntaxBad.present, true)
  assert.match(syntaxBad.issues[0]?.message ?? '', /invalid YAML/u)
  assert.equal(main({ argv: [], repoRoot: dir }), 1)

  // Non-mapping root
  writeFixture(dir, 'sgconfig.yml', '- just-a-list\n')
  const nonMap = scanAstGrepConfig(dir)
  assert.match(nonMap.issues[0]?.message ?? '', /must be a YAML mapping/u)

  // Empty ruleDirs, invalid utilDirs, invalid testConfigs
  writeFixture(
    dir,
    'sgconfig.yml',
    'ruleDirs: []\nutilDirs: not-an-array\ntestConfigs: not-an-array\n',
  )
  const badTypes = scanAstGrepConfig(dir)
  assert.equal(badTypes.issues.length, 3)

  // Minimal valid sgconfig without utilDirs or testConfigs
  writeFixture(dir, 'sgconfig.yml', 'ruleDirs:\n  - rules\n')
  writeFixture(
    dir,
    'rules/only.yml',
    'id: only-rule\nlanguage: TypeScript\nmessage: Avoid bar.\nrule:\n  pattern: bar()\n',
  )
  const minimal = scanAstGrepConfig(dir)
  assert.deepEqual(minimal.issues, [])
  assert.equal(main({ argv: [], repoRoot: dir }), 0)

  // Bad testConfigs entry + unsafe dir + missing dir
  writeFixture(
    dir,
    'sgconfig.yml',
    [
      'ruleDirs:',
      '  - ../escape',
      '  - missing',
      'testConfigs:',
      '  - notAnObject',
    ].join('\n'),
  )
  const badEntries = scanAstGrepConfig(dir)
  assert.equal(badEntries.issues.length, 3)
})

test('scanAstGrepConfig validates rules, utils, rule tests, duplicates, and YAML errors', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sg-rules-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeFixture(
    dir,
    'sgconfig.yaml',
    [
      'ruleDirs:',
      '  - rules',
      'utilDirs:',
      '  - utils',
      'testConfigs:',
      '  - testDir: tests',
    ].join('\n'),
  )
  writeFixture(
    dir,
    'rules/good.yml',
    [
      'id: good-rule',
      'language: TypeScript',
      'severity: error',
      'message: "Avoid foo."',
      'rule:',
      '  pattern: foo()',
    ].join('\n'),
  )
  writeFixture(
    dir,
    'rules/sub/dup.yaml',
    [
      'id: good-rule',
      'language: TypeScript',
      'severity: off',
      'message: ""',
      'rule: not-a-map',
    ].join('\n'),
  )
  writeFixture(dir, 'rules/bad-fields.yml', 'id: BadName\nseverity: bogus\n')
  writeFixture(dir, 'rules/not-map.yml', '- list\n')
  writeFixture(dir, 'rules/bad-yaml.yml', 'message: unquoted: colon\n')
  writeFixture(dir, 'rules/__snapshots__/skip.yml', 'id: Broken\n')

  writeFixture(dir, 'utils/u1.yml', 'id: u-one\nrule:\n  kind: string\n')
  writeFixture(dir, 'utils/u2.yml', 'id: u-one\nrule:\n  kind: string\n')
  writeFixture(dir, 'utils/u3.yml', 'id: BadUtil\n')
  writeFixture(dir, 'utils/u4.yml', '- list\n')

  writeFixture(dir, 'tests/ok.yml', 'id: good-rule\nvalid:\n  - bar()\n')
  writeFixture(dir, 'tests/orphan.yml', 'id: missing-rule\ninvalid:\n  - x()\n')
  writeFixture(dir, 'tests/empty.yml', 'id: BadTest\n')
  writeFixture(dir, 'tests/not-map.yml', '- list\n')

  const result = scanAstGrepConfig(dir)
  assert.equal(result.present, true)
  const messages = result.issues.map(i => `${i.file}: ${i.message}`).join('\n')
  assert.match(messages, /duplicate rule id "good-rule"/u)
  assert.match(messages, /cannot set severity to "off"/u)
  assert.match(messages, /invalid rule severity "bogus"/u)
  assert.match(messages, /invalid YAML/u)
  assert.match(messages, /duplicate util id "u-one"/u)
  assert.match(messages, /unknown rule id "missing-rule"/u)
  assert.match(messages, /at least one valid or invalid case/u)
})

test('scanAstGrepConfig supports multi-document YAML rule files and custom snapshotDir', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sg-multi-valid-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeFixture(
    dir,
    'sgconfig.yml',
    [
      'ruleDirs:',
      '  - rules/',
      'testConfigs:',
      '  - testDir: tests/',
      '    snapshotDir: custom-snaps',
    ].join('\n'),
  )
  writeFixture(
    dir,
    'rules/multi.yml',
    [
      '---',
      'id: rule-one',
      'language: TypeScript',
      'severity: error',
      'message: Avoid one.',
      'rule:',
      '  pattern: one()',
      '---',
      'id: rule-two',
      'language: TypeScript',
      'severity: warning',
      'message: Avoid two.',
      'rule:',
      '  pattern: two()',
    ].join('\n'),
  )
  writeFixture(dir, 'tests/one.yml', 'id: rule-one\nvalid:\n  - ok()\n')
  writeFixture(dir, 'tests/two.yml', 'id: rule-two\ninvalid:\n  - two()\n')
  writeFixture(
    dir,
    'tests/custom-snaps/rule-one-snapshot.yml',
    'id: rule-one\nsnapshots: {}\n',
  )

  const okResult = scanAstGrepConfig(dir)
  assert.deepEqual(okResult.issues, [])
  assert.equal(okResult.checkedFiles, 4)

  // Intra-file duplicate, empty file, and unsafe snapshotDir are reported
  writeFixture(
    dir,
    'sgconfig.yml',
    'ruleDirs:\n  - rules\ntestConfigs:\n  - testDir: tests\n    snapshotDir: ../escape\n',
  )
  writeFixture(dir, 'rules/empty.yml', '# only comments\n')
  writeFixture(
    dir,
    'rules/multi.yml',
    [
      'id: dup-rule',
      'language: TypeScript',
      'severity: off',
      'message: One.',
      'rule:',
      '  pattern: one()',
      '---',
      'id: dup-rule',
      'language: TypeScript',
      'message: Two.',
      'rule:',
      '  pattern: two()',
    ].join('\n'),
  )
  const badResult = scanAstGrepConfig(dir)
  const badMessages = badResult.issues
    .map(i => `${i.file}: ${i.message}`)
    .join('\n')
  assert.match(badMessages, /snapshotDir entry/u)
  assert.match(badMessages, /duplicate rule id "dup-rule"/u)
  assert.match(badMessages, /cannot set severity to "off"/u)
  assert.match(badMessages, /rule file must be a YAML mapping/u)
})

test('live repository passes scanAstGrepConfig and CLI entrypoint', () => {
  const live = scanAstGrepConfig(process.cwd())
  assert.equal(live.present, true)
  assert.deepEqual(live.issues, [])
  assert.ok(live.checkedFiles >= 8)
  assert.equal(main({ argv: ['--quiet'] }), 0)

  const cli = spawnSync(
    process.execPath,
    ['.vowen/scripts/check/ast-grep-config-is-valid.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(cli.status, 0, cli.stderr)
  assert.match(cli.stdout, /sgconfig\.yml/u)

  const run = spawnSync(
    process.execPath,
    ['.vowen/scripts/check/ast-grep-config-is-valid.mts'],
    { encoding: 'utf8' },
  )
  assert.equal(run.status, 0, run.stderr)
})
