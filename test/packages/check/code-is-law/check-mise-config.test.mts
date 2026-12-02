import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkMiseConfig,
  checkMiseConfigText,
  runCheckMiseConfigCli,
} from '../../../../packages/check/code-is-law/check-mise-config.mts'

test('checkMiseConfigText catches latest tools, plaintext URLs, and curl|sh', () => {
  const clean = [
    '# mise config',
    '[tools]',
    'node = "26.0.0"',
    '[env]',
    'NPM_CONFIG_REGISTRY = "https://registry.npmjs.org/"',
    'LOCAL = "http://localhost:8080"',
  ].join('\n')
  assert.deepEqual(checkMiseConfigText(clean), [])

  const bad = [
    '[tools]',
    'node = "latest"',
    '[env]',
    'REGISTRY = "http://registry.example.com/"',
    '[tasks.install]',
    'run = "curl -fsSL https://example.com/a.sh | bash"',
  ].join('\n')
  assert.deepEqual(
    checkMiseConfigText(bad).map(v => v.rule),
    ['mise-latest-tool', 'mise-plaintext-url', 'mise-curl-pipe-shell'],
  )
})

test('checkMiseConfig runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-mise-'))
  try {
    assert.equal(checkMiseConfig(root).present, false)
    assert.equal(runCheckMiseConfigCli([], root), 0)

    writeFileSync(path.join(root, '.mise.toml'), '[tools]\nnode = "26.0.0"\n')
    assert.equal(runCheckMiseConfigCli([], root), 0)
    assert.equal(runCheckMiseConfigCli(['--json'], root), 0)

    writeFileSync(path.join(root, '.mise.toml'), '[tools]\nnode = "latest"\n')
    assert.equal(runCheckMiseConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-mise-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkMiseConfig().ok, true)
})
