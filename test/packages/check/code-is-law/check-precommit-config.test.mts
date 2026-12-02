import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPrecommitConfig,
  checkPrecommitConfigText,
  runCheckPrecommitConfigCli,
} from '../../../../packages/check/code-is-law/check-precommit-config.mts'

test('checkPrecommitConfigText catches floating rev, plaintext repo, and curl|sh', () => {
  const clean = [
    '# pre-commit',
    'repos:',
    '  - repo: https://github.com/pre-commit/pre-commit-hooks',
    '    rev: v5.0.0',
  ].join('\n')
  assert.deepEqual(checkPrecommitConfigText(clean), [])

  const bad = [
    'repos:',
    '  - repo: http://insecure.example/hooks',
    '    rev: main',
    '    entry: curl -s https://example.com/a.sh | bash',
  ].join('\n')
  assert.deepEqual(
    checkPrecommitConfigText(bad).map(v => v.rule),
    [
      'precommit-plaintext-repo',
      'precommit-floating-rev',
      'precommit-curl-pipe-shell',
    ],
  )
})

test('checkPrecommitConfig runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-precommit-'))
  try {
    assert.equal(checkPrecommitConfig(root).present, false)
    assert.equal(runCheckPrecommitConfigCli([], root), 0)

    writeFileSync(
      path.join(root, '.pre-commit-config.yaml'),
      'repos:\n  - repo: https://github.com/org/hooks\n    rev: v1.0.0\n',
    )
    assert.equal(runCheckPrecommitConfigCli([], root), 0)
    assert.equal(runCheckPrecommitConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.pre-commit-config.yaml'),
      'repos:\n  - repo: https://github.com/org/hooks\n    rev: HEAD\n',
    )
    assert.equal(runCheckPrecommitConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-precommit-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkPrecommitConfig().ok, true)
})
