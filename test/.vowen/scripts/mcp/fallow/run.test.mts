import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  BoundedMcpCommandConfig,
  BoundedMcpCommandResult,
} from '../../../../../.vowen/scripts/mcp/command-process.mts'
import type { McpRequestHandler } from '../../../../../.vowen/scripts/mcp/protocol.mts'
import type { McpStdioWriter } from '../../../../../.vowen/scripts/mcp/stdio.mts'
import type { ScriptMeta } from '../../../../../.vowen/scripts/process/main/run.mts'

interface RunMockState {
  getScriptArgs: () => string[]
  isMainModule: () => boolean
  repoRoot: string
  runBoundedMcpCommand: (
    command: string,
    args: readonly string[],
    config: BoundedMcpCommandConfig,
  ) => Promise<BoundedMcpCommandResult>
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
  serveMcpStdio: (
    input: AsyncIterable<Uint8Array>,
    handle: McpRequestHandler,
    write: McpStdioWriter,
  ) => Promise<void>
}

const RUN_PATH = fileURLToPath(
  new URL('../../../../../.vowen/scripts/mcp/fallow/run.mts', import.meta.url),
)
const RUN_URL = pathToFileURL(RUN_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.mcp.fallow.run.mocks')

const state: RunMockState = {
  getScriptArgs: () => [],
  isMainModule: () => true,
  repoRoot: '/tmp/vowen-fallow-repo',
  runBoundedMcpCommand: async () => ({
    code: 0,
    stderr: '',
    stdout: JSON.stringify({
      exitCode: 0,
      data: { report: { kind: 'dead-code' } },
    }),
  }),
  runMainCalls: [],
  serveMcpStdio: async () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.mcp.fallow.run.mocks')]
export const REPO_ROOT = state.repoRoot
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.mcp.fallow.run.mocks')]
export function isMainModule() {
  return state.isMainModule()
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.mcp.fallow.run.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.mcp.fallow.run.mocks')]
export function getScriptArgs() {
  return state.getScriptArgs()
}
`)

const COMMAND_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.mcp.fallow.run.mocks')]
export async function runBoundedMcpCommand(command, args, config) {
  return await state.runBoundedMcpCommand(command, args, config)
}
`)

const STDIO_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.mcp.fallow.run.mocks')]
export async function writeMcpStdioResponse() {}
export async function serveMcpStdio(input, handle, write) {
  return await state.serveMcpStdio(input, handle, write)
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../command-process.mts') {
        return { shortCircuit: true, url: COMMAND_PROCESS_MOCK_URL }
      }
      if (specifier === '../stdio.mts') {
        return { shortCircuit: true, url: STDIO_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const runModule =
  await import('../../../../../.vowen/scripts/mcp/fallow/run.mts')
const {
  fallowMcpArguments,
  formatFallowMcpResult,
  handleFallowRequest,
  runFallowMcp,
} = runModule

test('entrypoint guard registers runFallowMcp with native JSON ScriptMeta', () => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.fn, runFallowMcp)
  assert.equal(
    entry.meta.describe,
    'serves configured deterministic Fallow checks over stdio MCP',
  )
  assert.equal(entry.meta.json, 'native')
  assert.match(
    entry.meta.help,
    /Usage: node \.vowen\/scripts\/mcp\/fallow\/run\.mts/u,
  )
})

test('fallowMcpArguments validates tool names and rejects options', () => {
  assert.deepEqual(fallowMcpArguments('analyze', {}), ['deadcode', '--json'])
  assert.deepEqual(fallowMcpArguments('find_duplicates', {}), [
    'duplication',
    '--json',
  ])

  assert.throws(
    () => fallowMcpArguments('analyze', { extra: true }),
    /Fallow MCP accepts analyze or find_duplicates without options\./u,
  )
  assert.throws(
    () => fallowMcpArguments('unknown_tool', {}),
    /Fallow MCP accepts analyze or find_duplicates without options\./u,
  )
})

test('formatFallowMcpResult handles invalid JSON, malformed payloads, and exit codes', () => {
  const badJson = formatFallowMcpResult('{bad-json', 0)
  assert.equal(Object.getPrototypeOf(badJson), null)
  assert.equal(badJson.isError, true)
  assert.match(badJson.content[0]!.text, /Fallow returned invalid JSON/u)

  const invalidPayloads = [
    JSON.stringify(null),
    JSON.stringify('string'),
    JSON.stringify({}),
    JSON.stringify({ exitCode: 1, data: { report: {} } }),
    JSON.stringify({ exitCode: 0, data: null }),
    JSON.stringify({ exitCode: 0, data: 'not-object' }),
    JSON.stringify({ exitCode: 0, data: {} }),
  ]
  for (const payload of invalidPayloads) {
    const formatted = formatFallowMcpResult(payload, 0)
    assert.equal(Object.getPrototypeOf(formatted), null)
    assert.equal(formatted.isError, true)
  }

  for (const status of [0, 1]) {
    const payload = { exitCode: status, data: { report: { count: status } } }
    const formatted = formatFallowMcpResult(JSON.stringify(payload), status)
    assert.equal(Object.getPrototypeOf(formatted), null)
    assert.equal(formatted.isError, false)
    assert.equal(formatted.content[0]!.text, JSON.stringify(payload))
  }

  const exitTwo = formatFallowMcpResult(
    JSON.stringify({ exitCode: 2, data: { report: {} } }),
    2,
  )
  assert.equal(exitTwo.isError, true)
})

test('handleFallowRequest serves MCP tools and forwards bounded execution', async () => {
  const controller = new AbortController()
  const calls: Array<{
    command: string
    args: readonly string[]
    config: BoundedMcpCommandConfig
  }> = []

  state.runBoundedMcpCommand = async (command, args, config) => {
    calls.push({ command, args, config })
    return {
      code: 1,
      stderr: '',
      stdout: JSON.stringify({
        exitCode: 1,
        data: { report: { kind: 'dupes', stats: { clone_groups: 1 } } },
      }),
    }
  }

  const listResponse = await handleFallowRequest(
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { signal: controller.signal },
  )
  assert.equal(listResponse?.['id'], 1)

  const callResponse = await handleFallowRequest(
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'find_duplicates', arguments: {} },
    },
    { signal: controller.signal },
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.command, process.execPath)
  assert.deepEqual(calls[0]!.args, [
    path.join(state.repoRoot, '.vowen/scripts/analysis/fallow.mts'),
    'duplication',
    '--json',
  ])
  assert.equal(calls[0]!.config.cwd, state.repoRoot)
  assert.equal(calls[0]!.config.maxBuffer, 16 * 1024 * 1024)
  assert.equal(calls[0]!.config.timeout, 150_000)
  assert.equal(calls[0]!.config.signal, controller.signal)
  const result = callResponse?.['result'] as {
    isError: boolean
    content: Array<{ text: string }>
  }
  assert.equal(result.isError, false)

  // Call without context (optional context?.signal branch).
  const noContextResponse = await handleFallowRequest({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'analyze', arguments: {} },
  })
  assert.equal(calls.length, 2)
  assert.equal(calls[1]!.config.signal, undefined)
  const noCtxResult = noContextResponse?.['result'] as { isError: boolean }
  assert.equal(noCtxResult.isError, false)

  // Aborted context throws before running bounded command.
  const aborted = new AbortController()
  aborted.abort(new Error('request cancelled'))
  const abortedResponse = await handleFallowRequest(
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'analyze', arguments: {} },
    },
    { signal: aborted.signal },
  )
  assert.equal(calls.length, 2)
  const abortedResult = abortedResponse?.['result'] as {
    isError: boolean
    content: Array<{ text: string }>
  }
  assert.equal(abortedResult.isError, true)
  assert.match(abortedResult.content[0]!.text, /request cancelled/u)
})

test('runFallowMcp rejects unexpected args and serves stdio when args are empty', async t => {
  t.after(() => {
    state.getScriptArgs = () => []
    state.serveMcpStdio = async () => undefined
  })

  state.getScriptArgs = () => ['--unexpected']
  await assert.rejects(
    () => runFallowMcp(),
    /Fallow MCP accepts only --json for its native protocol stream\./u,
  )

  state.getScriptArgs = () => []
  let servedArgs: unknown[] | undefined
  state.serveMcpStdio = async (input, handle, write) => {
    servedArgs = [input, handle, write]
  }
  await runFallowMcp()
  assert.equal(servedArgs?.[0], process.stdin)
  assert.equal(servedArgs?.[1], handleFallowRequest)
  assert.equal(typeof servedArgs?.[2], 'function')
})

test('CLI entrypoint responds to --describe --json, --help, and stdio MCP calls', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fallow-mcp-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // Exercise the real CLI entrypoint via registerHooks preload.
  const preload = path.join(dir, 'preload.mjs')
  const cmdMock = path.join(dir, 'cmd-mock.mjs')
  writeFileSync(
    cmdMock,
    `export async function runBoundedMcpCommand() {
  return {
    code: 0,
    stderr: '',
    stdout: JSON.stringify({ exitCode: 0, data: { report: { ok: true } } }),
  }
}\n`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === ${JSON.stringify(RUN_URL)} && specifier === '../command-process.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(cmdMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preload, RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.equal(
    manifest.description,
    'serves configured deterministic Fallow checks over stdio MCP',
  )

  const helpRun = spawnSync(
    process.execPath,
    ['--import', preload, RUN_PATH, '--help'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Tools: analyze, find_duplicates\./u)

  const stdioRun = spawnSync(
    process.execPath,
    ['--import', preload, RUN_PATH, '--json'],
    {
      cwd: dir,
      encoding: 'utf8',
      input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`,
      timeout: 15_000,
    },
  )
  assert.equal(stdioRun.status, 0, stdioRun.stderr)
  const rpcReply = JSON.parse(stdioRun.stdout.trim()) as {
    id: number
    jsonrpc: string
    result: Record<string, unknown>
  }
  assert.deepEqual(rpcReply, { id: 1, jsonrpc: '2.0', result: {} })
})
