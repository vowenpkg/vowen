import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkGoMod,
  checkGoModText,
  runCheckGoModCli,
} from '../../../../packages/check/code-is-law/check-go-mod.mts'

test('checkGoModText catches missing go version, absolute local replaces, and plaintext HTTP', () => {
  const clean = [
    'module github.com/example/app',
    '',
    'go 1.24.0',
    '// local comment',
    'replace github.com/example/lib => ../lib',
  ].join('\n')
  assert.deepEqual(checkGoModText(clean), [])

  const bad = [
    'module http://insecure.example.com/app',
    'replace github.com/example/lib => /Users/jdoe/lib',
  ].join('\n')
  assert.deepEqual(
    checkGoModText(bad).map(v => v.rule),
    [
      'go-mod-plaintext-url',
      'go-mod-local-abs-replace',
      'go-mod-missing-version',
    ],
  )
})

test('checkGoMod runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-gomod-'))
  try {
    assert.equal(checkGoMod(root).present, false)
    assert.equal(runCheckGoModCli([], root), 0)

    writeFileSync(path.join(root, 'go.mod'), 'module demo\ngo 1.24\n')
    assert.equal(runCheckGoModCli([], root), 0)
    assert.equal(runCheckGoModCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'go.mod'), 'module demo\n')
    assert.equal(runCheckGoModCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-go-mod.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkGoMod().ok, true)
})
