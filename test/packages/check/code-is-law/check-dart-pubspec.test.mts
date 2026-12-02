import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkDartPubspec,
  checkDartPubspecText,
  runCheckDartPubspecCli,
} from '../../../../packages/check/code-is-law/check-dart-pubspec.mts'

test('checkDartPubspecText validates name/environment, HTTPS URLs, pinned deps, and git refs', () => {
  const clean = [
    '# pubspec',
    'name: demo_app',
    'environment:',
    '  sdk: ">=3.5.0 <4.0.0"',
    'dependencies:',
    '  http: ^1.2.2',
  ].join('\n')
  assert.deepEqual(checkDartPubspecText('pubspec.yaml', clean), [])

  const bad = [
    'dependencies:',
    '  foo: any',
    '  bar:',
    '    git:',
    '      url: http://example.com/bar.git',
    '      ref: main',
  ].join('\n')
  assert.deepEqual(
    checkDartPubspecText('pubspec.yaml', bad).map(v => v.rule),
    [
      'pubspec-missing-field',
      'pubspec-missing-field',
      'pubspec-unconstrained-any',
      'pubspec-plaintext-http-url',
      'pubspec-mutable-git-ref',
    ],
  )
})

test('checkDartPubspec scans pubspec.yaml and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pubspec-'))
  try {
    assert.equal(runCheckDartPubspecCli([], root), 0)
    writeFileSync(
      path.join(root, 'pubspec.yaml'),
      'name: ok\nenvironment:\n  sdk: ^3.5.0\n',
    )
    assert.equal(runCheckDartPubspecCli([], root), 0)
    assert.equal(runCheckDartPubspecCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'pubspec.yaml'), 'dependencies:\n  a: any\n')
    assert.equal(runCheckDartPubspecCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkDartPubspec().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-dart-pubspec.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
