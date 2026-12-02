import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { main, scriptMeta } from '../../../scripts/github/workflows.mts'

test('workflows scriptMeta has describe, help, json, and intents', () => {
  assert.ok(scriptMeta.describe)
  assert.ok(scriptMeta.help)
  assert.equal(scriptMeta.json, 'native')
  assert.ok(Array.isArray(scriptMeta.intents) && scriptMeta.intents.length > 0)
})

test('workflows main() returns 1 when --workflow is missing', () => {
  assert.equal(main([]), 1)
})

test('workflows --dry-run --json outputs planned dispatch payload', () => {
  const res = spawnSync(
    'node',
    [
      'scripts/github/workflows.mts',
      '--workflow',
      'ci.yml',
      '--ref',
      'main',
      '--watch',
      '--dedupe',
      '--dry-run',
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout.trim()) as {
    ok: boolean
    dryRun: boolean
    workflow: string
    ref: string
    watch: boolean
    dedupe: boolean
  }
  assert.equal(parsed.ok, true)
  assert.equal(parsed.dryRun, true)
  assert.equal(parsed.workflow, 'ci.yml')
  assert.equal(parsed.ref, 'main')
  assert.equal(parsed.watch, true)
  assert.equal(parsed.dedupe, true)
})
