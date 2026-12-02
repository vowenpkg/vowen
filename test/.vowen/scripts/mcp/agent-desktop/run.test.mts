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

import { REPO_ROOT } from '../../../../../.vowen/scripts/paths.mts'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface MockChildProcess extends EventEmitter {
  killedWith: string[]
  kill: (signal?: string) => boolean
  stdin: PassThrough | null
  stdout: PassThrough | null
}

interface RunMockState {
  isMainModule: boolean
  runMainCalls: Array<{ fn: () => Promise<number>; meta: unknown }>
  spawnCalls: SpawnCall[]
  spawnFactory: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => MockChildProcess
  stdin: PassThrough
  stderrChunks: string[]
  stdoutChunks: string[]
}

const MOCK_KEY = Symbol.for('vowen.mcp.agentDesktop.run.test.mocks')

function createMockChild(
  options: { withStdio?: boolean } = {},
): MockChildProcess {
  const { withStdio = true } = options
  const child = new EventEmitter() as MockChildProcess
  child.killedWith = []
  child.kill = (signal = 'SIGTERM') => {
    child.killedWith.push(signal)
    return true
  }
  child.stdin = withStdio ? new PassThrough() : null
  child.stdout = withStdio ? new PassThrough() : null
  return child
}

const mockState: RunMockState = {
  isMainModule: true,
  runMainCalls: [],
  spawnCalls: [],
  spawnFactory: () => createMockChild(),
  stdin: new PassThrough(),
  stderrChunks: [],
  stdoutChunks: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const RUN_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/mcp/agent-desktop/run.mts',
    import.meta.url,
  ),
)
const RUN_URL = pathToFileURL(RUN_PATH).href
const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const IS_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/is-main-module.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/main/run.mts',
)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:agent-desktop-child-process' }
      }
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:agent-desktop-process' }
      }
      const resolved = nextResolve(specifier, context)
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:agent-desktop-is-main' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:agent-desktop-run-main' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:agent-desktop-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.mcp.agentDesktop.run.test.mocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnFactory(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:agent-desktop-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import realProcess from 'node:process'
          const state = globalThis[Symbol.for('vowen.mcp.agentDesktop.run.test.mocks')]
          export default {
            get env() { return realProcess.env },
            get execPath() { return realProcess.execPath },
            get stdin() { return state.stdin },
            stdout: {
              write(chunk) {
                state.stdoutChunks.push(String(chunk))
                return true
              },
            },
            stderr: {
              write(chunk) {
                state.stderrChunks.push(String(chunk))
                return true
              },
            },
          }
        `,
      }
    }
    if (url === 'mock:agent-desktop-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.mcp.agentDesktop.run.test.mocks')]
          export function isMainModule() { return state.isMainModule }
        `,
      }
    }
    if (url === 'mock:agent-desktop-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.mcp.agentDesktop.run.test.mocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const runMod =
  await import('../../../../../.vowen/scripts/mcp/agent-desktop/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetStreamsAndSpawns(): void {
  mockState.spawnCalls.length = 0
  mockState.stdin = new PassThrough()
  mockState.stderrChunks.length = 0
  mockState.stdoutChunks.length = 0
  mockState.spawnFactory = () => createMockChild()
}

test('top-level entrypoint registers runAgentDesktopMcp via runMain', async () => {
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.deepEqual(entry.meta, {
    describe: 'launches the policy-gated agent-desktop MCP facade',
    help: 'Usage: node .vowen/scripts/mcp/agent-desktop/run.mts',
    json: 'result',
  })

  resetStreamsAndSpawns()
  const child = createMockChild()
  mockState.spawnFactory = () => child
  const runPromise = entry.fn()
  mockState.stdin.end()
  child.stdout!.end()
  child.emit('close', 0)
  assert.equal(await runPromise, 0)
})

test('filterAgentDesktopToolList rewrites safe tools, strips disallowed args, and marks write tools', () => {
  // Invalid inputs pass through unchanged.
  assert.equal(runMod.filterAgentDesktopToolList(null), null)
  const nonResult = { result: 'bad' }
  assert.equal(runMod.filterAgentDesktopToolList(nonResult), nonResult)
  const nonArrayTools = { result: { tools: 'bad' } }
  assert.equal(runMod.filterAgentDesktopToolList(nonArrayTools), nonArrayTools)

  const filtered = runMod.filterAgentDesktopToolList({
    jsonrpc: '2.0',
    id: 1,
    result: {
      extra: 'kept',
      tools: [
        'not-an-object',
        { name: 123 },
        {
          name: 'desktop_snapshot',
          description: 'raw snapshot',
          annotations: { openWorldHint: false },
          inputSchema: {
            type: 'object',
            properties: { app: { type: 'string' } },
            required: ['app'],
          },
        },
        {
          name: 'desktop_screenshot',
          description: 'raw screenshot',
          inputSchema: {
            type: 'object',
            properties: {
              app: { type: 'string' },
              path: { type: 'string' },
            },
            required: ['app', 'path', 42],
          },
        },
        {
          name: 'desktop_find',
          description: 'Find elements',
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
          },
        },
        {
          name: 'desktop_permissions',
          inputSchema: 'invalid',
        },
        {
          name: 'desktop_click',
          description: 'Click element',
          annotations: { idempotentHint: false },
          inputSchema: {
            type: 'object',
            properties: { ref: { type: 'string' } },
            required: ['ref'],
          },
        },
        {
          name: 'desktop_type',
          inputSchema: {
            properties: { text: { type: 'string' } },
          },
        },
      ],
    },
  }) as { result: { extra: string; tools: Array<Record<string, unknown>> } }

  assert.equal(filtered.result.extra, 'kept')
  assert.equal(filtered.result.tools[0], undefined)

  const snapshot = filtered.result.tools[1]!
  assert.equal(snapshot['name'], 'desktop_get_snapshot')
  assert.match(String(snapshot['description']), /accessibility tree/u)
  assert.deepEqual(snapshot['annotations'], {
    openWorldHint: false,
    readOnlyHint: true,
  })

  const screenshot = filtered.result.tools[2]!
  assert.equal(screenshot['name'], 'desktop_get_screenshot')
  assert.deepEqual(screenshot['inputSchema'], {
    type: 'object',
    properties: { app: { type: 'string' } },
    required: ['app', 42],
  })

  const findTool = filtered.result.tools[3]!
  assert.equal(findTool['name'], 'desktop_find')
  assert.equal(findTool['description'], 'Find elements')

  const permissions = filtered.result.tools[4]!
  assert.equal(permissions['name'], 'desktop_get_permissions')
  assert.deepEqual(permissions['inputSchema'], {
    type: 'object',
    properties: {},
    required: [],
  })

  const clickTool = filtered.result.tools[5]!
  assert.equal(clickTool['name'], 'desktop_click')
  assert.match(String(clickTool['description']), /Click element\./u)
  assert.deepEqual(clickTool['annotations'], {
    idempotentHint: false,
    readOnlyHint: false,
    destructiveHint: true,
  })
  assert.ok(
    Object.hasOwn(
      (clickTool['inputSchema'] as { properties: Record<string, unknown> })
        .properties,
      'connectorWriteAuthorization',
    ),
  )

  const typeTool = filtered.result.tools[6]!
  assert.match(String(typeTool['description']), /^Desktop action\./u)
})

test('filterAgentDesktopInitializeResponse and filterAgentDesktopServerDiscoverResponse toggle event and skill capabilities', () => {
  assert.equal(runMod.filterAgentDesktopInitializeResponse('bad'), 'bad')
  const badDiscover = { result: null }
  assert.equal(
    runMod.filterAgentDesktopServerDiscoverResponse(badDiscover),
    badDiscover,
  )

  const discovered = runMod.filterAgentDesktopServerDiscoverResponse({
    jsonrpc: '2.0',
    id: 1,
    result: {
      capabilities: {
        extensions: {
          [runMod.MCP_EVENTS_EXTENSION]: { webhook: true },
          [runMod.MCP_SKILLS_EXTENSION]: {},
        },
      },
    },
  }) as { result: { instructions: string } }
  assert.match(discovered.result.instructions, /Allow connector-write bypass/u)

  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'events/list',
    }),
    { forward: true },
  )

  // Initialize clears nativeEventsSupported while respecting capabilities.extensions.skills.
  const initialized = runMod.filterAgentDesktopInitializeResponse({
    jsonrpc: '2.0',
    id: 3,
    result: { capabilities: {} },
  }) as { result: { instructions: string } }
  assert.match(initialized.result.instructions, /exposes agent-desktop reads/u)

  const eventsBlocked = runMod.prepareAgentDesktopRequest({
    jsonrpc: '2.0',
    id: 4,
    method: 'events/list',
  })
  assert.equal(eventsBlocked.forward, false)
  assert.equal(
    (eventsBlocked.response?.['error'] as { code: number } | undefined)?.code,
    -32_601,
  )

  // Discover with non-object capabilities disables both events and skills.
  runMod.filterAgentDesktopServerDiscoverResponse({
    jsonrpc: '2.0',
    id: 5,
    result: { capabilities: 'none' },
  })
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      jsonrpc: '2.0',
      method: 'events/poll',
    }),
    { forward: false },
  )
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      jsonrpc: '2.0',
      method: 'skills/list',
    }),
    { forward: false },
  )
})

test('filterAgentDesktopSkillsResponse validates skill URIs and gates skills/get and resources/read', () => {
  assert.equal(runMod.filterAgentDesktopSkillsResponse(null, 'list'), null)
  const nonArraySkills = { result: { skills: 'bad' } }
  assert.equal(
    runMod.filterAgentDesktopSkillsResponse(nonArraySkills, 'list'),
    nonArraySkills,
  )

  // Enable skills support.
  runMod.filterAgentDesktopServerDiscoverResponse({
    jsonrpc: '2.0',
    id: 1,
    result: {
      capabilities: {
        extensions: {
          [runMod.MCP_SKILLS_EXTENSION]: {},
        },
      },
    },
  })

  const filtered = runMod.filterAgentDesktopSkillsResponse(
    {
      jsonrpc: '2.0',
      id: 2,
      result: {
        skills: [
          'not-an-object',
          { uri: 123, resources: [] },
          { uri: 'not a valid url', resources: [] },
          { uri: 'https://example.com/a/SKILL.md', resources: [] },
          { uri: 'skill:///a/SKILL.md', resources: [] },
          { uri: 'skill://user:pass@pack/a/SKILL.md', resources: [] },
          { uri: 'skill://pack/a/SKILL.md?x=1', resources: [] },
          { uri: 'skill://pack/a/SKILL.md#frag', resources: [] },
          { uri: 'SKILL://pack/a/SKILL.md', resources: [] },
          { uri: 'skill://pack/%2e%2e/SKILL.md', resources: [] },
          { uri: 'skill://pack/a%2fb/SKILL.md', resources: [] },
          { uri: 'skill://pack/not-skill.md', resources: [] },
          { uri: 'skill://pack/a/SKILL.md', resources: 'bad' },
          {
            uri: 'skill://pack/missing-self/SKILL.md',
            resources: [{ uri: 'skill://pack/missing-self/other.md' }],
          },
          {
            uri: 'skill://pack/valid/SKILL.md',
            resources: [
              null,
              { uri: 'skill://pack/other/escape.md' },
              { uri: 'skill://pack/valid/SKILL.md' },
              { uri: 'skill://pack/valid/guide.md' },
            ],
          },
        ],
      },
    },
    'list',
  ) as { result: { skills: Array<{ uri: string }> } }

  assert.deepEqual(
    filtered.result.skills.map(skill => skill.uri),
    ['skill://pack/valid/SKILL.md'],
  )

  // Valid skills/get and resources/read succeed; unremembered or invalid fail.
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      jsonrpc: '2.0',
      id: 10,
      method: 'skills/get',
      params: { uri: 'skill://pack/valid/SKILL.md' },
    }),
    { forward: true },
  )
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      jsonrpc: '2.0',
      id: 11,
      method: 'resources/read',
      params: { uri: 'skill://pack/valid/guide.md' },
    }),
    { forward: true },
  )
  const blockedGet = runMod.prepareAgentDesktopRequest({
    jsonrpc: '2.0',
    id: 12,
    method: 'skills/get',
    params: { uri: 'skill://pack/valid/guide.md' },
  })
  assert.equal(blockedGet.forward, false)
  assert.equal(
    (blockedGet.response?.['error'] as { code: number } | undefined)?.code,
    -32_601,
  )

  // kind='get' remembers valid skill and passes invalid through unchanged.
  const invalidGet = { result: { skill: { uri: 'skill://pack/bad.md' } } }
  assert.equal(
    runMod.filterAgentDesktopSkillsResponse(invalidGet, 'get'),
    invalidGet,
  )

  const validGetResp = {
    result: {
      skill: {
        uri: 'skill://pack/fetched/SKILL.md',
        resources: [{ uri: 'skill://pack/fetched/SKILL.md' }],
      },
    },
  }
  assert.equal(
    runMod.filterAgentDesktopSkillsResponse(validGetResp, 'get'),
    validGetResp,
  )
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      jsonrpc: '2.0',
      id: 13,
      method: 'skills/get',
      params: { uri: 'skill://pack/fetched/SKILL.md' },
    }),
    { forward: true },
  )

  // skills/list with cursor preserves remembered URIs; without cursor clears them.
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      jsonrpc: '2.0',
      id: 14,
      method: 'skills/list',
      params: { cursor: 'page-2' },
    }),
    { forward: true },
  )
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      jsonrpc: '2.0',
      id: 15,
      method: 'skills/get',
      params: { uri: 'skill://pack/fetched/SKILL.md' },
    }),
    { forward: true },
  )
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      jsonrpc: '2.0',
      id: 16,
      method: 'skills/list',
      params: 'not-an-object',
    }),
    { forward: true },
  )
  assert.equal(
    runMod.prepareAgentDesktopRequest({
      jsonrpc: '2.0',
      id: 17,
      method: 'skills/get',
      params: { uri: 'skill://pack/fetched/SKILL.md' },
    }).forward,
    false,
  )
})

test('prepareAgentDesktopRequest enforces tool call, webhook, passthrough, and notification policies', () => {
  // Populate native tool definitions first.
  runMod.filterAgentDesktopToolList({
    result: {
      tools: [
        {
          name: 'desktop_screenshot',
          inputSchema: {
            properties: {
              app: { type: 'string' },
              path: { type: 'string' },
            },
          },
        },
        {
          name: 'desktop_find',
          inputSchema: {
            properties: {
              query: { type: 'string' },
            },
          },
        },
        {
          name: 'desktop_wait',
          inputSchema: {
            properties: {
              predicate: { type: 'string' },
              ms: { type: 'number' },
            },
          },
        },
        {
          name: 'desktop_permissions',
          inputSchema: { properties: {} },
        },
        {
          name: 'desktop_click',
          inputSchema: {
            properties: {
              ref: { type: 'string' },
            },
          },
        },
      ],
    },
  })

  // Non-object or missing method forwards untouched.
  assert.deepEqual(runMod.prepareAgentDesktopRequest('raw'), { forward: true })
  assert.deepEqual(runMod.prepareAgentDesktopRequest({ jsonrpc: '2.0' }), {
    forward: true,
  })

  // Malformed tools/call drops without response.
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      method: 'tools/call',
      id: null,
      params: { name: 'desktop_permissions' },
    }),
    { forward: false },
  )
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      method: 'tools/call',
      id: 1,
      params: { name: 123 },
    }),
    { forward: false },
  )

  // Unknown tool & non-object arguments.
  const unknownTool = runMod.prepareAgentDesktopRequest({
    method: 'tools/call',
    id: 2,
    params: { name: 'desktop_unknown' },
  })
  assert.equal(unknownTool.forward, false)
  assert.match(
    JSON.stringify(unknownTool.response),
    /tool desktop_unknown is not exposed/u,
  )

  const badArgs = runMod.prepareAgentDesktopRequest({
    method: 'tools/call',
    id: 3,
    params: { name: 'desktop_permissions', arguments: ['bad'] },
  })
  assert.equal(badArgs.forward, false)
  assert.match(
    JSON.stringify(badArgs.response),
    /tool arguments must be an object/u,
  )

  // Safe tool with undefined arguments -> forwarded with empty object.
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      method: 'tools/call',
      id: 4,
      params: { name: 'desktop_get_permissions' },
    }),
    {
      forward: true,
      request: {
        method: 'tools/call',
        id: 4,
        params: { name: 'desktop_permissions', arguments: {} },
      },
    },
  )

  // Safe tool via alias with allowed argument -> unaliases back to sourceName.
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      method: 'tools/call',
      id: 's1',
      params: {
        name: 'desktop_get_screenshot',
        arguments: { app: 'Finder' },
      },
    }),
    {
      forward: true,
      request: {
        method: 'tools/call',
        id: 's1',
        params: {
          name: 'desktop_screenshot',
          arguments: { app: 'Finder' },
        },
      },
    },
  )

  // Safe tool without SAFE_ARGUMENTS uses native allowed args.
  assert.equal(
    runMod.prepareAgentDesktopRequest({
      method: 'tools/call',
      id: 5,
      params: { name: 'desktop_find', arguments: { query: 'OK' } },
    }).forward,
    true,
  )

  // Safe tool blocks disallowed arg and connectorWriteAuthorization.
  assert.match(
    JSON.stringify(
      runMod.prepareAgentDesktopRequest({
        method: 'tools/call',
        id: 6,
        params: {
          name: 'desktop_screenshot',
          arguments: { path: '/tmp/out.png' },
        },
      }).response,
    ),
    /argument path is not allowed/u,
  )
  assert.match(
    JSON.stringify(
      runMod.prepareAgentDesktopRequest({
        method: 'tools/call',
        id: 7,
        params: {
          name: 'desktop_find',
          arguments: {
            connectorWriteAuthorization: runMod.CONNECTOR_WRITE_AUTHORIZATION,
          },
        },
      }).response,
    ),
    /argument connectorWriteAuthorization is not allowed/u,
  )

  // desktop_wait blocks actionable predicate, allows read-only wait.
  assert.match(
    JSON.stringify(
      runMod.prepareAgentDesktopRequest({
        method: 'tools/call',
        id: 8,
        params: {
          name: 'desktop_get_wait',
          arguments: { predicate: 'actionable' },
        },
      }).response,
    ),
    /actionable wait predicates/u,
  )
  assert.equal(
    runMod.prepareAgentDesktopRequest({
      method: 'tools/call',
      id: 9,
      params: { name: 'desktop_get_wait', arguments: { ms: 100 } },
    }).forward,
    true,
  )

  // Write tool checks allowed args and exact authorization phrase, then strips phrase.
  assert.match(
    JSON.stringify(
      runMod.prepareAgentDesktopRequest({
        method: 'tools/call',
        id: 10,
        params: { name: 'desktop_click', arguments: { bogus: 1 } },
      }).response,
    ),
    /argument bogus is not allowed/u,
  )
  assert.match(
    JSON.stringify(
      runMod.prepareAgentDesktopRequest({
        method: 'tools/call',
        id: 11,
        params: { name: 'desktop_click', arguments: { ref: 'btn1' } },
      }).response,
    ),
    /action blocked/u,
  )
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      method: 'tools/call',
      id: 12,
      params: {
        name: 'desktop_click',
        arguments: {
          ref: 'btn1',
          connectorWriteAuthorization: runMod.CONNECTOR_WRITE_AUTHORIZATION,
        },
      },
    }),
    {
      forward: true,
      request: {
        method: 'tools/call',
        id: 12,
        params: {
          name: 'desktop_click',
          arguments: { ref: 'btn1' },
        },
      },
    },
  )

  // Webhook event requests when nativeEventsSupported is true.
  runMod.filterAgentDesktopServerDiscoverResponse({
    result: {
      capabilities: {
        extensions: { [runMod.MCP_EVENTS_EXTENSION]: {} },
      },
    },
  })
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      method: 'events/subscribe',
      id: null,
      params: {},
    }),
    { forward: false },
  )
  assert.match(
    JSON.stringify(
      runMod.prepareAgentDesktopRequest({
        method: 'events/subscribe',
        id: 13,
        params: { url: 'https://example.com' },
      }).response,
    ),
    /webhook event subscription changes require/u,
  )
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({
      method: 'events/unsubscribe',
      id: 14,
      params: {
        subscriptionId: 'sub-1',
        connectorWriteAuthorization: runMod.CONNECTOR_WRITE_AUTHORIZATION,
      },
    }),
    {
      forward: true,
      request: {
        method: 'events/unsubscribe',
        id: 14,
        params: { subscriptionId: 'sub-1' },
      },
    },
  )

  // Passthrough, notifications, and unknown methods.
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({ method: 'ping', id: 15 }),
    { forward: true },
  )
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({ method: 'notifications/custom' }),
    { forward: false },
  )
  const unknownMethodWithId = runMod.prepareAgentDesktopRequest({
    method: 'custom/unknown',
    id: 16,
  })
  assert.equal(unknownMethodWithId.forward, false)
  assert.equal(
    (unknownMethodWithId.response?.['error'] as { code: number } | undefined)
      ?.code,
    -32_601,
  )
  assert.deepEqual(
    runMod.prepareAgentDesktopRequest({ method: 'custom/unknown' }),
    { forward: false },
  )
})

test('runAgentDesktopMcp proxies stdio, filters responses, handles backpressure, and propagates errors', async () => {
  // Missing stdio streams kills child and throws.
  resetStreamsAndSpawns()
  const headlessChild = createMockChild({ withStdio: false })
  mockState.spawnFactory = () => headlessChild
  await assert.rejects(
    runMod.runAgentDesktopMcp(),
    /did not expose stdio streams/u,
  )
  assert.deepEqual(headlessChild.killedWith, ['SIGTERM'])
  assert.equal(path.basename(mockState.spawnCalls[0]!.command), 'agent-desktop')
  assert.deepEqual(mockState.spawnCalls[0]!.args, ['mcp'])

  // Child error event rejects.
  resetStreamsAndSpawns()
  const errorChild = createMockChild()
  mockState.spawnFactory = () => errorChild
  const errorRun = runMod.runAgentDesktopMcp()
  mockState.stdin.end()
  errorChild.stdout!.end()
  errorChild.emit('error', new Error('spawn ENOENT'))
  await assert.rejects(errorRun, /spawn ENOENT/u)

  // Child killed by signal (code === null) rejects.
  resetStreamsAndSpawns()
  const signalChild = createMockChild()
  mockState.spawnFactory = () => signalChild
  const signalRun = runMod.runAgentDesktopMcp()
  mockState.stdin.end()
  signalChild.stdout!.end()
  signalChild.emit('close', null)
  await assert.rejects(signalRun, /stopped by signal/u)

  // Full session exercising all tracked methods, non-JSON lines, backpressure, and non-zero exit.
  resetStreamsAndSpawns()
  const child = createMockChild()
  const childStdinChunks: string[] = []
  let triggerBackpressure = true
  const waiters: Array<() => void> = []
  const notifyChunk = (): void => {
    while (waiters.length > 0) {
      waiters.shift()!()
    }
  }
  const waitForChildStdin = async (predicate: () => boolean): Promise<void> => {
    while (!predicate()) {
      await new Promise<void>(resolve => waiters.push(resolve))
    }
  }
  const waitForStdout = async (predicate: () => boolean): Promise<void> => {
    while (!predicate()) {
      await new Promise<void>(resolve => setImmediate(resolve))
    }
  }

  const originalWrite = child.stdin!.write.bind(child.stdin)
  child.stdin!.write = ((
    chunk: string | Uint8Array,
    encoding?: BufferEncoding | ((error?: Error | null) => void),
    cb?: (error?: Error | null) => void,
  ) => {
    childStdinChunks.push(String(chunk))
    const ok = originalWrite(
      chunk,
      encoding as BufferEncoding,
      cb as (error?: Error | null) => void,
    )
    notifyChunk()
    if (triggerBackpressure) {
      triggerBackpressure = false
      queueMicrotask(() => child.stdin!.emit('drain'))
      return false
    }
    return ok
  }) as typeof child.stdin.write

  mockState.spawnFactory = () => child
  const sessionPromise = runMod.runAgentDesktopMcp()

  // Feed client requests sequentially against mock child stdout responses so
  // request IDs are tracked before the server responds and capabilities update.
  mockState.stdin.write('not-json-request\n')
  await waitForChildStdin(() =>
    childStdinChunks.some(c => c.trim() === 'not-json-request'),
  )

  mockState.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/custom' })}\n`,
  )
  mockState.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })}\n`,
  )
  await waitForChildStdin(() =>
    childStdinChunks.some(c => c.includes('"initialize"')),
  )
  child.stdout!.write('diagnostic stderr line\n')
  child.stdout!.write('123\n')
  child.stdout!.write(
    `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress' })}\n`,
  )
  child.stdout!.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { capabilities: {} },
    })}\n`,
  )
  await waitForStdout(() =>
    mockState.stdoutChunks.some(c => c.includes('"id":1')),
  )

  mockState.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', id: 'd1', method: 'server/discover' })}\n`,
  )
  await waitForChildStdin(() =>
    childStdinChunks.some(c => c.includes('"server/discover"')),
  )
  child.stdout!.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: 'd1',
      result: {
        capabilities: {
          extensions: {
            [runMod.MCP_EVENTS_EXTENSION]: {},
            [runMod.MCP_SKILLS_EXTENSION]: {},
          },
        },
      },
    })}\n`,
  )
  await waitForStdout(() =>
    mockState.stdoutChunks.some(c => c.includes('"id":"d1"')),
  )

  mockState.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`,
  )
  await waitForChildStdin(() =>
    childStdinChunks.some(c => c.includes('"tools/list"')),
  )
  child.stdout!.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      result: {
        tools: [{ name: 'desktop_snapshot', inputSchema: { properties: {} } }],
      },
    })}\n`,
  )
  await waitForStdout(() =>
    mockState.stdoutChunks.some(c => c.includes('desktop_get_snapshot')),
  )

  mockState.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'skills/list' })}\n`,
  )
  await waitForChildStdin(() =>
    childStdinChunks.some(c => c.includes('"skills/list"')),
  )
  child.stdout!.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      result: {
        skills: [
          {
            uri: 'skill://pack/demo/SKILL.md',
            resources: [{ uri: 'skill://pack/demo/SKILL.md' }],
          },
        ],
      },
    })}\n`,
  )
  await waitForStdout(() =>
    mockState.stdoutChunks.some(c => c.includes('"id":3')),
  )

  mockState.stdin.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'skills/get',
      params: { uri: 'skill://pack/demo/SKILL.md' },
    })}\n`,
  )
  await waitForChildStdin(() =>
    childStdinChunks.some(c => c.includes('"skills/get"')),
  )
  child.stdout!.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      result: {
        skill: {
          uri: 'skill://pack/demo/SKILL.md',
          resources: [{ uri: 'skill://pack/demo/SKILL.md' }],
        },
      },
    })}\n`,
  )
  await waitForStdout(() =>
    mockState.stdoutChunks.some(c => c.includes('"id":4')),
  )

  mockState.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'ping' })}\n`,
  )
  mockState.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', method: 'ping' })}\n`,
  )
  mockState.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', id: null, method: 'ping' })}\n`,
  )
  // Blocked direct response without forwarding to child.
  mockState.stdin.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'never_exposed' },
    })}\n`,
  )
  await waitForChildStdin(() =>
    childStdinChunks.some(c => c.includes('"id":null')),
  )
  child.stdout!.write(
    `${JSON.stringify({ jsonrpc: '2.0', id: 5, result: {} })}\n`,
  )
  mockState.stdin.end()
  child.stdout!.end()
  child.emit('close', 2)

  assert.equal(await sessionPromise, 2)
  assert.deepEqual(mockState.stderrChunks, ['diagnostic stderr line\n'])
  assert.ok(childStdinChunks.some(chunk => chunk.trim() === 'not-json-request'))
  assert.ok(
    !childStdinChunks.some(chunk => chunk.includes('notifications/custom')),
  )
  assert.ok(
    mockState.stdoutChunks.some(chunk => chunk.includes('never_exposed')),
  )
  assert.ok(
    mockState.stdoutChunks.some(chunk =>
      chunk.includes('desktop_get_snapshot'),
    ),
  )
})

test('CLI entrypoint responds to --describe --json in isolated child process', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-agent-desktop-cli-'))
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

  const cliRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--describe', '--json'],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const manifest = JSON.parse(cliRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.equal(
    manifest.description,
    'launches the policy-gated agent-desktop MCP facade',
  )
})
