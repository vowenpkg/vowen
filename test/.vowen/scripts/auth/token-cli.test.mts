import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { TokenLookup } from '../../../../.vowen/scripts/setup/security/lib/api-token.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const SCRIPT_PATH = path.join(REPO_ROOT, '.vowen/scripts/auth/token-cli.mts')
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.auth.token_cli.mocks')

interface SpawnCall {
  readonly args: readonly string[]
  readonly command: string
  readonly options: Record<string, unknown>
}

interface TokenCliMockState {
  findApiToken: (options?: Record<string, unknown>) => Promise<TokenLookup>
  logs: string[]
  probeApiTokenResolution: () => Promise<TokenLookup>
  secretResolversFromSetting: (repoRoot: string) => Promise<readonly unknown[]>
  spawnCalls: SpawnCall[]
  spawnResult: { code: number | null | undefined }
}

const state: TokenCliMockState = {
  findApiToken: async () => ({ token: undefined, source: undefined }),
  logs: [],
  probeApiTokenResolution: async () => ({
    token: undefined,
    source: undefined,
  }),
  secretResolversFromSetting: async () => [],
  spawnCalls: [],
  spawnResult: { code: 0 },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const API_TOKEN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.auth.token_cli.mocks')]
export function findApiToken(options) {
  return state.findApiToken(options)
}
export function probeApiTokenResolution() {
  return state.probeApiTokenResolution()
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.auth.token_cli.mocks')]
export function getScriptLogger() {
  return {
    log(message) {
      state.logs.push(String(message))
    },
  }
}
export function scriptStdio(stdio, options = {}) {
  const argv = options.argv ?? []
  return argv.includes('--json') ? ['inherit', 2, 'inherit'] : stdio
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.auth.token_cli.mocks')]
export async function spawn(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args: [...args], options })
  return state.spawnResult
}
`)

const RESOLVERS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.auth.token_cli.mocks')]
export function secretResolversFromSetting(repoRoot) {
  return state.secretResolversFromSetting(repoRoot)
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../setup/security/lib/api-token.mts') {
        return { shortCircuit: true, url: API_TOKEN_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === './resolvers.mts') {
        return { shortCircuit: true, url: RESOLVERS_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})
after(() => hook.deregister())

const { SCRIPT_META, main } =
  await import('../../../../.vowen/scripts/auth/token-cli.mts')

beforeEach(() => {
  state.findApiToken = async () => ({ token: undefined, source: undefined })
  state.logs = []
  state.probeApiTokenResolution = async () => ({
    token: undefined,
    source: undefined,
  })
  state.secretResolversFromSetting = async () => []
  state.spawnCalls = []
  state.spawnResult = { code: 0 }
})

test('SCRIPT_META declares commandBoundary and result json mode', () => {
  assert.equal(SCRIPT_META.commandBoundary, '--exec')
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.describe, /Vowen API token/)
  assert.match(SCRIPT_META.help, /--exec <command>/)
})

test('main probes inherited environment without executing a child', async () => {
  state.probeApiTokenResolution = async () => ({
    token: 'tok-123456',
    source: 'env',
  })

  const result = await main({ argv: [] })
  assert.deepEqual(result, {
    exitCode: 0,
    data: { source: 'env', length: 10 },
  })
  assert.deepEqual(state.logs, [JSON.stringify({ source: 'env', length: 10 })])

  // With --json, logger is suppressed and empty probe uses undefined source / 0 length.
  state.logs = []
  state.probeApiTokenResolution = async () => ({
    token: undefined,
    source: undefined,
  })
  const prevArgv = process.argv
  process.argv = ['node', SCRIPT_PATH, '--json']
  try {
    const jsonResult = await main()
    assert.deepEqual(jsonResult, {
      exitCode: 0,
      data: { source: undefined, length: 0 },
    })
    assert.deepEqual(state.logs, [])
  } finally {
    process.argv = prevArgv
  }
})

test('main rejects invalid wrapper flags or missing/flag-like --exec command', async () => {
  await assert.rejects(() => main({ argv: ['--bogus'] }), {
    message: /Credential command is invalid/,
  })
  await assert.rejects(() => main({ argv: ['--exec'] }), {
    message: /Credential command is invalid/,
  })
  await assert.rejects(() => main({ argv: ['--exec', '-bad'] }), {
    message: /Credential command is invalid/,
  })
  await assert.rejects(() => main({ argv: ['--bad', '--exec', 'echo'] }), {
    message: /Credential command is invalid/,
  })
})

test('main --exec resolves token, injects aliases, and propagates child exit code', async () => {
  await assert.rejects(() => main({ argv: ['--exec', 'echo', 'hi'] }), {
    message: /Credential resolution failed/,
  })

  const fakeResolver = {
    name: 'mock-resolver',
    diagnose: async () => 'ok',
    discover: async () => 'tok',
  }
  let seenOptions: Record<string, unknown> | undefined
  state.secretResolversFromSetting = async () => [fakeResolver]
  state.findApiToken = async options => {
    seenOptions = options
    return { token: 'resolved-secret', source: 'one-password' }
  }
  state.spawnResult = { code: 7 }

  const prevExitCode = process.exitCode
  try {
    const result = await main({
      argv: ['--json', '--exec', 'node', '-e', 'process.exit(7)'],
    })
    assert.deepEqual(result, { exitCode: 7 })
    assert.equal(process.exitCode, 7)
  } finally {
    process.exitCode = prevExitCode
  }

  assert.deepEqual(seenOptions, { secretResolvers: [fakeResolver] })
  assert.equal(state.spawnCalls.length, 1)
  const call = state.spawnCalls[0]!
  assert.equal(call.command, 'node')
  assert.deepEqual(call.args, ['-e', 'process.exit(7)'])
  assert.equal(call.options['cwd'], REPO_ROOT)
  assert.equal(call.options['throws'], false)
  assert.deepEqual(call.options['stdio'], ['inherit', 2, 'inherit'])
  const childEnv = call.options['env'] as Record<string, string | undefined>
  assert.equal(childEnv['SOCKET_API_TOKEN'], 'resolved-secret')
  assert.equal(childEnv['SOCKET_API_KEY'], 'resolved-secret')

  // Null exit code falls back to 1.
  state.spawnResult = { code: null }
  try {
    const nullCodeResult = await main({ argv: ['--exec', 'true'] })
    assert.deepEqual(nullCodeResult, { exitCode: 1 })
    assert.equal(process.exitCode, 1)
  } finally {
    process.exitCode = prevExitCode
  }
})

test('CLI entrypoint handles --help, --describe --json, and main() under isMainModule', t => {
  const help = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /--exec <command>/)

  const describe = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describe.status, 0, describe.stderr)
  const manifest = JSON.parse(describe.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'token-cli.mts')
  assert.match(manifest.description, /Vowen API token/)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-token-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const preloadPath = path.join(dir, 'preload.mjs')
  const apiTokenMockPath = path.join(dir, 'api-token-mock.mjs')
  const resolversMockPath = path.join(dir, 'resolvers-mock.mjs')
  const childMockPath = path.join(dir, 'child-mock.mjs')

  writeFileSync(
    apiTokenMockPath,
    `export async function probeApiTokenResolution() {
  return process.env.TEST_CLI_TOKEN
    ? { token: process.env.TEST_CLI_TOKEN, source: 'env' }
    : { token: undefined, source: undefined }
}
export async function findApiToken() {
  return { token: 'cli-injected-token', source: 'env' }
}
`,
  )
  writeFileSync(
    resolversMockPath,
    `export async function secretResolversFromSetting() { return [] }\n`,
  )
  writeFileSync(
    childMockPath,
    `export async function spawn(command, args = [], options = {}) {
  return {
    code: options.env?.SOCKET_API_TOKEN === 'cli-injected-token' ? 0 : 2,
    signal: null,
  }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/auth/token-cli.mts')) {
      if (specifier === '../setup/security/lib/api-token.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(apiTokenMockPath).href)} }
      }
      if (specifier === './resolvers.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(resolversMockPath).href)} }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMockPath).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const probeJson = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--json'],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_CLI_TOKEN: 'abc123' },
    },
  )
  assert.equal(probeJson.status, 0, probeJson.stderr)
  const parsed = JSON.parse(probeJson.stdout) as {
    data: { length: number; source: string }
    ok: boolean
  }
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.data, { source: 'env', length: 6 })

  const execCli = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--exec', 'true'],
    { encoding: 'utf8' },
  )
  assert.equal(execCli.status, 0, execCli.stderr)
})
