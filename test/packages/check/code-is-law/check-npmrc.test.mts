import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  MIN_NPMRC_RELEASE_AGE_DAYS,
  checkNpmrc,
  checkNpmrcText,
  runCheckNpmrcCli,
} from '../../../../packages/check/code-is-law/check-npmrc.mts'

test('checkNpmrcText enforces HTTPS registry, strict-ssl, no hardcoded tokens, and >= 7d soak', () => {
  assert.equal(MIN_NPMRC_RELEASE_AGE_DAYS, 7)
  const clean = [
    '# Registry config',
    'registry=https://registry.npmjs.org/',
    '//registry.npmjs.org/:_authToken=${NPM_TOKEN}',
    'min-release-age=7',
  ].join('\n')
  assert.deepEqual(checkNpmrcText(clean), [])

  const bad = [
    '//registry.npmjs.org/:_authToken=npm_realSecret123',
    'strict-ssl=false',
    'registry=http://registry.example.com/',
    'min-release-age=2',
  ].join('\n')
  assert.deepEqual(
    checkNpmrcText(bad).map(v => v.rule),
    [
      'npmrc-hardcoded-credential',
      'npmrc-strict-ssl-disabled',
      'npmrc-plaintext-registry',
      'npmrc-release-age-below-7d',
    ],
  )
})

test('checkNpmrc runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-npmrc-'))
  try {
    assert.equal(checkNpmrc(root).present, false)
    assert.equal(runCheckNpmrcCli([], root), 0)

    writeFileSync(
      path.join(root, '.npmrc'),
      'registry=https://registry.vlt.io/upstream/npm/\nmin-release-age=7\n',
    )
    assert.equal(runCheckNpmrcCli([], root), 0)
    assert.equal(runCheckNpmrcCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.npmrc'), 'strict-ssl=false\n')
    assert.equal(runCheckNpmrcCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-npmrc.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkNpmrc().ok, true)
})
