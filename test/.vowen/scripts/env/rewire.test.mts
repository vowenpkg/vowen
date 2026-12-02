import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import * as rewire from '../../../../.vowen/scripts/env/rewire.mts'

const rewireModuleUrl = pathToFileURL(
  new URL('../../../../.vowen/scripts/env/rewire.mts', import.meta.url)
    .pathname,
).href

function withTemporaryEnvVar(
  t: { after: (fn: () => void) => void },
  key: string,
  value: string | undefined,
): void {
  const hadKey = Object.prototype.hasOwnProperty.call(process.env, key)
  const prev = process.env[key]
  t.after(() => {
    if (hadKey) {
      process.env[key] = prev
    } else {
      delete process.env[key]
    }
  })
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
}

test('rewire without VITEST disables persistent overrides and supports scoped overrides', async t => {
  withTemporaryEnvVar(t, 'VOWEN_ENV_TEST_KEY', 'from-process')
  withTemporaryEnvVar(t, 'VOWEN_ENV_TEST_ABSENT', undefined)

  assert.equal(typeof rewire.getAsyncHooks().AsyncLocalStorage, 'function')
  const storage = rewire.getIsolatedOverridesStorage()
  assert.equal(rewire.getIsolatedOverridesStorage(), storage)
  assert.equal(rewire.getIsolatedOverrides(), undefined)
  assert.equal(rewire.safeProcessEnv()?.VOWEN_ENV_TEST_KEY, 'from-process')

  rewire.setEnv('VOWEN_ENV_TEST_KEY', 'ignored')
  rewire.setEnv('VOWEN_ENV_TEST_ABSENT', 'ignored')
  assert.equal(rewire.hasOverride('VOWEN_ENV_TEST_KEY'), false)
  assert.equal(rewire.isInEnv('VOWEN_ENV_TEST_KEY'), true)
  assert.equal(rewire.isInEnv('VOWEN_ENV_TEST_ABSENT'), false)
  assert.equal(rewire.getEnvValue('VOWEN_ENV_TEST_KEY'), 'from-process')
  assert.equal(rewire.getEnvValue('VOWEN_ENV_TEST_ABSENT'), undefined)

  rewire.clearEnv('VOWEN_ENV_TEST_KEY')
  rewire.resetEnv()

  assert.equal(
    rewire.withEnvSync({ VOWEN_ENV_TEST_KEY: 'sync-override' }, () => {
      assert.ok(rewire.getIsolatedOverrides() instanceof Map)
      assert.equal(rewire.hasOverride('VOWEN_ENV_TEST_KEY'), true)
      assert.equal(rewire.isInEnv('VOWEN_ENV_TEST_KEY'), true)
      return rewire.getEnvValue('VOWEN_ENV_TEST_KEY')
    }),
    'sync-override',
  )
  assert.equal(rewire.getEnvValue('VOWEN_ENV_TEST_KEY'), 'from-process')

  const asyncValues = await Promise.all(
    ['a', 'b'].map(value =>
      rewire.withEnv({ VOWEN_ENV_TEST_KEY: value }, async () => {
        await new Promise(resolve => setImmediate(resolve))
        return rewire.getEnvValue('VOWEN_ENV_TEST_KEY')
      }),
    ),
  )
  assert.deepEqual(asyncValues, ['a', 'b'])
})

test('rewire with VITEST enables persistent overrides while isolated scopes take precedence', () => {
  const program = `
    import assert from 'node:assert/strict'
    const rewire = await import(${JSON.stringify(rewireModuleUrl)})
    process.env.VOWEN_ENV_TEST_KEY = 'from-process'
    delete process.env.VOWEN_ENV_TEST_ABSENT

    rewire.setEnv('VOWEN_ENV_TEST_KEY', 'persistent')
    assert.equal(rewire.hasOverride('VOWEN_ENV_TEST_KEY'), true)
    assert.equal(rewire.isInEnv('VOWEN_ENV_TEST_KEY'), true)
    assert.equal(rewire.getEnvValue('VOWEN_ENV_TEST_KEY'), 'persistent')

    rewire.setEnv('VOWEN_ENV_TEST_ABSENT', undefined)
    assert.equal(rewire.hasOverride('VOWEN_ENV_TEST_ABSENT'), true)
    assert.equal(rewire.isInEnv('VOWEN_ENV_TEST_ABSENT'), true)
    assert.equal(rewire.getEnvValue('VOWEN_ENV_TEST_ABSENT'), undefined)

    await rewire.withEnv({ VOWEN_ENV_TEST_KEY: 'isolated' }, async () => {
      assert.equal(rewire.getEnvValue('VOWEN_ENV_TEST_KEY'), 'isolated')
      rewire.clearEnv('VOWEN_ENV_TEST_KEY')
      assert.equal(rewire.getEnvValue('VOWEN_ENV_TEST_KEY'), 'isolated')
    })
    assert.equal(rewire.getEnvValue('VOWEN_ENV_TEST_KEY'), 'from-process')

    rewire.setEnv('VOWEN_ENV_TEST_KEY', 'persistent-2')
    assert.equal(rewire.getEnvValue('VOWEN_ENV_TEST_KEY'), 'persistent-2')
    rewire.resetEnv()
    assert.equal(rewire.hasOverride('VOWEN_ENV_TEST_KEY'), false)
    assert.equal(rewire.hasOverride('VOWEN_ENV_TEST_ABSENT'), false)
    assert.equal(rewire.getEnvValue('VOWEN_ENV_TEST_KEY'), 'from-process')
  `
  const result = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--input-type=module', '--eval', program],
    {
      encoding: 'utf8',
      env: { ...process.env, VITEST: 'true' },
    },
  )
  assert.equal(result.status, 0, result.stderr + result.stdout)
})

test('safeProcessEnv handles missing global process gracefully', t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'process')
  assert.ok(descriptor?.configurable)
  t.after(() => {
    Object.defineProperty(globalThis, 'process', descriptor)
  })

  Object.defineProperty(globalThis, 'process', {
    value: undefined,
    configurable: true,
    writable: true,
  })
  assert.equal(rewire.safeProcessEnv(), undefined)
  assert.equal(rewire.isInEnv('PATH'), false)
  assert.equal(rewire.getEnvValue('PATH'), undefined)
})
