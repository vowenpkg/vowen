import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ISOLATED_ENV_VARS,
  TOOLCHAIN_ROOT_VARS,
} from '../../../../.vowen/scripts/constants/test-isolation.mts'

test('ISOLATED_ENV_VARS is a frozen list of unique cache/home env var names', () => {
  assert.ok(Object.isFrozen(ISOLATED_ENV_VARS))
  assert.ok(ISOLATED_ENV_VARS.length > 0)
  assert.equal(new Set(ISOLATED_ENV_VARS).size, ISOLATED_ENV_VARS.length)

  for (const name of [
    'HOME',
    'GOCACHE',
    'GOMODCACHE',
    'GOPATH',
    'PNPM_HOME',
    'CARGO_HOME',
    'COREPACK_HOME',
    'XDG_CACHE_HOME',
  ]) {
    assert.ok(ISOLATED_ENV_VARS.includes(name), `Expected ${name}`)
  }
})

test('TOOLCHAIN_ROOT_VARS is a frozen list of frozen dir/name entries', () => {
  assert.ok(Object.isFrozen(TOOLCHAIN_ROOT_VARS))
  assert.ok(TOOLCHAIN_ROOT_VARS.length > 0)

  const seenNames = new Set<string>()
  for (const entry of TOOLCHAIN_ROOT_VARS) {
    assert.ok(Object.isFrozen(entry))
    assert.equal(typeof entry.dir, 'string')
    assert.ok(entry.dir.length > 0)
    assert.equal(typeof entry.name, 'string')
    assert.ok(entry.name.length > 0)
    assert.equal(seenNames.has(entry.name), false)
    seenNames.add(entry.name)
  }

  assert.ok(
    TOOLCHAIN_ROOT_VARS.some(
      entry => entry.dir === '.rbenv' && entry.name === 'RBENV_ROOT',
    ),
  )
  assert.ok(
    TOOLCHAIN_ROOT_VARS.some(
      entry => entry.dir === '.rustup' && entry.name === 'RUSTUP_HOME',
    ),
  )
})
