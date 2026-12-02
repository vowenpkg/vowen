import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

test('local env overrides, reset, and CI predicate preserve their contracts', () => {
  const rewireUrl = pathToFileURL(
    new URL('../../.vowen/scripts/env/rewire.mts', import.meta.url).pathname,
  ).href
  const ciUrl = pathToFileURL(
    new URL('../../.vowen/scripts/env/ci.mts', import.meta.url).pathname,
  ).href
  const program = `
    import assert from 'node:assert/strict'
    delete process.env.CI
    const rewire = await import(${JSON.stringify(rewireUrl)})
    const { isCI } = await import(${JSON.stringify(ciUrl)})
    assert.equal(isCI(), false)
    assert.equal(rewire.withEnvSync({ CI: '' }, () => isCI()), true)
    assert.equal(isCI(), false)
    await rewire.withEnv({ CI: '1' }, async () => {
      assert.equal(isCI(), true)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(rewire.getEnvValue('CI'), '1')
    })
    assert.equal(isCI(), false)
    const concurrent = await Promise.all(['one', 'two'].map(value =>
      rewire.withEnv({ CI: value }, async () => {
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(rewire.getEnvValue('CI'), value)
        return isCI()
      }),
    ))
    assert.deepEqual(concurrent, [true, true])
    assert.equal(isCI(), false)
    rewire.setEnv('CI', 'persistent')
    await rewire.withEnv({ CI: 'outer' }, async () => {
      assert.equal(rewire.getEnvValue('CI'), 'outer')
      await rewire.withEnv({ CI: 'inner' }, async () => {
        assert.equal(rewire.getEnvValue('CI'), 'inner')
        rewire.clearEnv('CI')
        rewire.resetEnv()
        assert.equal(rewire.getEnvValue('CI'), 'inner')
      })
      assert.equal(rewire.getEnvValue('CI'), 'outer')
    })
    assert.equal(isCI(), false)
    rewire.setEnv('CI', '1')
    assert.equal(isCI(), true)
    rewire.resetEnv()
    assert.equal(isCI(), false)
    rewire.setEnv('CI', '1')
    assert.equal(isCI(), true)
    rewire.clearEnv('CI')
    assert.equal(isCI(), false)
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

test('persistent overrides stay disabled outside Vitest while scoped overrides work', () => {
  const rewireUrl = pathToFileURL(
    new URL('../../.vowen/scripts/env/rewire.mts', import.meta.url).pathname,
  ).href
  const ciUrl = pathToFileURL(
    new URL('../../.vowen/scripts/env/ci.mts', import.meta.url).pathname,
  ).href
  const program = `
    import assert from 'node:assert/strict'
    delete process.env.CI
    const rewire = await import(${JSON.stringify(rewireUrl)})
    const { isCI } = await import(${JSON.stringify(ciUrl)})
    rewire.setEnv('CI', 'persistent')
    assert.equal(rewire.hasOverride('CI'), false)
    assert.equal(isCI(), false)
    assert.equal(rewire.withEnvSync({ CI: 'scoped' }, () => isCI()), true)
    assert.equal(isCI(), false)
    await rewire.withEnv({ CI: 'async-scoped' }, async () => {
      assert.equal(isCI(), true)
    })
    assert.equal(isCI(), false)
    rewire.clearEnv('CI')
    rewire.resetEnv()
  `
  const env = { ...process.env }
  delete env.VITEST
  const result = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--input-type=module', '--eval', program],
    { encoding: 'utf8', env },
  )
  assert.equal(result.status, 0, result.stderr + result.stdout)
})
