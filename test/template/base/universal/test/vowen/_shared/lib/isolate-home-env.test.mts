import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  ISOLATED_ENV_VARS,
  TOOLCHAIN_ROOT_VARS,
} from '../../../../../../../../.vowen/scripts/constants/test-isolation.mts'

const TARGET_SUFFIX =
  'template/base/universal/test/vowen/_shared/lib/isolate-home-env.mts'
const TOOLCHAIN_LIST_KEY = Symbol.for('vowen.test.isolateHomeEnvToolchainVars')

const mutableToolchainVars = [...TOOLCHAIN_ROOT_VARS]
;(globalThis as Record<PropertyKey, unknown>)[TOOLCHAIN_LIST_KEY] =
  mutableToolchainVars

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.includes(TARGET_SUFFIX) &&
      specifier.endsWith('test-isolation.mts')
    ) {
      return { shortCircuit: true, url: 'mock-isolation:///constants' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock-isolation:///constants') {
      const isolationUrl = new URL(
        '../../../../../../../../.vowen/scripts/constants/test-isolation.mts',
        import.meta.url,
      ).href
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          export { ISOLATED_ENV_VARS } from ${JSON.stringify(isolationUrl)};
          export const TOOLCHAIN_ROOT_VARS = globalThis[Symbol.for('vowen.test.isolateHomeEnvToolchainVars')];
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { isUnderTmpDir, isolateHomeEnv } =
  await import('../../../../../../../../template/base/universal/test/vowen/_shared/lib/isolate-home-env.mts')

const MONITORED_ENV_VARS = Array.from(
  new Set([
    ...ISOLATED_ENV_VARS,
    'XDG_CONFIG_HOME',
    ...TOOLCHAIN_ROOT_VARS.map(entry => entry.name),
    'PNPM_CONFIG_STORE_DIR',
    'PNPM_STORE_PATH',
  ]),
)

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

function clearMonitoredEnv(): void {
  for (const key of MONITORED_ENV_VARS) {
    delete process.env[key]
  }
}

test('isolateHomeEnv pins isolated vars, preserves existing toolchain roots, and detects store paths', t => {
  preserveEnv(t)
  const fakeHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-fake-home-'))
  const sandboxPath = path.join(os.tmpdir(), `vowen-test-home-${process.pid}`)
  t.after(() => {
    rmSync(fakeHome, { recursive: true, force: true })
    rmSync(sandboxPath, { recursive: true, force: true })
  })

  // Case 1: seeds existing toolchain root, keeps pre-set toolchain root, uses PNPM_STORE_PATH.
  clearMonitoredEnv()
  const rustupRoot = path.join(fakeHome, '.rustup')
  const explicitStore = path.join(fakeHome, 'explicit-pnpm-store')
  mkdirSync(rustupRoot, { recursive: true })
  mkdirSync(explicitStore, { recursive: true })
  process.env['HOME'] = fakeHome
  process.env['NVM_DIR'] = '/custom/nvm'
  process.env['PNPM_STORE_PATH'] = explicitStore

  const sandbox = isolateHomeEnv()
  assert.equal(sandbox, sandboxPath)
  assert.equal(process.env['RUSTUP_HOME'], rustupRoot)
  assert.equal(process.env['NVM_DIR'], '/custom/nvm')
  assert.equal(process.env['ASDF_DATA_DIR'], undefined)
  assert.equal(process.env['PNPM_CONFIG_STORE_DIR'], explicitStore)
  assert.equal(process.env['HOME'], sandbox)
  assert.equal(process.env['npm_config_cache'], path.join(sandbox, '.npm'))
  assert.equal(process.env['XDG_CONFIG_HOME'], path.join(sandbox, '.config'))
  assert.equal(
    process.env['CARGO_HOME'],
    path.join(sandbox, '.tool', 'cargo_home'),
  )
  assert.equal(existsSync(path.join(sandbox, '.tool', 'cargo_home')), true)

  // Case 2: falls back to PNPM_HOME/store when PNPM_STORE_PATH is unset.
  clearMonitoredEnv()
  const pnpmHome = path.join(fakeHome, 'pnpm-home')
  const homeStore = path.join(pnpmHome, 'store')
  mkdirSync(homeStore, { recursive: true })
  process.env['HOME'] = fakeHome
  process.env['PNPM_HOME'] = pnpmHome
  isolateHomeEnv()
  assert.equal(process.env['PNPM_CONFIG_STORE_DIR'], homeStore)

  // Case 3: leaves PNPM_CONFIG_STORE_DIR untouched if already exported, or unset when store is absent.
  clearMonitoredEnv()
  process.env['HOME'] = fakeHome
  process.env['PNPM_CONFIG_STORE_DIR'] = '/custom/store'
  isolateHomeEnv()
  assert.equal(process.env['PNPM_CONFIG_STORE_DIR'], '/custom/store')

  clearMonitoredEnv()
  process.env['HOME'] = fakeHome
  isolateHomeEnv()
  assert.equal(process.env['PNPM_CONFIG_STORE_DIR'], undefined)
})

test('isolateHomeEnv skips sandboxing an isolated var that is also a toolchain root', t => {
  preserveEnv(t)
  const fakeHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-overlap-home-'))
  const sandboxPath = path.join(os.tmpdir(), `vowen-test-home-${process.pid}`)
  mutableToolchainVars.push({ dir: '.cargo', name: 'CARGO_HOME' })
  t.after(() => {
    mutableToolchainVars.pop()
    rmSync(fakeHome, { recursive: true, force: true })
    rmSync(sandboxPath, { recursive: true, force: true })
  })

  clearMonitoredEnv()
  const cargoRoot = path.join(fakeHome, '.cargo')
  mkdirSync(cargoRoot, { recursive: true })
  process.env['HOME'] = fakeHome

  isolateHomeEnv()
  assert.equal(process.env['CARGO_HOME'], cargoRoot)
})

test('isUnderTmpDir distinguishes descendants from tmpdir itself and outside paths', () => {
  const tmp = os.tmpdir()
  assert.equal(isUnderTmpDir(path.join(tmp, 'nested', 'dir')), true)
  assert.equal(isUnderTmpDir(tmp), false)
  assert.equal(isUnderTmpDir(path.dirname(tmp)), false)
  assert.equal(isUnderTmpDir('relative/path'), false)
})
