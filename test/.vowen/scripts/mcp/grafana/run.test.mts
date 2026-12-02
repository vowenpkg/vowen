import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const RUN_PATH = path.join(SCRIPTS_DIR, 'mcp/grafana/run.mts')
const RUN_URL = pathToFileURL(RUN_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.mcpGrafanaRunMocks')

interface MockState {
  scriptArgs: string[]
  toolCalls: Array<{
    name: string
    args: Record<string, unknown>
    options: unknown
  }>
  serveCalls: Array<{
    input: unknown
    handle: unknown
    write: unknown
  }>
}

const mockState: MockState = {
  scriptArgs: [],
  toolCalls: [],
  serveCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:grafana-run-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpGrafanaRunMocks')]
          export async function callGrafanaTool(name, args, options) {
            state.toolCalls.push({ name, args, options })
            return { content: [{ type: 'text', text: 'mocked-ok' }] }
          }
        `,
      }
    }
    if (url === 'mock:grafana-run-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpGrafanaRunMocks')]
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
        `,
      }
    }
    if (url === 'mock:grafana-run-stdio') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpGrafanaRunMocks')]
          export function writeMcpStdioResponse() {}
          export async function serveMcpStdio(input, handle, write) {
            state.serveCalls.push({ input, handle, write })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      if (specifier === './client.mts') {
        return { shortCircuit: true, url: 'mock:grafana-run-client' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:grafana-run-script-output' }
      }
      if (specifier === '../stdio.mts') {
        return { shortCircuit: true, url: 'mock:grafana-run-stdio' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { handleGrafanaRequest, runGrafanaMcp } =
  await import('../../../../../.vowen/scripts/mcp/grafana/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('handleGrafanaRequest serves tools/list and forwards tools/call with context', async () => {
  mockState.toolCalls = []
  const listRes = await handleGrafanaRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/list',
  })
  assert.ok(listRes && 'result' in listRes)

  const signal = new AbortController().signal
  const callRes = await handleGrafanaRequest(
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'list_datasources', arguments: {} },
    },
    { signal },
  )
  assert.deepEqual(callRes, {
    __proto__: null,
    id: 2,
    jsonrpc: '2.0',
    result: { content: [{ type: 'text', text: 'mocked-ok' }] },
  })
  assert.equal(mockState.toolCalls.length, 1)
  assert.equal(mockState.toolCalls[0]?.name, 'list_datasources')
  assert.deepEqual(mockState.toolCalls[0]?.args, {})
  assert.deepEqual(mockState.toolCalls[0]?.options, {
    context: { signal },
  })
})

test('runGrafanaMcp rejects extra args and starts stdio server otherwise', async () => {
  mockState.scriptArgs = ['--unexpected']
  mockState.serveCalls = []
  await assert.rejects(runGrafanaMcp(), {
    message: /Grafana MCP accepts only --json for its protocol stream/,
  })
  assert.equal(mockState.serveCalls.length, 0)

  mockState.scriptArgs = []
  await runGrafanaMcp()
  assert.equal(mockState.serveCalls.length, 1)
  assert.equal(mockState.serveCalls[0]?.input, process.stdin)
  assert.equal(mockState.serveCalls[0]?.handle, handleGrafanaRequest)
})

test('run.mts CLI entrypoint handles --describe, --help, and isMainModule run', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'grafana-run-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.match(manifest.description, /Grafana/)

  const helpRun = spawnSync(process.execPath, [RUN_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/mcp\/grafana\/run\.mts/,
  )

  const run = spawnSync(process.execPath, [RUN_PATH, '--json'], {
    cwd: dir,
    encoding: 'utf8',
    input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`,
  })
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(JSON.parse(run.stdout.trim()), {
    id: 1,
    jsonrpc: '2.0',
    result: {},
  })
})
