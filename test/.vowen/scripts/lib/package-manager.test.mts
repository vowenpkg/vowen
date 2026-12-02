import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import {
  foreignPackageManagerMessage,
  invokedByForeignPackageManager,
  invokingPackageManager,
} from '../../../../.vowen/scripts/lib/package-manager.mts'

test('invokingPackageManager returns undefined when agent is missing or blank', () => {
  assert.equal(invokingPackageManager({}), undefined)
  assert.equal(invokingPackageManager({ npm_config_user_agent: '' }), undefined)
  assert.equal(
    invokingPackageManager({ npm_config_user_agent: '   ' }),
    undefined,
  )
})

test('invokingPackageManager recognizes known package managers and other', () => {
  assert.equal(
    invokingPackageManager({
      npm_config_user_agent: 'pnpm/12.0.0 npm/? node/v26.5.0 darwin arm64',
    }),
    'pnpm',
  )
  assert.equal(
    invokingPackageManager({ npm_config_user_agent: 'Aube/1.2.3' }),
    'aube',
  )
  assert.equal(
    invokingPackageManager({ npm_config_user_agent: 'npm/10.9.0' }),
    'npm',
  )
  assert.equal(
    invokingPackageManager({ npm_config_user_agent: '  YARN  ' }),
    'yarn',
  )
  assert.equal(
    invokingPackageManager({ npm_config_user_agent: 'bun/1.1.0' }),
    'bun',
  )
  assert.equal(
    invokingPackageManager({ npm_config_user_agent: 'vlt/0.1.0' }),
    'vlt',
  )
  assert.equal(
    invokingPackageManager({ npm_config_user_agent: 'deno/2.0.0' }),
    'other',
  )
  assert.equal(
    invokingPackageManager({ npm_config_user_agent: '/1.0.0' }),
    'other',
  )
})

test('invokingPackageManager and invokedByForeignPackageManager default to process.env', t => {
  const prev = process.env['npm_config_user_agent']
  t.after(() => {
    if (prev === undefined) {
      delete process.env['npm_config_user_agent']
    } else {
      process.env['npm_config_user_agent'] = prev
    }
  })

  delete process.env['npm_config_user_agent']
  assert.equal(invokingPackageManager(), undefined)
  assert.equal(invokedByForeignPackageManager(), false)

  process.env['npm_config_user_agent'] = 'npm/10.0.0 node/v26.0.0'
  assert.equal(invokingPackageManager(), 'npm')
  assert.equal(invokedByForeignPackageManager(), true)
})

test('invokedByForeignPackageManager allows absent, pnpm, and aube while rejecting others', () => {
  assert.equal(invokedByForeignPackageManager({}), false)
  assert.equal(
    invokedByForeignPackageManager({ npm_config_user_agent: 'pnpm/12.0.0' }),
    false,
  )
  assert.equal(
    invokedByForeignPackageManager({ npm_config_user_agent: 'aube/1.0.0' }),
    false,
  )
  for (const agent of [
    'npm/10.0.0',
    'yarn/4.0.0',
    'bun/1.1.0',
    'vlt/1.0.0',
    'mystery/1.0.0',
  ]) {
    assert.equal(
      invokedByForeignPackageManager({ npm_config_user_agent: agent }),
      true,
    )
  }
})

test('foreignPackageManagerMessage includes manager and script context', () => {
  const msg = foreignPackageManagerMessage('npm', 'preinstall')
  assert.match(msg, /This repo is pnpm-only, and npm invoked it\./)
  assert.match(msg, /Where: the `preinstall` lifecycle script\./)
  assert.match(msg, /Saw: npm_config_user_agent naming npm; wanted pnpm\./)
  assert.match(msg, /Fix: re-run with `pnpm run preinstall`\./)
})
