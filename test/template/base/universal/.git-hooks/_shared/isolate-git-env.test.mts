import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'
import { GIT_CONTEXT_VARS } from '../../../../../../template/base/universal/.git-hooks/_shared/git-context-vars.mts'

const MONITORED_ENV_VARS = [
  ...GIT_CONTEXT_VARS,
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
]

function preserveEnv(t: test.TestContext): void {
  const snapshot = new Map<string, string | undefined>()
  for (const key of MONITORED_ENV_VARS) {
    snapshot.set(key, process.env[key])
  }
  t.after(() => {
    for (const [key, value] of snapshot) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

test('importing isolate-git-env strips git context vars as a side effect', async t => {
  preserveEnv(t)
  for (const key of GIT_CONTEXT_VARS) {
    process.env[key] = '/tmp/override'
  }
  process.env['GIT_CONFIG_GLOBAL'] = '/tmp/custom-global'
  process.env['GIT_CONFIG_SYSTEM'] = '/tmp/custom-system'

  const mod =
    await import('../../../../../../template/base/universal/.git-hooks/_shared/isolate-git-env.mts')

  for (const key of GIT_CONTEXT_VARS) {
    assert.equal(process.env[key], undefined)
  }
  assert.equal(process.env['GIT_CONFIG_GLOBAL'], '/tmp/custom-global')
  assert.equal(process.env['GIT_CONFIG_SYSTEM'], '/tmp/custom-system')

  for (const key of GIT_CONTEXT_VARS) {
    process.env[key] = '/tmp/readded'
  }
  mod.isolateGitEnv()
  for (const key of GIT_CONTEXT_VARS) {
    assert.equal(process.env[key], undefined)
  }
  assert.equal(process.env['GIT_CONFIG_GLOBAL'], '/tmp/custom-global')
})

test('isolateGitEnv with pinConfigToNull pins global and system git config to /dev/null', async t => {
  preserveEnv(t)
  const { isolateGitEnv } =
    await import('../../../../../../template/base/universal/.git-hooks/_shared/isolate-git-env.mts')
  process.env['GIT_DIR'] = '/tmp/leaked-git-dir'
  process.env['GIT_CONFIG_GLOBAL'] = '/tmp/real-global'
  process.env['GIT_CONFIG_SYSTEM'] = '/tmp/real-system'

  isolateGitEnv({ pinConfigToNull: true })

  assert.equal(process.env['GIT_DIR'], undefined)
  assert.equal(process.env['GIT_CONFIG_GLOBAL'], '/dev/null')
  assert.equal(process.env['GIT_CONFIG_SYSTEM'], '/dev/null')
})
