import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import test from 'node:test'

import {
  checkCiPublishEnv,
  runAssertCiCli,
} from '../../../scripts/publish/assert-ci.mts'

test('checkCiPublishEnv blocks local publishes and allows GITHUB_ACTIONS=true', () => {
  const local = checkCiPublishEnv({})
  assert.equal(local.ok, false)
  assert.equal(local.githubActions, false)
  assert.match(local.error ?? '', /Publish through the npm workflow/u)

  const wrong = checkCiPublishEnv({ GITHUB_ACTIONS: 'false' })
  assert.equal(wrong.ok, false)

  const ci = checkCiPublishEnv({ GITHUB_ACTIONS: 'true' })
  assert.equal(ci.ok, true)
  assert.equal(ci.githubActions, true)
})

test('runAssertCiCli supports text and --json output and --describe', () => {
  assert.equal(runAssertCiCli([], {}), 1)
  assert.equal(runAssertCiCli(['--json'], {}), 1)
  assert.equal(runAssertCiCli([], { GITHUB_ACTIONS: 'true' }), 0)
  assert.equal(runAssertCiCli(['--json'], { GITHUB_ACTIONS: 'true' }), 0)

  const desc = spawnSync(
    process.execPath,
    ['scripts/publish/assert-ci.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.match(desc.stdout, /GitHub Actions/u)
})
