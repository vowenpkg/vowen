import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { main, scriptMeta } from '../../../scripts/github/gist.mts'

test('gist scriptMeta has describe, help, and json', () => {
  assert.ok(scriptMeta.describe)
  assert.ok(scriptMeta.help)
  assert.equal(scriptMeta.json, true)
})

test('gist main() returns 1 when no file argument is provided', () => {
  assert.equal(main([]), 1)
})

test('gist --dry-run --json outputs planned gh gist create command', () => {
  const res = spawnSync(
    'node',
    [
      'scripts/github/gist.mts',
      'README.md',
      '--desc',
      'sample gist',
      '--dry-run',
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout.trim()) as {
    ok: boolean
    dryRun: boolean
    command: string
  }
  assert.equal(parsed.ok, true)
  assert.equal(parsed.dryRun, true)
  assert.equal(parsed.command, 'gh gist create README.md --desc sample gist')
})

test('gist --id --dry-run --json outputs planned gh gist edit command', () => {
  const res = spawnSync(
    'node',
    [
      'scripts/github/gist.mts',
      'README.md',
      '--id',
      'abc123',
      '--dry-run',
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout.trim()) as {
    ok: boolean
    dryRun: boolean
    command: string
  }
  assert.equal(parsed.command, 'gh gist edit abc123 README.md')
})
