import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  AnthropicKeySource,
  ResolvedAnthropicKey,
} from '../../../../../../.vowen/scripts/ai/anthropic-key.mts'

interface KeyCommandMockState {
  anthropicKeySources?:
    | (() => Promise<readonly AnthropicKeySource[]>)
    | undefined
  opencodeAuthPath?: (() => string) | undefined
  resolveAnthropicApiKey?:
    | (() => Promise<ResolvedAnthropicKey | undefined>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.anthropic-key-command.test.mocks')
const mockState: KeyCommandMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const AI_DIR = path.resolve(process.cwd(), '.vowen/scripts/ai')
const TARGET_PATH = path.join(AI_DIR, 'balancer/anthropic/key-command.mts')
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const ANTHROPIC_KEY_URL = pathToFileURL(
  path.join(AI_DIR, 'anthropic-key.mts'),
).href
const OPENCODE_AUTH_URL = pathToFileURL(
  path.join(AI_DIR, 'opencode/auth.mts'),
).href
const MOCK_QUERY = '?anthropic-key-command-mock=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${ANTHROPIC_KEY_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.anthropic-key-command.test.mocks')]
export async function anthropicKeySources() {
  return state.anthropicKeySources ? state.anthropicKeySources() : []
}
export async function resolveAnthropicApiKey() {
  return state.resolveAnthropicApiKey ? state.resolveAnthropicApiKey() : undefined
}
`,
  ],
  [
    `${OPENCODE_AUTH_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.anthropic-key-command.test.mocks')]
export function opencodeAuthPath() {
  return state.opencodeAuthPath ? state.opencodeAuthPath() : '/tmp/opencode/auth.json'
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, statusLines } =
  await import('../../../../../../.vowen/scripts/ai/balancer/anthropic/key-command.mts')

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/ai/balancer/anthropic/key-command.mts',
    import.meta.url,
  ),
)

describe('anthropic-key-command', () => {
  beforeEach(() => {
    mockState.anthropicKeySources = undefined
    mockState.opencodeAuthPath = undefined
    mockState.resolveAnthropicApiKey = undefined
  })

  it('formats statusLines when no sources hold a key and when sources exist', async () => {
    mockState.anthropicKeySources = async () => []
    mockState.opencodeAuthPath = () => '/tmp/mock-xdg/opencode/auth.json'

    const emptyLines = await statusLines()
    assert.equal(emptyLines.length, 4)
    assert.equal(emptyLines[0], 'No Anthropic API key found.')
    assert.match(emptyLines[1]!, /\/tmp\/mock-xdg\/opencode\/auth\.json/)

    mockState.anthropicKeySources = async () => ['env', 'opencode']
    const foundLines = await statusLines()
    assert.deepEqual(foundLines, [
      'Anthropic API key available from: env, opencode.',
      '  The helper will use env, the highest-priority source holding one.',
    ])
  })

  it('handles --status with and without available keys', async t => {
    const savedArgv = process.argv
    const stderrChunks: string[] = []
    const stdoutChunks: string[] = []
    t.after(() => {
      process.argv = savedArgv
    })
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
      stdoutChunks.push(String(chunk))
      return true
    })

    process.argv = ['node', 'anthropic-key-command.mts', '--status']
    mockState.anthropicKeySources = async () => []
    assert.equal(await main(), 1)
    assert.equal(stdoutChunks.length, 0)
    assert.match(stderrChunks.join(''), /No Anthropic API key found\./)

    stderrChunks.length = 0
    mockState.anthropicKeySources = async () => ['keychain']
    assert.equal(await main(), 0)
    assert.equal(stdoutChunks.length, 0)
    assert.match(
      stderrChunks.join(''),
      /Anthropic API key available from: keychain\./,
    )
  })

  it('handles default resolution: missing key, --json, and bare stdout key', async t => {
    const savedArgv = process.argv
    const stderrChunks: string[] = []
    const stdoutChunks: string[] = []
    t.after(() => {
      process.argv = savedArgv
    })
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
      stdoutChunks.push(String(chunk))
      return true
    })

    process.argv = ['node', 'anthropic-key-command.mts']
    mockState.resolveAnthropicApiKey = async () => undefined
    mockState.anthropicKeySources = async () => []
    assert.equal(await main(), 1)
    assert.equal(stdoutChunks.length, 0)
    assert.match(stderrChunks.join(''), /No Anthropic API key found\./)

    stderrChunks.length = 0
    process.argv = ['node', 'anthropic-key-command.mts', '--json']
    mockState.resolveAnthropicApiKey = async () => ({
      key: 'sk-ant-secret-key-value-12345',
      source: 'opencode',
    })
    const jsonResult = await main()
    assert.deepEqual(jsonResult, {
      data: { available: true, source: 'opencode' },
      exitCode: 0,
    })
    assert.equal(stdoutChunks.length, 0)

    process.argv = ['node', 'anthropic-key-command.mts']
    assert.equal(await main(), 0)
    assert.equal(stdoutChunks.join(''), 'sk-ant-secret-key-value-12345')
  })

  it('runs CLI entrypoint via --import registerHooks without real credentials', t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-key-cmd-cli-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const hookPath = path.join(tmp, 'mock-hooks.mjs')
    writeFileSync(
      hookPath,
      `
import { registerHooks } from 'node:module'

const targetUrl = ${JSON.stringify(TARGET_URL)}
const keyUrl = ${JSON.stringify(ANTHROPIC_KEY_URL)}
const opencodeUrl = ${JSON.stringify(OPENCODE_AUTH_URL)}
const keyMockUrl = keyUrl + '?cli-mock=1'
const opencodeMockUrl = opencodeUrl + '?cli-mock=1'

const sources = new Map([
  [
    keyMockUrl,
    \`
const mode = process.env.VOWEN_TEST_KEY_MODE ?? 'none'
export async function anthropicKeySources() {
  return mode === 'none' ? [] : [mode]
}
export async function resolveAnthropicApiKey() {
  if (mode === 'none') return undefined
  return { key: 'sk-ant-cli-test-key-1234567890', source: mode }
}
\`,
  ],
  [
    opencodeMockUrl,
    \`
export function opencodeAuthPath() {
  return '/tmp/isolated-opencode/auth.json'
}
\`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      const resolved = nextResolve(specifier, context)
      const mocked = resolved.url + '?cli-mock=1'
      if (sources.has(mocked)) {
        return { ...resolved, url: mocked }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = sources.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})
`,
    )

    const runCli = (args: readonly string[], mode: string) =>
      spawnSync(process.execPath, ['--import', hookPath, scriptPath, ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          VOWEN_TEST_KEY_MODE: mode,
        },
      })

    const describeRes = runCli(['--describe'], 'none')
    assert.equal(describeRes.status, 0, describeRes.stderr)
    assert.match(describeRes.stdout, /reports the Anthropic key/)

    const jsonRes = runCli(['--json'], 'env')
    assert.equal(jsonRes.status, 0, jsonRes.stderr)
    const parsed = JSON.parse(jsonRes.stdout) as {
      data: { available: boolean; source: string }
      exitCode: number
      ok: boolean
    }
    assert.equal(parsed.ok, true)
    assert.equal(parsed.exitCode, 0)
    assert.deepEqual(parsed.data, { available: true, source: 'env' })

    const rawRes = runCli([], 'keychain')
    assert.equal(rawRes.status, 0, rawRes.stderr)
    assert.equal(rawRes.stdout, 'sk-ant-cli-test-key-1234567890')

    const missingRes = runCli(['--status'], 'none')
    assert.equal(missingRes.status, 1)
    assert.equal(missingRes.stdout, '')
    assert.match(missingRes.stderr, /\/tmp\/isolated-opencode\/auth\.json/)
  })
})
