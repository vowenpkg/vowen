import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface PlatformMockState {
  win32: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.platformMocks')
const mockState: PlatformMockState = {
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../template/base/universal/test/vowen/_shared/lib/platform.mts',
      import.meta.url,
    ),
  ),
).href

const RUNTIME_SPECIFIER =
  '../../../../../../../.vowen/scripts/paths/runtime.mts'

// Omit deregister in Node 26.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === RUNTIME_SPECIFIER) {
      return { shortCircuit: true, url: 'mock:platform-runtime' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:platform-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.platformMocks')]
          export function isWin32() { return state.win32 }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

function saveCiEnv(t: test.TestContext): void {
  const hadCi = Object.prototype.hasOwnProperty.call(process.env, 'CI')
  const prevCi = process.env['CI']
  t.after(() => {
    if (hadCi) {
      process.env['CI'] = prevCi
    } else {
      delete process.env['CI']
    }
  })
}

test('platform helpers evaluate posix and win32 branches', async t => {
  saveCiEnv(t)
  delete process.env['CI']
  mockState.win32 = false

  const mod =
    await import('../../../../../../../../template/base/universal/test/vowen/_shared/lib/platform.mts')

  assert.equal(mod.isWin32(), false)
  assert.equal(mod.IS_CI, false)
  assert.equal(mod.NATIVE_PATH_SEP, '/')
  assert.equal(mod.windowsExe('java'), 'java')
  assert.equal(mod.normalizePath('a\\b/../c'), 'a/c')

  mockState.win32 = true
  assert.equal(mod.isWin32(), true)
  assert.equal(mod.windowsExe('java'), 'java.exe')
})

test('platform module-level constants evaluate win32 and CI=true on fresh load', () => {
  const script = `
    import assert from 'node:assert/strict'
    import { registerHooks } from 'node:module'
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (
          context.parentURL === ${JSON.stringify(TARGET_URL)} &&
          specifier === ${JSON.stringify(RUNTIME_SPECIFIER)}
        ) {
          return { shortCircuit: true, url: 'mock:platform-runtime-win32' }
        }
        return nextResolve(specifier, context)
      },
      load(url, context, nextLoad) {
        if (url === 'mock:platform-runtime-win32') {
          return {
            format: 'module',
            shortCircuit: true,
            source: 'export function isWin32() { return true }',
          }
        }
        return nextLoad(url, context)
      },
    })
    const mod = await import(${JSON.stringify(TARGET_URL)})
    assert.equal(mod.IS_CI, true)
    assert.equal(mod.NATIVE_PATH_SEP, '\\\\')
    assert.equal(mod.windowsExe('java'), 'java.exe')
  `
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script],
    {
      encoding: 'utf8',
      env: { ...process.env, CI: 'true' },
    },
  )
  assert.equal(result.status, 0, result.stderr)
})
