import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import {
  DEFAULT_SNAPSHOTS_PATH,
  main,
  scriptMeta,
} from '../../../scripts/setup/refresh-security-snapshots.mts'

test('refresh-security-snapshots scriptMeta has describe, help, json, and intents', () => {
  assert.ok(scriptMeta.describe)
  assert.ok(scriptMeta.help)
  assert.equal(scriptMeta.json, 'native')
  assert.ok(Array.isArray(scriptMeta.intents) && scriptMeta.intents.length > 0)
  assert.equal(
    DEFAULT_SNAPSHOTS_PATH,
    '.vowen/scripts/setup/security/snapshots.json',
  )
})

test('refresh-security-snapshots --dry-run --json does not hit network', () => {
  const res = spawnSync(
    'node',
    ['scripts/setup/refresh-security-snapshots.mts', '--dry-run', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout.trim()) as {
    ok: boolean
    dryRun?: boolean
  }
  assert.equal(parsed.ok, true)
})

test('refresh-security-snapshots main() returns 0 in --dry-run mode', () => {
  assert.equal(main(['--dry-run']), 0)
})
