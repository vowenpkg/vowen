import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { VOWEN_ENV } from '../../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/env.mts'

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/check/agent/settings-env-matches-vowen-env.mts',
    import.meta.url,
  ),
)

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-settings-env-'))
after(() => {
  rmSync(tmpRoot, { recursive: true, force: true })
})

interface LogEntry {
  level: 'fail' | 'group' | 'groupEnd' | 'log'
  message?: string | undefined
}

interface MockState {
  debugCalls: Array<{ ns: string; args: unknown[] }>
  logs: LogEntry[]
  repoRoot: string
}

const MOCK_KEY = Symbol.for('vowen.test.settingsEnvMatchesMocks')
const mockState: MockState = {
  debugCalls: [],
  logs: [],
  repoRoot: tmpRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:settings-env-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.settingsEnvMatchesMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:settings-env-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.settingsEnvMatchesMocks')]
          const logger = {
            fail: message => state.logs.push({ level: 'fail', message }),
            group: () => state.logs.push({ level: 'group' }),
            groupEnd: () => state.logs.push({ level: 'groupEnd' }),
            log: message => state.logs.push({ level: 'log', message }),
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:settings-env-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.settingsEnvMatchesMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/agent/settings-env-matches-vowen-env.mts',
      )
    ) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:settings-env-paths' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:settings-env-script-output' }
      }
      if (specifier === '../debug.mts') {
        return { shortCircuit: true, url: 'mock:settings-env-debug' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { findSettingsEnvViolations, main } =
  await import('../../../../../.vowen/scripts/check/agent/settings-env-matches-vowen-env.mts')

after(() => {
  hooks.deregister()
})

function canonicalEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const knob of VOWEN_ENV) {
    env[knob.name] = knob.value
  }
  return env
}

function resetClaudeDir(): string {
  const claudeDir = path.join(tmpRoot, '.claude')
  rmSync(claudeDir, { recursive: true, force: true })
  return claudeDir
}

describe('settings-env-matches-vowen-env', () => {
  it('flags missing, non-string, and mismatched VOWEN_ENV knobs while ignoring extra keys', () => {
    assert.equal(findSettingsEnvViolations(null).length, VOWEN_ENV.length)
    assert.equal(findSettingsEnvViolations('invalid').length, VOWEN_ENV.length)
    assert.equal(findSettingsEnvViolations({}).length, VOWEN_ENV.length)

    const validEnv = canonicalEnv()
    validEnv['CUSTOM_USER_VAR'] = 'ok'
    assert.deepEqual(findSettingsEnvViolations({ env: validEnv }), [])

    const firstKnob = VOWEN_ENV[0]!
    const secondKnob = VOWEN_ENV[1]!
    const drifted: Record<string, unknown> = {
      ...canonicalEnv(),
      [firstKnob.name]: 999,
      [secondKnob.name]: 'wrong-value',
    }
    delete drifted[VOWEN_ENV[2]!.name]

    assert.deepEqual(findSettingsEnvViolations({ env: drifted }), [
      { name: firstKnob.name, expected: firstKnob.value, actual: undefined },
      {
        name: secondKnob.name,
        expected: secondKnob.value,
        actual: 'wrong-value',
      },
      {
        name: VOWEN_ENV[2]!.name,
        expected: VOWEN_ENV[2]!.value,
        actual: undefined,
      },
    ])
  })

  it('skips cleanly when .claude/settings.json is missing or invalid JSON', async t => {
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
      resetClaudeDir()
    })

    resetClaudeDir()
    mockState.debugCalls.length = 0
    mockState.logs.length = 0
    process.exitCode = undefined
    await main()
    assert.equal(mockState.debugCalls.length, 1)
    assert.match(
      String(mockState.debugCalls[0]!.args[0]),
      /No \.claude\/settings\.json/,
    )
    assert.equal(process.exitCode, undefined)

    const claudeDir = resetClaudeDir()
    mkdirSync(claudeDir, { recursive: true })
    writeFileSync(path.join(claudeDir, 'settings.json'), '{bad json', 'utf8')
    mockState.debugCalls.length = 0
    await main()
    assert.equal(mockState.debugCalls.length, 1)
    assert.match(
      String(mockState.debugCalls[0]!.args[0]),
      /No \.claude\/settings\.json/,
    )
  })

  it('logs debug summary when all VOWEN_ENV knobs match', async t => {
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
      resetClaudeDir()
    })

    const claudeDir = resetClaudeDir()
    mkdirSync(claudeDir, { recursive: true })
    writeFileSync(
      path.join(claudeDir, 'settings.json'),
      JSON.stringify({ env: canonicalEnv() }),
      'utf8',
    )
    mockState.debugCalls.length = 0
    mockState.logs.length = 0
    process.exitCode = undefined
    await main()
    assert.equal(mockState.logs.length, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.match(
      String(mockState.debugCalls[0]!.args[0]),
      /carries all \d+ VOWEN_ENV knobs/,
    )
    assert.equal(process.exitCode, undefined)
  })

  it('reports every missing or drifted knob and sets exitCode 1', async t => {
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
      resetClaudeDir()
    })

    const firstKnob = VOWEN_ENV[0]!
    const secondKnob = VOWEN_ENV[1]!
    const env = canonicalEnv()
    env[firstKnob.name] = 'drifted'
    delete env[secondKnob.name]

    const claudeDir = resetClaudeDir()
    mkdirSync(claudeDir, { recursive: true })
    writeFileSync(
      path.join(claudeDir, 'settings.json'),
      JSON.stringify({ env }),
      'utf8',
    )

    mockState.logs.length = 0
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.logs[0]?.level, 'fail')
    const loggedText = mockState.logs.map(l => l.message ?? '').join('\n')
    assert.match(
      loggedText,
      new RegExp(
        `${firstKnob.name}: wanted "${firstKnob.value}", saw "drifted"`,
      ),
    )
    assert.match(
      loggedText,
      new RegExp(
        `${secondKnob.name}: wanted "${secondKnob.value}", saw nothing`,
      ),
    )
    assert.match(
      loggedText,
      /template\/base\/universal\/\.claude\/settings\.json/,
    )
  })

  it('exits 0 on --help when executed as CLI entrypoint', () => {
    const res = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0)
    assert.match(res.stdout, /settings-env-matches-vowen-env\.mts/)
  })
})
