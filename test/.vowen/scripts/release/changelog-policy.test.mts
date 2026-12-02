import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  changelogRequiredAt,
  changelogRequiredFromConfig,
} from '../../../../.vowen/scripts/release/changelog-policy.mts'

test('changelogRequiredFromConfig defaults to true unless release.changelog is explicitly false', () => {
  assert.equal(changelogRequiredFromConfig(null), true)
  assert.equal(changelogRequiredFromConfig(undefined), true)
  assert.equal(changelogRequiredFromConfig('invalid'), true)
  assert.equal(changelogRequiredFromConfig({}), true)
  assert.equal(changelogRequiredFromConfig({ release: null }), true)
  assert.equal(changelogRequiredFromConfig({ release: 'yes' }), true)
  assert.equal(changelogRequiredFromConfig({ release: {} }), true)
  assert.equal(
    changelogRequiredFromConfig({ release: { changelog: true } }),
    true,
  )
  assert.equal(
    changelogRequiredFromConfig({ release: { changelog: false } }),
    false,
  )
})

test('changelogRequiredAt reads .config/repo/vowen.json and defaults to true on missing or invalid JSON', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-changelog-policy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(changelogRequiredAt(dir), true)

  const configDir = path.join(dir, '.config', 'repo')
  mkdirSync(configDir, { recursive: true })
  const configPath = path.join(configDir, 'vowen.json')

  writeFileSync(configPath, '{not-valid-json')
  assert.equal(changelogRequiredAt(dir), true)

  writeFileSync(configPath, JSON.stringify({ release: { changelog: false } }))
  assert.equal(changelogRequiredAt(dir), false)

  writeFileSync(configPath, JSON.stringify({ release: { changelog: true } }))
  assert.equal(changelogRequiredAt(dir), true)
})
