import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkSfwBypass,
  checkSfwBypassText,
  runCheckSfwBypassCli,
} from '../../../../packages/check/code-is-law/check-sfw-bypass.mts'

test('checkSfwBypassText validates bypass:<hostname> format and rejects duplicates/wildcards', () => {
  const clean = [
    '# bypass list',
    'bypass:gitlab.com',
    'bypass:crates.io',
  ].join('\n')
  assert.deepEqual(checkSfwBypassText(clean), {
    checkedEntries: 2,
    violations: [],
  })

  const bad = [
    'bypass:gitlab.com',
    'bypass:gitlab.com',
    'bypass:*',
    'http://gitlab.com',
  ].join('\n')
  assert.deepEqual(
    checkSfwBypassText(bad).violations.map(v => v.rule),
    ['sfw-duplicate-entry', 'sfw-invalid-entry', 'sfw-invalid-entry'],
  )
})

test('checkSfwBypass runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-sfw-'))
  try {
    assert.equal(checkSfwBypass(root).present, false)
    assert.equal(runCheckSfwBypassCli([], root), 0)

    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/sfw-bypass-list.txt'),
      'bypass:crates.io\n',
    )
    assert.equal(runCheckSfwBypassCli([], root), 0)
    assert.equal(runCheckSfwBypassCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.config/sfw-bypass-list.txt'),
      'bypass:*.com\n',
    )
    assert.equal(runCheckSfwBypassCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-sfw-bypass.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkSfwBypass().ok, true)
})
