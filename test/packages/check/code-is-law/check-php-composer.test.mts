import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkComposerJsonText,
  checkPhpComposer,
  runCheckPhpComposerCli,
} from '../../../../packages/check/code-is-law/check-php-composer.mts'

test('checkComposerJsonText catches invalid JSON, secure-http: false, dev stability without prefer-stable, http:// repos, and unpinned deps', () => {
  assert.deepEqual(
    checkComposerJsonText(
      'composer.json',
      JSON.stringify({
        'minimum-stability': 'dev',
        'prefer-stable': true,
        config: { 'secure-http': true },
        repositories: [{ type: 'vcs', url: 'https://github.com/org/repo' }],
        require: { php: '^8.3' },
      }),
    ),
    [],
  )
  assert.deepEqual(
    checkComposerJsonText('composer.json', '{bad').map(v => v.rule),
    ['invalid-composer-json'],
  )
  assert.deepEqual(
    checkComposerJsonText('composer.json', '[]').map(v => v.rule),
    ['invalid-composer-json'],
  )
  assert.deepEqual(
    checkComposerJsonText(
      'composer.json',
      JSON.stringify({
        'minimum-stability': 'dev',
        config: { 'secure-http': false },
        repositories: {
          custom: { type: 'composer', url: 'http://packages.example.com' },
        },
        require: { 'acme/pkg': 'dev-main' },
        'require-dev': { 'acme/test': '*' },
      }),
    ).map(v => v.rule),
    [
      'composer-insecure-http',
      'composer-unstable-minimum-stability',
      'composer-plaintext-repository',
      'composer-unpinned-dependency',
      'composer-unpinned-dependency',
    ],
  )
})

test('checkPhpComposer scans composer.json and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-composer-'))
  try {
    assert.equal(runCheckPhpComposerCli([], root), 0)
    writeFileSync(
      path.join(root, 'composer.json'),
      JSON.stringify({ name: 'acme/app' }),
    )
    assert.equal(runCheckPhpComposerCli([], root), 0)
    assert.equal(runCheckPhpComposerCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'composer.json'),
      JSON.stringify({ config: { 'secure-http': false } }),
    )
    assert.equal(runCheckPhpComposerCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkPhpComposer().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-php-composer.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
