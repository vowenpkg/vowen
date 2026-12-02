import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface TimingMockState {
  win32: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.timingMocks')
const mockState: TimingMockState = {
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const PLATFORM_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../template/base/universal/test/vowen/_shared/lib/platform.mts',
      import.meta.url,
    ),
  ),
).href

const TIMING_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../template/base/universal/test/vowen/_shared/lib/timing.mts',
      import.meta.url,
    ),
  ),
).href

const RUNTIME_SPECIFIER =
  '../../../../../../../.vowen/scripts/paths/runtime.mts'

// Omit deregister in Node 26.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === PLATFORM_URL && specifier === RUNTIME_SPECIFIER) {
      return { shortCircuit: true, url: 'mock:timing-platform-runtime' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:timing-platform-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.timingMocks')]
          export function isWin32() { return state.win32 }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

test('timing helpers on non-Windows and toggled Windows mode', async () => {
  mockState.win32 = false
  const mod =
    await import('../../../../../../../../template/base/universal/test/vowen/_shared/lib/timing.mts')

  assert.equal(mod.TIMEOUT_MULTIPLIER, 5)
  assert.equal(mod.MIN_TIMER_QUANTUM_MS, 1)
  assert.equal(mod.tolerantTimeout(1000), 1000)
  assert.equal(mod.tolerantSleep(250), 250)
  assert.equal(mod.minTimerQuantum(0.5), 1)
  assert.equal(mod.minTimerQuantum(20), 20)

  mockState.win32 = true
  assert.equal(mod.tolerantTimeout(1000), 5000)
  assert.equal(mod.tolerantSleep(250), 1250)
})

test('timing module-level quantum evaluates win32 on fresh load', () => {
  const script = `
    import assert from 'node:assert/strict'
    import { registerHooks } from 'node:module'
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (
          context.parentURL === ${JSON.stringify(PLATFORM_URL)} &&
          specifier === ${JSON.stringify(RUNTIME_SPECIFIER)}
        ) {
          return { shortCircuit: true, url: 'mock:timing-runtime-win32' }
        }
        return nextResolve(specifier, context)
      },
      load(url, context, nextLoad) {
        if (url === 'mock:timing-runtime-win32') {
          return {
            format: 'module',
            shortCircuit: true,
            source: 'export function isWin32() { return true }',
          }
        }
        return nextLoad(url, context)
      },
    })
    const mod = await import(${JSON.stringify(TIMING_URL)})
    assert.equal(mod.MIN_TIMER_QUANTUM_MS, 15.6)
    assert.equal(mod.minTimerQuantum(5), 15.6)
    assert.equal(mod.minTimerQuantum(20), 20)
  `
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(result.status, 0, result.stderr)
})
