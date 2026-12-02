import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface FakeChildProcess extends EventEmitter {
  kill(signal?: string): boolean
  stdin: PassThrough | null
  stdout: PassThrough | null
}

interface SpawnChildCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface AgentBrowserMockState {
  envWithNodeOnPath: () => NodeJS.ProcessEnv
  isMainModule: boolean
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: Record<string, unknown>
  }>
  spawnCalls: SpawnChildCall[]
  spawnChild: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => FakeChildProcess
  stderr: PassThrough
  stdin: PassThrough
  stdout: PassThrough
}

const MOCK_KEY = Symbol.for('vowen.test.mcpAgentBrowserRunMocks')

function createMockState(): AgentBrowserMockState {
  return {
    envWithNodeOnPath: () => ({
      AGENT_BROWSER_STALE: '1',
      PATH: path.dirname(process.execPath),
    }),
    isMainModule: true,
    runMainCalls: [],
    spawnCalls: [],
    spawnChild: () => {
      throw new Error('unmocked spawnChild')
    },
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    stdout: new PassThrough(),
  }
}

const mockState = createMockState()
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const RUN_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/mcp/agent-browser/run.mts',
    import.meta.url,
  ),
)
const RUN_URL = pathToFileURL(RUN_PATH).href
const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const UTIL_URL = resolveUrl('../../../../../.vowen/scripts/mcp/util.mts')
const IS_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/is-main-module.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/main/run.mts',
)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ab-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpAgentBrowserRunMocks')]
          export function spawn(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnChild(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:ab-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import realProcess from 'node:process'
          const state = globalThis[Symbol.for('vowen.test.mcpAgentBrowserRunMocks')]
          export default new Proxy(realProcess, {
            get(target, prop) {
              if (prop === 'stdin') return state.stdin
              if (prop === 'stdout') return state.stdout
              if (prop === 'stderr') return state.stderr
              const value = Reflect.get(target, prop, target)
              return typeof value === 'function' ? value.bind(target) : value
            },
          })
        `,
      }
    }
    if (url === 'mock:ab-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpAgentBrowserRunMocks')]
          export function envWithNodeOnPath() {
            return state.envWithNodeOnPath()
          }
        `,
      }
    }
    if (url === 'mock:ab-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpAgentBrowserRunMocks')]
          export function isMainModule() { return state.isMainModule }
        `,
      }
    }
    if (url === 'mock:ab-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpAgentBrowserRunMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:ab-child-process' }
      }
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:ab-process' }
      }
      const resolved = nextResolve(specifier, context)
      if (resolved.url === UTIL_URL) {
        return { shortCircuit: true, url: 'mock:ab-util' }
      }
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:ab-is-main' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:ab-run-main' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  filterAgentBrowserInitializeResponse,
  filterAgentBrowserToolList,
  prepareAgentBrowserRequest,
  runAgentBrowserMcp,
} = await import('../../../../../.vowen/scripts/mcp/agent-browser/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function createFakeStdin(): PassThrough {
  const stdin = new PassThrough()
  const originalDestroy = stdin.destroy.bind(stdin)
  stdin.destroy = (error?: Error) => {
    if (!stdin.destroyed && !stdin.readableEnded) {
      if (!stdin.writableEnded) {
        stdin.push(null)
      } else {
        stdin.read()
      }
    }
    return originalDestroy(error)
  }
  return stdin
}

function resetMocks(): void {
  mockState.envWithNodeOnPath = () => ({
    AGENT_BROWSER_STALE: '1',
    PATH: path.dirname(process.execPath),
  })
  mockState.spawnCalls.length = 0
  mockState.stdin = createFakeStdin()
  mockState.stdout = new PassThrough()
  mockState.stderr = new PassThrough()
}

function createFakeChild(options?: {
  missingStreams?: boolean
}): FakeChildProcess & { killCalls: string[] } {
  const child = new EventEmitter() as FakeChildProcess & {
    killCalls: string[]
  }
  child.killCalls = []
  child.kill = (signal = 'SIGTERM') => {
    child.killCalls.push(signal)
    return true
  }
  child.stdin = options?.missingStreams ? null : new PassThrough()
  child.stdout = options?.missingStreams ? null : new PassThrough()
  return child
}

function readStreamText(stream: PassThrough): string {
  const chunks: Buffer[] = []
  let chunk = stream.read() as Buffer | null
  while (chunk !== null) {
    chunks.push(chunk)
    chunk = stream.read() as Buffer | null
  }
  return Buffer.concat(chunks).toString('utf8')
}

test('top-level entrypoint registers runAgentBrowserMcp with runMain', async () => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const call = mockState.runMainCalls[0]
  assert.ok(call)
  assert.equal(call.meta['json'], 'result')
  assert.match(String(call.meta['describe']), /read-only agent-browser MCP/)

  const child = createFakeChild()
  mockState.spawnChild = () => {
    queueMicrotask(() => {
      child.stdout?.end()
      child.emit('close', 0)
    })
    return child
  }
  mockState.stdin.end()

  assert.equal(await call.fn(), 0)
})

test('filterAgentBrowserToolList sanitizes read-only tools and drops blocked tools and arguments', () => {
  assert.equal(filterAgentBrowserToolList(null), null)
  assert.equal(
    filterAgentBrowserToolList({ result: 'bad' }).toString(),
    '[object Object]',
  )

  const nonArrayTools = { jsonrpc: '2.0', id: 1, result: { tools: 'none' } }
  assert.equal(filterAgentBrowserToolList(nonArrayTools), nonArrayTools)

  const response = {
    jsonrpc: '2.0',
    id: 1,
    result: {
      extra: 'preserved',
      tools: [
        'invalid-tool',
        { name: 123 },
        { name: 'agent_browser_click', description: 'click' },
        { name: 'agent_browser_back', description: 'go back' },
        {
          name: 'agent_browser_open',
          description: 'upstream open',
          annotations: { openWorldHint: true },
          inputSchema: {
            type: 'object',
            properties: {
              url: { type: 'string' },
              allowWrite: { type: 'boolean' },
              session: { type: 'string' },
            },
            required: ['url', 'allowWrite', 42],
          },
        },
        {
          name: 'agent_browser_get_text',
          description: 'Get text from element',
          inputSchema: {
            type: 'object',
            properties: {
              selector: { type: 'string' },
              headed: { type: 'boolean' },
            },
          },
        },
      ],
    },
  }

  const filtered = filterAgentBrowserToolList(response) as {
    result: {
      extra: string
      tools: Array<Record<string, unknown>>
    }
  }
  assert.equal(filtered.result.extra, 'preserved')
  assert.equal(filtered.result.tools.length, 3)
  assert.deepEqual(filtered.result.tools[0], {
    name: 'agent_browser_back',
    description: 'go back',
  })

  const openTool = filtered.result.tools[1]
  assert.ok(openTool)
  assert.equal(
    openTool['description'],
    'Open an HTTP or HTTPS page in the connector’s browser. Page interaction is disabled.',
  )
  assert.deepEqual(openTool['annotations'], {
    openWorldHint: true,
    readOnlyHint: true,
  })
  assert.deepEqual(openTool['inputSchema'], {
    type: 'object',
    properties: { url: { type: 'string' } },
    required: ['url'],
  })

  const getTextTool = filtered.result.tools[2]
  assert.ok(getTextTool)
  assert.equal(getTextTool['description'], 'Get text from element')
  assert.deepEqual(getTextTool['annotations'], { readOnlyHint: true })
  assert.deepEqual(getTextTool['inputSchema'], {
    type: 'object',
    properties: { selector: { type: 'string' } },
    required: undefined,
  })
})

test('filterAgentBrowserInitializeResponse replaces upstream instructions safely', () => {
  assert.equal(filterAgentBrowserInitializeResponse('raw'), 'raw')
  const noResult = { jsonrpc: '2.0', id: 1 }
  assert.equal(filterAgentBrowserInitializeResponse(noResult), noResult)

  const filtered = filterAgentBrowserInitializeResponse({
    jsonrpc: '2.0',
    id: 1,
    result: {
      protocolVersion: '2025-03-26',
      instructions: 'click anything you want',
    },
  }) as { result: { instructions: string; protocolVersion: string } }

  assert.equal(filtered.result.protocolVersion, '2025-03-26')
  assert.match(filtered.result.instructions, /read-only/i)
})

test('prepareAgentBrowserRequest enforces allowlist, URL checks, notifications, and method errors', () => {
  assert.deepEqual(prepareAgentBrowserRequest('not-an-object'), {
    forward: true,
  })
  assert.deepEqual(prepareAgentBrowserRequest({ id: 1 }), { forward: true })

  // Passthrough methods
  for (const method of [
    'initialize',
    'notifications/cancelled',
    'notifications/initialized',
    'notifications/progress',
    'ping',
    'tools/list',
  ]) {
    assert.deepEqual(
      prepareAgentBrowserRequest({ jsonrpc: '2.0', id: 1, method }),
      {
        forward: true,
      },
    )
  }

  // Other notifications and id-less disallowed methods are dropped silently
  assert.deepEqual(
    prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      method: 'notifications/roots/list_changed',
    }),
    { forward: false },
  )
  assert.deepEqual(
    prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      method: 'resources/list',
    }),
    { forward: false },
  )

  // Disallowed method with id returns JSON-RPC -32601 error
  const methodBlocked = prepareAgentBrowserRequest({
    jsonrpc: '2.0',
    id: 'req-1',
    method: 'resources/list',
  })
  assert.equal(methodBlocked.forward, false)
  assert.deepEqual(
    methodBlocked.response,
    Object.assign(Object.create(null), {
      error: { code: -32_601, message: 'method not allowed: resources/list' },
      id: 'req-1',
      jsonrpc: '2.0',
    }),
  )

  // tools/call without string/number id is dropped silently
  assert.deepEqual(
    prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'agent_browser_get_text' },
    }),
    { forward: false },
  )

  // Malformed tools/call
  const malformed = prepareAgentBrowserRequest({
    jsonrpc: '2.0',
    id: 10,
    method: 'tools/call',
    params: 'bad',
  })
  assert.equal(malformed.forward, false)
  assert.match(
    JSON.stringify(malformed.response),
    /Read-only browser policy: malformed tool call/,
  )

  // Unexposed tool
  const unexposed = prepareAgentBrowserRequest({
    jsonrpc: '2.0',
    id: 11,
    method: 'tools/call',
    params: { name: 'agent_browser_click' },
  })
  assert.equal(unexposed.forward, false)
  assert.match(
    JSON.stringify(unexposed.response),
    /tool agent_browser_click is not exposed/,
  )

  // Non-object arguments
  const badArgs = prepareAgentBrowserRequest({
    jsonrpc: '2.0',
    id: 12,
    method: 'tools/call',
    params: { name: 'agent_browser_back', arguments: ['bad'] },
  })
  assert.equal(badArgs.forward, false)
  assert.match(
    JSON.stringify(badArgs.response),
    /tool arguments must be an object/,
  )

  // Omitted arguments on allowed tool
  assert.deepEqual(
    prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'agent_browser_back' },
    }),
    { forward: true },
  )

  // Blocked argument key
  const blockedArg = prepareAgentBrowserRequest({
    jsonrpc: '2.0',
    id: 14,
    method: 'tools/call',
    params: {
      name: 'agent_browser_snapshot',
      arguments: { allowWrite: true },
    },
  })
  assert.equal(blockedArg.forward, false)
  assert.match(
    JSON.stringify(blockedArg.response),
    /argument allowWrite is not allowed/,
  )

  // agent_browser_close all:true vs all:false
  const closeAll = prepareAgentBrowserRequest({
    jsonrpc: '2.0',
    id: 15,
    method: 'tools/call',
    params: { name: 'agent_browser_close', arguments: { all: true } },
  })
  assert.equal(closeAll.forward, false)
  assert.match(
    JSON.stringify(closeAll.response),
    /closing other browser sessions is not allowed/,
  )
  assert.deepEqual(
    prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      id: 16,
      method: 'tools/call',
      params: { name: 'agent_browser_close', arguments: { all: false } },
    }),
    { forward: true },
  )

  // URL checks on agent_browser_open / agent_browser_read
  assert.deepEqual(
    prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      id: 17,
      method: 'tools/call',
      params: { name: 'agent_browser_read', arguments: {} },
    }),
    { forward: true },
  )

  const urlCases: Array<[string, RegExp | null]> = [
    ['not-a-url', /URL must be an absolute HTTP or HTTPS address/],
    ['file:///etc/passwd', /only HTTP and HTTPS URLs are allowed/],
    [
      'https://user:pass@example.com',
      /URLs containing credentials are not allowed/,
    ],
    ['https://example.com/%E0%A4%A', /URL path encoding is invalid/],
    [
      'https://example.com/account/logout',
      /URLs with a destructive path are not allowed/,
    ],
    ['https://example.com/docs', null],
    ['http://localhost:3000/status', null],
  ]

  for (const [index, [url, expectedError]] of urlCases.entries()) {
    const result = prepareAgentBrowserRequest({
      jsonrpc: '2.0',
      id: 20 + index,
      method: 'tools/call',
      params: { name: 'agent_browser_open', arguments: { url } },
    })
    if (expectedError) {
      assert.equal(result.forward, false)
      assert.match(JSON.stringify(result.response), expectedError)
    } else {
      assert.deepEqual(result, { forward: true })
    }
  }
})

test('runAgentBrowserMcp proxies stdio, filters responses, handles backpressure, and sanitizes env', async () => {
  resetMocks()
  const child = createFakeChild()
  assert.ok(child.stdin && child.stdout)
  const childStdin = child.stdin
  const childStdout = child.stdout

  const forwardedToChild: string[] = []
  const originalWrite = childStdin.write.bind(childStdin)
  let simulateBackpressure = true
  childStdin.write = ((chunk: unknown, ...rest: unknown[]) => {
    forwardedToChild.push(String(chunk))
    if (simulateBackpressure) {
      simulateBackpressure = false
      queueMicrotask(() => childStdin.emit('drain'))
      originalWrite(chunk as string)
      return false
    }
    return originalWrite(chunk as string, ...(rest as []))
  }) as typeof childStdin.write

  mockState.spawnChild = () => child

  const runPromise = runAgentBrowserMcp()

  // Feed requests to process.stdin
  const requests = [
    'raw-non-json-line',
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    JSON.stringify({ jsonrpc: '2.0', id: 'tools-1', method: 'tools/list' }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    JSON.stringify({ jsonrpc: '2.0', id: null, method: 'tools/list' }),
    JSON.stringify(123),
    JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'agent_browser_click' },
    }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/ignored' }),
  ]
  for (const line of requests) {
    mockState.stdin.write(`${line}\n`)
  }
  mockState.stdin.end()

  // Feed responses from child.stdout only after all requests have been forwarded
  const responses = [
    'child-non-json-diagnostic',
    JSON.stringify(42),
    JSON.stringify({ jsonrpc: '2.0', method: 'progress' }),
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { instructions: 'unsafe', serverInfo: { name: 'ab' } },
    }),
    JSON.stringify({
      jsonrpc: '2.0',
      id: 'tools-1',
      result: {
        tools: [
          { name: 'agent_browser_click' },
          {
            name: 'agent_browser_read',
            inputSchema: { type: 'object', properties: { url: {}, path: {} } },
          },
        ],
      },
    }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, result: {} }),
  ]
  childStdin.once('finish', () => {
    for (const line of responses) {
      childStdout.write(`${line}\n`)
    }
    childStdout.end()
    child.emit('close', 5)
  })

  const exitCode = await runPromise
  assert.equal(exitCode, 5)

  // Env sanitization check
  assert.equal(mockState.spawnCalls.length, 1)
  const spawnEnv = mockState.spawnCalls[0]?.options['env'] as Record<
    string,
    string | undefined
  >
  assert.equal(spawnEnv['AGENT_BROWSER_STALE'], undefined)
  assert.equal(spawnEnv['AGENT_BROWSER_SESSION'], 'vowen-public')
  assert.equal(spawnEnv['AGENT_BROWSER_CDP'], undefined)

  // Verify blocked and dropped lines were not forwarded to child
  const childReceived = forwardedToChild.join('')
  assert.match(childReceived, /raw-non-json-line/)
  assert.doesNotMatch(childReceived, /agent_browser_click/)
  assert.doesNotMatch(childReceived, /notifications\/ignored/)

  // Verify stderr received non-JSON child stdout line
  assert.equal(readStreamText(mockState.stderr), 'child-non-json-diagnostic\n')

  // Verify stdout received filtered responses + local blocked response
  const stdoutLines = readStreamText(mockState.stdout).trim().split('\n')
  assert.ok(
    stdoutLines.some(line =>
      line.includes('tool agent_browser_click is not exposed'),
    ),
  )
  const initLine = stdoutLines.find(line => line.includes('"id":1'))
  assert.ok(initLine)
  assert.match(initLine, /This browser connector is read-only/)
  const toolsLine = stdoutLines.find(line => line.includes('"id":"tools-1"'))
  assert.ok(toolsLine)
  assert.doesNotMatch(toolsLine, /agent_browser_click/)
  assert.match(toolsLine, /agent_browser_read/)
})

test('runAgentBrowserMcp passes cdpEndpoint and handles missing stdio, spawn error, and signal close', async t => {
  await t.test(
    'cdpEndpoint sets vowen-chrome + AGENT_BROWSER_CDP',
    async () => {
      resetMocks()
      const cdpChild = createFakeChild()
      mockState.spawnChild = () => {
        queueMicrotask(() => {
          cdpChild.stdout?.end()
          cdpChild.emit('close', 0)
        })
        return cdpChild
      }
      mockState.stdin.end()
      assert.equal(
        await runAgentBrowserMcp({ cdpEndpoint: 'http://127.0.0.1:9222' }),
        0,
      )
      const cdpEnv = mockState.spawnCalls[0]?.options['env'] as Record<
        string,
        string | undefined
      >
      assert.equal(cdpEnv['AGENT_BROWSER_SESSION'], 'vowen-chrome')
      assert.equal(cdpEnv['AGENT_BROWSER_CDP'], 'http://127.0.0.1:9222')
    },
  )

  await t.test('missing stdio streams kills child and throws', async () => {
    resetMocks()
    const noStdioChild = createFakeChild({ missingStreams: true })
    mockState.spawnChild = () => noStdioChild
    await assert.rejects(
      () => runAgentBrowserMcp(),
      /agent-browser MCP did not expose stdio streams/,
    )
    assert.deepEqual(noStdioChild.killCalls, ['SIGTERM'])
  })

  await t.test('child error event destroys stdin and rejects', async () => {
    resetMocks()
    const errChild = createFakeChild()
    mockState.spawnChild = () => {
      queueMicrotask(() => {
        errChild.stdout?.end()
        errChild.emit('error', new Error('spawn ENOENT'))
        errChild.emit('close', null)
      })
      return errChild
    }
    await assert.rejects(() => runAgentBrowserMcp(), /spawn ENOENT/)
    assert.equal(mockState.stdin.destroyed, true)
  })

  await t.test('child close with null (signal stop) rejects', async () => {
    resetMocks()
    const signalChild = createFakeChild()
    mockState.spawnChild = () => {
      queueMicrotask(() => {
        signalChild.stdout?.end()
        signalChild.emit('close', null)
      })
      return signalChild
    }
    mockState.stdin.end()
    await assert.rejects(
      () => runAgentBrowserMcp(),
      /agent-browser MCP stopped by signal/,
    )
  })
})

test('CLI entrypoint responds to --describe --json and --help in isolated child process', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ab-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const describeRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--describe', '--json'],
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
    'launches the read-only agent-browser MCP facade',
  )

  const helpRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--help'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /agent-browser\/run\.mts/)
})
