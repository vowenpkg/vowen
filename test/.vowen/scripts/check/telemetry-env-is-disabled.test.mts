import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { VOWEN_ENV } from '../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/env.mts'

interface LoggerCall {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface TelemetryEnvMockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  loggerCalls: LoggerCall[]
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/telemetry-env-is-disabled.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.telemetryEnvIsDisabled.mocks')

const state: TelemetryEnvMockState = {
  debugCalls: [],
  loggerCalls: [],
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.telemetryEnvIsDisabled.mocks')]
export function getScriptLogger() {
  return {
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
    info(message) { state.loggerCalls.push({ level: 'info', message }) },
    log(message) { state.loggerCalls.push({ level: 'log', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
  }
}
`)

const DEBUG_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.telemetryEnvIsDisabled.mocks')]
export function debugNs(namespaces, ...args) {
  state.debugCalls.push({ args, namespaces })
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() {
  return true
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.telemetryEnvIsDisabled.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: DEBUG_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const mod =
  await import('../../../../.vowen/scripts/check/telemetry-env-is-disabled.mts')

describe('telemetry-env-is-disabled', () => {
  beforeEach(() => {
    state.debugCalls = []
    state.loggerCalls = []
  })

  it('findUnsetVowenEnv detects unset and mismatched knobs and passes when all match', () => {
    const completeEnv: NodeJS.ProcessEnv = {}
    for (const knob of VOWEN_ENV) {
      completeEnv[knob.name] = knob.value
    }
    assert.deepEqual(mod.findUnsetVowenEnv(completeEnv), [])

    assert.equal(mod.findUnsetVowenEnv({}).length, VOWEN_ENV.length)

    const first = VOWEN_ENV[0]!
    const mismatchedEnv: NodeJS.ProcessEnv = {
      ...completeEnv,
      [first.name]: 'wrong-value',
    }
    assert.deepEqual(mod.findUnsetVowenEnv(mismatchedEnv), [
      { actual: 'wrong-value', expected: first.value, name: first.name },
    ])
  })

  it('main logs debugNs when all VOWEN_ENV knobs are set', async t => {
    const saved = new Map<string, string | undefined>()
    for (const knob of VOWEN_ENV) {
      saved.set(knob.name, process.env[knob.name])
      process.env[knob.name] = knob.value
    }
    const prevExitCode = process.exitCode
    t.after(() => {
      for (const [key, val] of saved) {
        if (val === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = val
        }
      }
      process.exitCode = prevExitCode
    })

    process.exitCode = undefined
    await mod.main()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.loggerCalls.length, 0)
    assert.deepEqual(state.debugCalls, [
      {
        args: ['Vowen no-phone-home env is set (VOWEN_ENV).'],
        namespaces: 'vowen:check',
      },
    ])
  })

  it('main fails and reports both unset and mismatched knobs', async t => {
    assert.ok(VOWEN_ENV.length >= 2)
    const saved = new Map<string, string | undefined>()
    for (const knob of VOWEN_ENV) {
      saved.set(knob.name, process.env[knob.name])
      process.env[knob.name] = knob.value
    }
    const prevExitCode = process.exitCode
    t.after(() => {
      for (const [key, val] of saved) {
        if (val === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = val
        }
      }
      process.exitCode = prevExitCode
    })

    const unsetKnob = VOWEN_ENV[0]!
    const wrongKnob = VOWEN_ENV[1]!
    delete process.env[unsetKnob.name]
    process.env[wrongKnob.name] = '0'

    process.exitCode = undefined
    await mod.main()
    assert.equal(process.exitCode, 1)

    const failures = state.loggerCalls
      .filter(c => c.level === 'fail')
      .map(c => c.message)
    assert.equal(failures.length, 3)
    assert.match(failures[0]!, /2 vowen env knob\(s\) not set:/u)
    assert.match(
      failures[1]!,
      new RegExp(
        `${unsetKnob.name}: expected '${unsetKnob.value}', got \\(unset\\)`,
        'u',
      ),
    )
    assert.match(
      failures[2]!,
      new RegExp(
        `${wrongKnob.name}: expected '${wrongKnob.value}', got '0'`,
        'u',
      ),
    )
  })

  it('registers entrypoint with runMain and invokes main callback', async t => {
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.match(entry.meta.describe, /no-phone-home env knobs/u)
    assert.match(entry.meta.help, /telemetry-env-is-disabled\.mts/u)
    assert.equal(entry.meta.json, 'result')

    const saved = new Map<string, string | undefined>()
    for (const knob of VOWEN_ENV) {
      saved.set(knob.name, process.env[knob.name])
      process.env[knob.name] = knob.value
    }
    const prevExitCode = process.exitCode
    t.after(() => {
      for (const [key, val] of saved) {
        if (val === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = val
        }
      }
      process.exitCode = prevExitCode
    })

    process.exitCode = undefined
    await entry.fn()
    assert.equal(process.exitCode, undefined)
  })

  it('CLI responds to --describe', () => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /no-phone-home env knobs/u)
  })
})
