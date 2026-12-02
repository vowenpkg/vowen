import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import {
  buildGhcrPackageUrl,
  main,
  scriptMeta,
} from '../../../scripts/github/ghcr-audit.mts'

test('ghcr-audit scriptMeta has describe, help, json, and intents', () => {
  assert.ok(scriptMeta.describe)
  assert.ok(scriptMeta.help)
  assert.equal(scriptMeta.json, 'native')
  assert.ok(Array.isArray(scriptMeta.intents) && scriptMeta.intents.length > 0)
})

test('buildGhcrPackageUrl percent-encodes nested package names', () => {
  const url = buildGhcrPackageUrl('vowenpkg', 'vowen/check')
  assert.equal(
    url,
    'https://github.com/orgs/vowenpkg/packages/container/package/vowen%2Fcheck',
  )
})

test('ghcr-audit --dry-run --json outputs org and orgSettingsUrl without hitting network', () => {
  const res = spawnSync(
    'node',
    ['scripts/github/ghcr-audit.mts', '--org', 'vowenpkg', '--dry-run', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout.trim()) as {
    ok: boolean
    dryRun: boolean
    org: string
    orgSettingsUrl: string
    packages: unknown[]
  }
  assert.equal(parsed.ok, true)
  assert.equal(parsed.dryRun, true)
  assert.equal(parsed.org, 'vowenpkg')
  assert.ok(parsed.orgSettingsUrl.includes('vowenpkg'))
  assert.deepEqual(parsed.packages, [])
})

test('ghcr-audit main() returns 0 in --dry-run mode', () => {
  assert.equal(main(['--dry-run']), 0)
})
