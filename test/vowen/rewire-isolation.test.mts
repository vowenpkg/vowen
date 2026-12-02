import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { apply, plan } from '../../src/vowen/plan.mts'

function copiedClosures(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-rewire-isolation-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return ['first', 'second'].map(name => {
    const target = path.join(root, name)
    mkdirSync(target)
    apply(plan(target, ['utility/paths/rewire', 'utility/env/rewire']))
    const library = path.join(target, '.vowen/scripts/lib')
    return library
  })
}

test('copied path overrides, resets, and cache callbacks stay within their module instance', async t => {
  const copies = copiedClosures(t)
  const [first, second] = await Promise.all(
    copies.map(
      library =>
        import(pathToFileURL(path.join(library, 'paths/rewire.mjs')).href),
    ),
  )
  assert.notEqual(first, second)
  let firstInvalidations = 0
  let secondInvalidations = 0
  first.registerCacheInvalidation(() => {
    throw new Error('callback failure remains isolated')
  })
  first.registerCacheInvalidation(() => {
    firstInvalidations += 1
  })
  second.registerCacheInvalidation(() => {
    secondInvalidations += 1
  })
  first.setPath('tmpdir', '/first')
  assert.equal(
    first.getPathValue('tmpdir', () => '/default-first'),
    '/first',
  )
  assert.equal(
    second.getPathValue('tmpdir', () => '/default-second'),
    '/default-second',
  )
  assert.equal(second.hasOverride('tmpdir'), false)
  assert.deepEqual([firstInvalidations, secondInvalidations], [1, 0])

  second.setPath('tmpdir', '/second')
  first.clearPath('tmpdir')
  assert.equal(first.hasOverride('tmpdir'), false)
  assert.equal(
    second.getPathValue('tmpdir', () => '/default-second'),
    '/second',
  )
  assert.deepEqual([firstInvalidations, secondInvalidations], [2, 1])

  first.setPath('tmpdir', undefined)
  assert.equal(first.hasOverride('tmpdir'), true)
  assert.equal(
    first.getPathValue('tmpdir', () => '/default-first'),
    undefined,
  )
  first.resetPaths()
  assert.equal(first.hasOverride('tmpdir'), false)
  assert.equal(second.hasOverride('tmpdir'), true)
  assert.deepEqual([firstInvalidations, secondInvalidations], [4, 1])
  first.invalidateCaches()
  second.resetPaths()
  assert.deepEqual([firstInvalidations, secondInvalidations], [5, 2])
  let calls = 0
  const original = () => ++calls
  assert.equal(first.getPathValue('uncached', original), 1)
  assert.equal(first.getPathValue('uncached', original), 2)
})

function checkEnvironmentCopies(
  copies: string[],
  vitest: boolean,
  assertions: string,
) {
  const env = { ...process.env, VOWEN_REWIRE_ISOLATION_VALUE: 'process-value' }
  if (vitest) {
    env.VITEST = 'true'
  } else {
    delete env.VITEST
  }
  const program = `
    import assert from 'node:assert/strict'
    import path from 'node:path'
    import { pathToFileURL } from 'node:url'
    const [first, second] = await Promise.all(process.argv.slice(1).map(library => import(pathToFileURL(path.join(library, 'env/rewire.mjs')).href)))
    const key = 'VOWEN_REWIRE_ISOLATION_VALUE'
    const absent = 'VOWEN_REWIRE_ISOLATION_ABSENT'
    assert.notEqual(first, second)
    assert.notEqual(first.getIsolatedOverridesStorage(), second.getIsolatedOverridesStorage())
    assert.equal(first.getIsolatedOverridesStorage(), first.getIsolatedOverridesStorage())
    assert.equal(typeof first.getAsyncHooks().AsyncLocalStorage, 'function')
    assert.equal(first.safeProcessEnv()[key], 'process-value')
    ${assertions}
    assert.equal(process.env[key], 'process-value')
  `
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', program, ...copies],
    { env, encoding: 'utf8', timeout: 30_000 },
  )
  assert.equal(result.status, 0, result.stderr + result.stdout)
}

test('Vitest-enabled copied environment overrides and resets remain independent', t => {
  checkEnvironmentCopies(
    copiedClosures(t),
    true,
    `
    first.setEnv(key, 'first')
    assert.equal(first.getEnvValue(key), 'first')
    assert.equal(second.getEnvValue(key), 'process-value')
    assert.equal(second.hasOverride(key), false)
    second.setEnv(key, 'second')
    first.clearEnv(key)
    assert.equal(first.getEnvValue(key), 'process-value')
    assert.equal(second.getEnvValue(key), 'second')
    first.setEnv(key, undefined)
    assert.equal(first.hasOverride(key), true)
    assert.equal(first.isInEnv(key), true)
    assert.equal(first.getEnvValue(key), undefined)
    first.setEnv(absent, undefined)
    assert.equal(first.isInEnv(absent), true)
    assert.equal(second.isInEnv(absent), false)
    first.resetEnv()
    assert.equal(first.hasOverride(key), false)
    assert.equal(first.isInEnv(absent), false)
    assert.equal(second.getEnvValue(key), 'second')
    assert.equal(first.withEnvSync({ [key]: 'outer' }, () => {
      assert.equal(first.getEnvValue(key), 'outer')
      assert.equal(second.getEnvValue(key), 'second')
      assert.equal(first.withEnvSync({ [key]: 'inner' }, () => first.getEnvValue(key)), 'inner')
      return first.getEnvValue(key)
    }), 'outer')
    assert.equal(first.getEnvValue(key), 'process-value')
    second.resetEnv()
    assert.equal(second.getEnvValue(key), 'process-value')
  `,
  )
})

test('async environment contexts remain isolated across copies and concurrent calls', t => {
  checkEnvironmentCopies(
    copiedClosures(t),
    true,
    `
    const results = await Promise.all(['one', 'two'].map(value => first.withEnv({ [key]: value }, async () => {
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(second.getEnvValue(key), 'process-value')
      return first.getEnvValue(key)
    })))
    assert.deepEqual(results, ['one', 'two'])
    await first.withEnv({ [key]: 'first-context' }, async () => {
      first.setEnv(key, 'persistent')
      first.resetEnv()
      assert.equal(first.getEnvValue(key), 'first-context')
      await second.withEnv({ [key]: 'second-context' }, async () => {
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(first.getEnvValue(key), 'first-context')
        assert.equal(second.getEnvValue(key), 'second-context')
      })
      assert.equal(second.getEnvValue(key), 'process-value')
    })
    assert.equal(first.getEnvValue(key), 'process-value')
    await assert.rejects(first.withEnv({ [key]: 'throwing-context' }, async () => { throw new Error('expected') }), /expected/)
    assert.equal(first.getEnvValue(key), 'process-value')
  `,
  )
})

test('persistent environment overrides preserve the non-Vitest gate while scoped overrides still work', t => {
  checkEnvironmentCopies(
    copiedClosures(t),
    false,
    `
    first.setEnv(key, 'ignored')
    first.setEnv(absent, 'ignored')
    assert.equal(first.hasOverride(key), false)
    assert.equal(first.getEnvValue(key), 'process-value')
    assert.equal(first.isInEnv(absent), false)
    assert.equal(first.withEnvSync({ [key]: 'scoped' }, () => first.getEnvValue(key)), 'scoped')
    assert.equal(first.getEnvValue(key), 'process-value')
    assert.equal(second.getEnvValue(key), 'process-value')
    first.clearEnv(key)
    first.resetEnv()
    assert.equal(first.getEnvValue(key), 'process-value')
  `,
  )
})
