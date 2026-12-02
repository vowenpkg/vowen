import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { SPARKLE_DISABLE_KEYS } from '../../../../packages/ai/catalog/hooks/vowen/_shared/sparkle-auto-update.mts'
import type { SparkleStatus } from '../../../../packages/ai/catalog/hooks/vowen/_shared/sparkle-auto-update.mts'

const TARGET_URL = new URL(
  '../../../../.vowen/scripts/check/sparkle-auto-update-is-disabled.mts',
  import.meta.url,
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)
const SPARKLE_URL = new URL(
  '../../../../packages/ai/catalog/hooks/vowen/_shared/sparkle-auto-update.mts',
  import.meta.url,
).href
const SCRIPT_OUTPUT_URL = new URL(
  '../../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href
const IS_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/is-main-module.mts',
  import.meta.url,
).href
const RUN_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/main/run.mts',
  import.meta.url,
).href

interface LogEvent {
  kind: 'error' | 'fail' | 'log'
  message: string
}

interface MockState {
  auditResults: SparkleStatus[]
  events: LogEvent[]
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.sparkleAutoUpdateMocks')
const mockState: MockState = {
  auditResults: [],
  events: [],
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_QUERY = '?sau-mock=1'
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${SPARKLE_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sparkleAutoUpdateMocks')]
          export const SPARKLE_DISABLE_KEYS = ${JSON.stringify(SPARKLE_DISABLE_KEYS)}
          export function auditSparkleApps() {
            return state.auditResults
          }
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sparkleAutoUpdateMocks')]
          const logger = {
            error: message => state.events.push({ kind: 'error', message }),
            fail: message => state.events.push({ kind: 'fail', message }),
            log: message => state.events.push({ kind: 'log', message }),
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sparkleAutoUpdateMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === SPARKLE_URL ||
        resolved.url === SCRIPT_OUTPUT_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const { main } =
  await import('../../../../.vowen/scripts/check/sparkle-auto-update-is-disabled.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('sparkle-auto-update-is-disabled', () => {
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.exitCode = originalExitCode
    mockState.auditResults = []
    mockState.events.length = 0
  })

  it('passes when all detected apps are disabled or absent', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    mockState.auditResults = [
      {
        domain: 'dev.kdrag0n.MacVirt',
        enabledKeys: [],
        id: 'orbstack',
        name: 'OrbStack',
        reason: 'OrbStack Sparkle auto-update disabled (both keys false)',
        state: 'disabled',
      },
      {
        domain: 'com.example.App',
        enabledKeys: [],
        id: 'example',
        name: 'Example',
        reason: 'not macOS',
        state: 'absent',
      },
    ]

    process.exitCode = 1
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.events, [
      {
        kind: 'log',
        message:
          '  ok  orbstack: OrbStack Sparkle auto-update disabled (both keys false)',
      },
      {
        kind: 'log',
        message: '  --  example: not macOS (not applicable)',
      },
      {
        kind: 'log',
        message: 'sparkle auto-update: disabled on every detected app.',
      },
    ])
  })

  it('fails and prints defaults write remediation when an app still auto-updates', () => {
    mockState.auditResults = [
      {
        domain: 'com.example.Safe',
        enabledKeys: [],
        id: 'safe',
        name: 'Safe',
        reason: 'disabled',
        state: 'disabled',
      },
      {
        domain: 'dev.kdrag0n.MacVirt',
        enabledKeys: [...SPARKLE_DISABLE_KEYS],
        id: 'orbstack',
        name: 'OrbStack',
        reason: 'OrbStack Sparkle auto-update still on',
        state: 'enabled',
      },
    ]

    main()
    assert.equal(process.exitCode, 1)

    const fails = mockState.events.filter(e => e.kind === 'fail')
    assert.equal(fails.length, 1)
    assert.match(
      fails[0]?.message ?? '',
      /orbstack: OrbStack Sparkle auto-update still on/,
    )

    const errors = mockState.events
      .filter(e => e.kind === 'error')
      .map(e => e.message)
    assert.ok(
      errors.includes('[sparkle-auto-update] 1 app(s) still auto-update:'),
    )
    for (
      let index = 0, { length } = SPARKLE_DISABLE_KEYS;
      index < length;
      index += 1
    ) {
      const key = SPARKLE_DISABLE_KEYS[index]!
      assert.ok(
        errors.includes(
          `    fix: defaults write dev.kdrag0n.MacVirt ${key} -bool false`,
        ),
      )
    }
    assert.ok(
      errors.includes('    node .vowen/scripts/setup/security/tools.mts'),
    )
  })

  it('answers --help and --describe --json as a CLI entrypoint', () => {
    const helpRes = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(helpRes.status, 0, helpRes.stderr)
    assert.match(helpRes.stdout, /sparkle-auto-update-is-disabled\.mts/)

    const descRes = spawnSync(
      process.execPath,
      [TARGET_PATH, '--describe', '--json'],
      { encoding: 'utf8' },
    )
    assert.equal(descRes.status, 0, descRes.stderr)
    assert.match(descRes.stdout, /Sparkle-shipping macOS tool app/)
  })
})
