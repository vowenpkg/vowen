import assert from 'node:assert/strict'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  envFlag,
  isolatedHomeEnv,
} from '../../../../../../../../template/base/universal/test/vowen/_shared/lib/env.mts'

function preserveEnv(t: test.TestContext, keys: readonly string[]): void {
  const snapshot = new Map<string, string | undefined>()
  for (const key of keys) {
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

test('envFlag recognizes truthy and falsy env var values', t => {
  const key = 'VOWEN_TEST_ENV_FLAG_SAMPLE'
  preserveEnv(t, [key])

  delete process.env[key]
  assert.equal(envFlag(key), false)

  for (const value of ['', '0', 'false', 'no', 'off', '  ', 'maybe']) {
    process.env[key] = value
    assert.equal(
      envFlag(key),
      false,
      `expected ${JSON.stringify(value)} to be falsy`,
    )
  }

  for (const value of ['1', 'on', 'ON', 'true', 'TRUE', ' yes ', 'Yes']) {
    process.env[key] = value
    assert.equal(
      envFlag(key),
      true,
      `expected ${JSON.stringify(value)} to be truthy`,
    )
  }
})

test('isolatedHomeEnv pins home/XDG vars and unsets outranking toolchain and npm_config_* vars', t => {
  const envKeys = [
    'npm_config_cache',
    'NPM_CONFIG_PREFIX',
    'VOWEN_TEST_UNRELATED_VAR',
  ]
  preserveEnv(t, envKeys)

  process.env['npm_config_cache'] = '/real/npm-cache'
  process.env['NPM_CONFIG_PREFIX'] = '/real/npm-prefix'
  process.env['VOWEN_TEST_UNRELATED_VAR'] = 'keep'

  const dir = path.join('/tmp', 'vowen-isolated-home-test')
  const overlay = isolatedHomeEnv(dir)

  assert.equal(overlay['HOME'], dir)
  assert.equal(overlay['USERPROFILE'], dir)
  assert.equal(overlay['XDG_CACHE_HOME'], path.join(dir, '.cache'))
  assert.equal(overlay['XDG_CONFIG_HOME'], path.join(dir, '.config'))
  assert.equal(overlay['XDG_DATA_HOME'], path.join(dir, '.local', 'share'))
  assert.equal(overlay['XDG_STATE_HOME'], path.join(dir, '.local', 'state'))

  for (const key of [
    'ASDF_DATA_DIR',
    'BUN_INSTALL',
    'CARGO_HOME',
    'COREPACK_HOME',
    'GOCACHE',
    'HOMEBREW_CACHE',
    'PNPM_HOME',
    'RUSTUP_HOME',
    'UV_CACHE_DIR',
    'YARN_CACHE_FOLDER',
  ]) {
    assert.equal(key in overlay, true, `${key} should be present`)
    assert.equal(overlay[key], undefined, `${key} should be undefined`)
  }

  assert.equal('npm_config_cache' in overlay, true)
  assert.equal(overlay['npm_config_cache'], undefined)
  assert.equal('NPM_CONFIG_PREFIX' in overlay, true)
  assert.equal(overlay['NPM_CONFIG_PREFIX'], undefined)
  assert.equal('VOWEN_TEST_UNRELATED_VAR' in overlay, false)
})
