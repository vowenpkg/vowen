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
  McpRequestContext,
  McpServerInfo,
  McpToolDefinition,
  McpToolResult,
} from '../../../../../.vowen/scripts/mcp/protocol.mts'

const RUN_PATH = fileURLToPath(
  new URL('../../../../../.vowen/scripts/mcp/vowen/run.mts', import.meta.url),
)
const RUN_URL = pathToFileURL(RUN_PATH).href
const PROTOCOL_URL = fileURLToPath(
  new URL('../../../../../.vowen/scripts/mcp/protocol.mts', import.meta.url),
)
const PROTOCOL_FILE_URL = pathToFileURL(PROTOCOL_URL).href
const MOCK_KEY = Symbol.for('vowen.test.mcp.vowen.run.mocks')

interface SpawnCall {
  cmd: string
  args: string[]
  options: Record<string, unknown>
}

interface MockState {
  ackResult: string
  capturedCallTool?: (
    name: string,
    args: Record<string, unknown>,
    context?: McpRequestContext,
  ) => Promise<McpToolResult>
  claimCalls: Array<{ context: unknown; paths: string[]; note: string }>
  claimResult: string
  handoffCalls: Array<{
    context: unknown
    toActorId: string
    paths: string[]
    note: string
  }>
  handoffResult: { ok: boolean; status: string }
  inboxResult: string
  installChildTeardownCalls: number
  isMainModule: boolean
  knowledgeResult: McpToolResult | undefined
  knowledgeCalls: Array<{ name: string; args: Record<string, unknown> }>
  listClaimsResult: string
  loggerInfos: string[]
  mailboxAckCalls: Array<{ mailbox: unknown; messageId: string }>
  mailboxInboxCalls: unknown[]
  mailboxReadCalls: Array<{ mailbox: unknown; messageId: string }>
  mailboxSendCalls: Array<{
    mailbox: unknown
    toActorId: string
    text: string
  }>
  readResult: string
  releaseCalls: Array<{ context: unknown; paths: string[] }>
  releaseResult: string
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: unknown }>
  scriptArgs: string[]
  sendResult: { id: string; recipientPresence: string }
  serveCalls: Array<{
    input: unknown
    handle: unknown
    write: unknown
    options: unknown
  }>
  serveImpl: () => Promise<void>
  spawnCalls: SpawnCall[]
  spawnImpl: (
    cmd: string,
    args: string[],
    options: Record<string, unknown>,
  ) => Promise<{ code: number; stdout: string; stderr: string }>
  teardownChildrenCalls: number
  whoOwnsCalls: Array<{ context: unknown; targetPath: string }>
  whoOwnsResult: string
}

function createInitialState(): MockState {
  return {
    ackResult: 'acked',
    claimCalls: [],
    claimResult: 'claimed',
    handoffCalls: [],
    handoffResult: { ok: true, status: 'transferred' },
    inboxResult: 'inbox-empty',
    installChildTeardownCalls: 0,
    isMainModule: true,
    knowledgeCalls: [],
    knowledgeResult: undefined,
    listClaimsResult: 'no-claims',
    loggerInfos: [],
    mailboxAckCalls: [],
    mailboxInboxCalls: [],
    mailboxReadCalls: [],
    mailboxSendCalls: [],
    readResult: 'message-body',
    releaseCalls: [],
    releaseResult: 'released',
    repoRoot: '/tmp/vowen-mcp-test-repo',
    runMainCalls: [],
    scriptArgs: [],
    sendResult: { id: 'msg-1', recipientPresence: 'recently seen' },
    serveCalls: [],
    serveImpl: async () => undefined,
    spawnCalls: [],
    spawnImpl: async () => ({ code: 0, stdout: 'ok', stderr: '' }),
    teardownChildrenCalls: 0,
    whoOwnsCalls: [],
    whoOwnsResult: 'free',
  }
}

const mockState = createInitialState()
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PATHS_MOCK = inlineModule(`
  const s = globalThis[Symbol.for('vowen.test.mcp.vowen.run.mocks')]
  export const REPO_ROOT = s.repoRoot
`)

const SCRIPT_OUTPUT_MOCK = inlineModule(`
  const s = globalThis[Symbol.for('vowen.test.mcp.vowen.run.mocks')]
  export function getScriptArgs() { return [...s.scriptArgs] }
  export function scriptStdio(stdio) { return stdio }
`)

const LOGGER_MOCK = inlineModule(`
  const s = globalThis[Symbol.for('vowen.test.mcp.vowen.run.mocks')]
  export function getDefaultLogger() {
    return { info(msg) { s.loggerInfos.push(msg) } }
  }
`)

const CHILD_PROCESS_MOCK = inlineModule(`
  const s = globalThis[Symbol.for('vowen.test.mcp.vowen.run.mocks')]
  export function isSpawnError(err) {
    return Boolean(
      err instanceof Error &&
      ((Object.hasOwn(err, 'code') && err.code !== undefined) ||
        (Object.hasOwn(err, 'errno') && err.errno !== undefined) ||
        (Object.hasOwn(err, 'syscall') && typeof err.syscall === 'string'))
    )
  }
  export async function spawn(cmd, args, options) {
    s.spawnCalls.push({ cmd, args: [...args], options })
    return await s.spawnImpl(cmd, args, options)
  }
`)

const CLAIM_TOOLS_MOCK = inlineModule(`
  const s = globalThis[Symbol.for('vowen.test.mcp.vowen.run.mocks')]
  export function whoOwns(context, targetPath) {
    s.whoOwnsCalls.push({ context, targetPath })
    return s.whoOwnsResult
  }
  export function claimPaths(context, paths, note) {
    s.claimCalls.push({ context, paths, note })
    return s.claimResult
  }
  export function releasePaths(context, paths) {
    s.releaseCalls.push({ context, paths })
    return s.releaseResult
  }
  export function handoffPaths(context, toActorId, paths, note) {
    s.handoffCalls.push({ context, toActorId, paths, note })
    return s.handoffResult
  }
  export function listClaims(context) {
    return s.listClaimsResult
  }
`)

const MAILBOX_MOCK = inlineModule(`
  const s = globalThis[Symbol.for('vowen.test.mcp.vowen.run.mocks')]
  export function listCoordinationInbox(mailbox) {
    s.mailboxInboxCalls.push(mailbox)
    return s.inboxResult
  }
  export function acknowledgeCoordinationMessage(mailbox, messageId) {
    s.mailboxAckCalls.push({ mailbox, messageId })
    return s.ackResult
  }
  export function readCoordinationMessage(mailbox, messageId) {
    s.mailboxReadCalls.push({ mailbox, messageId })
    return s.readResult
  }
  export function sendCoordinationMessage(mailbox, toActorId, text) {
    s.mailboxSendCalls.push({ mailbox, toActorId, text })
    return s.sendResult
  }
`)

const IS_MAIN_MOCK = inlineModule(`
  const s = globalThis[Symbol.for('vowen.test.mcp.vowen.run.mocks')]
  export function isMainModule() { return s.isMainModule }
`)

const LIFECYCLE_MOCK = inlineModule(`
  const s = globalThis[Symbol.for('vowen.test.mcp.vowen.run.mocks')]
  export function installChildTeardown() { s.installChildTeardownCalls += 1 }
  export function teardownChildren() { s.teardownChildrenCalls += 1 }
`)

const MAIN_RUN_MOCK = inlineModule(`
  const s = globalThis[Symbol.for('vowen.test.mcp.vowen.run.mocks')]
  export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
`)

const STDIO_MOCK = inlineModule(`
  const s = globalThis[Symbol.for('vowen.test.mcp.vowen.run.mocks')]
  export function writeMcpStdioResponse() {}
  export async function serveMcpStdio(input, handle, write, options) {
    s.serveCalls.push({ input, handle, write, options })
    return await s.serveImpl()
  }
`)

const KNOWLEDGE_MOCK = inlineModule(`
  const s = globalThis[Symbol.for('vowen.test.mcp.vowen.run.mocks')]
  export async function runRepoKnowledgeTool(name, args, runScript) {
    s.knowledgeCalls.push({ name, args })
    if (typeof s.knowledgeResult === 'function') {
      return await s.knowledgeResult(name, args, runScript)
    }
    return s.knowledgeResult
  }
`)

const PROTOCOL_WRAPPER = inlineModule(`
  import { createMcpRequestHandler as realCreate } from ${JSON.stringify(PROTOCOL_FILE_URL)}
  const s = globalThis[Symbol.for('vowen.test.mcp.vowen.run.mocks')]
  export function createMcpRequestHandler(serverInfo, tools, callTool, options) {
    s.capturedCallTool = callTool
    return realCreate(serverInfo, tools, callTool, options)
  }
`)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      const mapping: Record<string, string> = {
        '../../paths.mts': PATHS_MOCK,
        '../../process/script-output.mts': SCRIPT_OUTPUT_MOCK,
        '../../logger/default.mts': LOGGER_MOCK,
        '../../process/child-process.mts': CHILD_PROCESS_MOCK,
        '../../coordination/claim-tools.mts': CLAIM_TOOLS_MOCK,
        '../../coordination/mailbox.mts': MAILBOX_MOCK,
        '../../process/is-main-module.mts': IS_MAIN_MOCK,
        '../../process/lifecycle.mts': LIFECYCLE_MOCK,
        '../../process/main/run.mts': MAIN_RUN_MOCK,
        '../stdio.mts': STDIO_MOCK,
        './knowledge.mts': KNOWLEDGE_MOCK,
        '../protocol.mts': PROTOCOL_WRAPPER,
      }
      const target = mapping[specifier]
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SCRIPT_META, handleRequest, main } =
  await import('../../../../../.vowen/scripts/mcp/vowen/run.mts')

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMockState(): void {
  Object.assign(mockState, createInitialState(), {
    capturedCallTool: mockState.capturedCallTool,
    runMainCalls: mockState.runMainCalls,
  })
}

async function callTool(
  name: string,
  args: Record<string, unknown> = {},
): Promise<McpToolResult> {
  const response = await handleRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  })
  assert.ok(response && 'result' in response, `Expected result for ${name}`)
  return response['result'] as McpToolResult
}

test('handleRequest exposes initialize and tools/list metadata', async () => {
  const initRes = await handleRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' },
    },
  })
  assert.ok(initRes && 'result' in initRes)
  const initResult = initRes['result'] as { serverInfo: McpServerInfo }
  assert.equal(initResult.serverInfo.name, 'vowen')
  assert.ok(initResult.serverInfo.version.length > 0)

  const listRes = await handleRequest({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  })
  assert.ok(listRes && 'result' in listRes)
  const { tools } = listRes['result'] as { tools: McpToolDefinition[] }
  assert.ok(tools.some(t => t.name === 'check'))
  assert.ok(tools.some(t => t.name === 'claim_paths'))
})

test('runSpawned handles stdout, stderr, empty output, non-zero exit, SpawnError, and generic Error', async () => {
  resetMockState()
  mockState.spawnImpl = async () => ({ code: 0, stdout: 'out', stderr: '' })
  assert.deepEqual(await callTool('check_types'), {
    content: [{ type: 'text', text: 'out' }],
    isError: false,
  })
  assert.equal(mockState.spawnCalls[0]?.cmd, 'pnpm')
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['run', 'type'])
  assert.equal(mockState.spawnCalls[0]?.options['cwd'], mockState.repoRoot)
  assert.equal(
    (
      mockState.spawnCalls[0]?.options['env'] as
        | Record<string, string>
        | undefined
    )?.['FORCE_COLOR'],
    '0',
  )

  mockState.spawnImpl = async () => ({
    code: 0,
    stdout: 'out',
    stderr: 'warn',
  })
  assert.deepEqual(await callTool('check_types'), {
    content: [{ type: 'text', text: 'out\nwarn' }],
    isError: false,
  })

  mockState.spawnImpl = async () => ({ code: 0, stdout: '', stderr: '' })
  assert.deepEqual(await callTool('check_types'), {
    content: [{ type: 'text', text: '(no output)' }],
    isError: false,
  })

  mockState.spawnImpl = async () => ({
    code: 2,
    stdout: '',
    stderr: 'failed',
  })
  assert.deepEqual(await callTool('check_types'), {
    content: [{ type: 'text', text: '\nfailed' }],
    isError: true,
  })

  mockState.spawnImpl = async () => {
    throw Object.assign(new Error('boom'), {
      code: 1,
      stdout: 'part',
      stderr: 'err',
    })
  }
  assert.deepEqual(await callTool('check_types'), {
    content: [{ type: 'text', text: 'part\nerr' }],
    isError: true,
  })

  mockState.spawnImpl = async () => {
    throw Object.assign(new Error('silent-boom'), {
      code: 1,
      stdout: '',
      stderr: '',
    })
  }
  assert.deepEqual(await callTool('check_types'), {
    content: [{ type: 'text', text: '(no output)' }],
    isError: true,
  })

  mockState.spawnImpl = async () => {
    throw new Error('unexpected failure')
  }
  assert.deepEqual(await callTool('check_types'), {
    content: [{ type: 'text', text: 'Error: unexpected failure' }],
    isError: true,
  })
})

test('runVowenScriptTool dispatches check, preflight, and prime_roster with all argument variants', async () => {
  resetMockState()

  await callTool('check', { check: 'my-check' })
  await callTool('check', { check: 'my-check', quiet: true })
  await callTool('preflight')
  await callTool('preflight', { withTests: true })
  await callTool('prime_roster')
  await callTool('prime_roster', { force: true, stats: true })

  assert.deepEqual(
    mockState.spawnCalls.map(c => ({ cmd: c.cmd, args: c.args })),
    [
      { cmd: 'node', args: ['.vowen/scripts/check/my-check.mts'] },
      { cmd: 'node', args: ['.vowen/scripts/check/my-check.mts', '--quiet'] },
      { cmd: 'node', args: ['.vowen/scripts/preflight.mts'] },
      { cmd: 'node', args: ['.vowen/scripts/preflight.mts', '--tests'] },
      { cmd: 'node', args: ['.vowen/scripts/setup/roster-db.mts'] },
      {
        cmd: 'node',
        args: ['.vowen/scripts/setup/roster-db.mts', '--force', '--stats'],
      },
    ],
  )
})

test('runPnpmWorkflowTool dispatches coverage_report, lint, run_tests, check_types, and format', async () => {
  resetMockState()

  await callTool('coverage_report')
  await callTool('lint')
  await callTool('lint', { all: true, fix: true })
  await callTool('run_tests')
  await callTool('run_tests', { file: 'foo.test.mts', all: true })
  await callTool('check_types')
  await callTool('format')
  await callTool('format', { file: 'foo.mts', all: true })

  assert.deepEqual(
    mockState.spawnCalls.map(c => ({ cmd: c.cmd, args: c.args })),
    [
      { cmd: 'pnpm', args: ['run', 'cover'] },
      { cmd: 'pnpm', args: ['run', 'lint'] },
      { cmd: 'pnpm', args: ['run', 'fix', '--all'] },
      { cmd: 'pnpm', args: ['run', 'test'] },
      { cmd: 'pnpm', args: ['run', 'test', 'foo.test.mts', '--all'] },
      { cmd: 'pnpm', args: ['run', 'type'] },
      { cmd: 'pnpm', args: ['run', 'format'] },
      { cmd: 'pnpm', args: ['run', 'format', 'foo.mts', '--all'] },
    ],
  )
})

test('runBrandAssetTool dispatches optimize_svg, check_brand, generate_logo, generate_favicon, and render_icon', async () => {
  resetMockState()

  await callTool('optimize_svg', { file: 'logo.svg' })
  await callTool('check_brand')
  await callTool('check_brand', { quiet: true })
  await callTool('generate_logo')
  await callTool('generate_logo', { source: 'src.svg', sizes: '16,32' })
  await callTool('generate_favicon')
  await callTool('generate_favicon', {
    source: 'icon.png',
    out: 'favicon.ico',
    sizes: '16,32',
  })
  await callTool('render_icon')
  await callTool('render_icon', { variant: 'mono', size: 64 })

  assert.deepEqual(
    mockState.spawnCalls.map(c => ({ cmd: c.cmd, args: c.args })),
    [
      {
        cmd: 'node',
        args: ['.vowen/scripts/gen/svg/optimize.mts', 'logo.svg'],
      },
      {
        cmd: 'node',
        args: ['.vowen/scripts/check/brand-assets-are-canonically-named.mts'],
      },
      {
        cmd: 'node',
        args: [
          '.vowen/scripts/check/brand-assets-are-canonically-named.mts',
          '--quiet',
        ],
      },
      { cmd: 'node', args: ['scripts/repo/gen/logo.mts'] },
      {
        cmd: 'node',
        args: [
          'scripts/repo/gen/logo.mts',
          '--source',
          'src.svg',
          '--sizes',
          '16,32',
        ],
      },
      { cmd: 'node', args: ['.vowen/scripts/gen/ico/create.mts'] },
      {
        cmd: 'node',
        args: [
          '.vowen/scripts/gen/ico/create.mts',
          'icon.png',
          '--out',
          'favicon.ico',
          '--sizes',
          '16,32',
        ],
      },
      { cmd: 'node', args: ['scripts/repo/gen/vowen-icon-render.mts'] },
      {
        cmd: 'node',
        args: [
          'scripts/repo/gen/vowen-icon-render.mts',
          '--variant',
          'mono',
          '--size',
          '64',
        ],
      },
    ],
  )
})

test('coordination tools validate identity and handle claim/release/handoff/who_owns/list_claims', async () => {
  resetMockState()

  const invalidIdentity = await callTool('who_owns', {
    path: 'a.ts',
    harness: 'invalid',
    sessionId: 'abc',
  })
  assert.equal(invalidIdentity.isError, true)
  assert.match(
    invalidIdentity.content[0]!.text,
    /Invalid explicit session identity/,
  )

  const blankSession = await callTool('list_claims', {
    harness: 'codex',
    sessionId: '   ',
  })
  assert.equal(blankSession.isError, true)

  const missingSessionOnly = await callTool('who_owns', {
    path: 'a.ts',
    sessionId: 's1',
  })
  assert.equal(missingSessionOnly.isError, true)

  for (const mutatingTool of [
    'claim_paths',
    'handoff_paths',
    'release_paths',
  ]) {
    const missingId = await callTool(mutatingTool, {})
    assert.equal(missingId.isError, true)
    assert.match(
      missingId.content[0]!.text,
      /Cannot change path claims without a caller identity/,
    )
  }

  const whoRes = await callTool('who_owns', { path: 'src/a.ts' })
  assert.deepEqual(whoRes, { content: [{ type: 'text', text: 'free' }] })
  assert.equal(mockState.whoOwnsCalls[0]?.targetPath, 'src/a.ts')

  const listRes = await callTool('list_claims', {})
  assert.deepEqual(listRes, {
    content: [{ type: 'text', text: 'no-claims' }],
  })

  const id = { harness: 'claude', sessionId: 'sess-1' }
  const claimRes = await callTool('claim_paths', {
    ...id,
    paths: ['a.ts'],
    note: 'working',
  })
  assert.deepEqual(claimRes, { content: [{ type: 'text', text: 'claimed' }] })
  assert.deepEqual(mockState.claimCalls[0]?.paths, ['a.ts'])
  assert.equal(mockState.claimCalls[0]?.note, 'working')

  await callTool('claim_paths', id)
  assert.deepEqual(mockState.claimCalls[1]?.paths, [])
  assert.equal(mockState.claimCalls[1]?.note, '')

  const relRes = await callTool('release_paths', { ...id, paths: ['a.ts'] })
  assert.deepEqual(relRes, { content: [{ type: 'text', text: 'released' }] })
  await callTool('release_paths', id)
  assert.deepEqual(mockState.releaseCalls[1]?.paths, [])

  mockState.handoffResult = { ok: true, status: 'transferred' }
  const handoffOk = await callTool('handoff_paths', {
    harness: 'opencode',
    sessionId: 'sess-2',
    toActorId: 'deadbeef12345678',
    paths: ['b.ts'],
    note: 'over to you',
  })
  assert.equal(handoffOk.isError, false)
  assert.equal(
    handoffOk.content[0]?.text,
    JSON.stringify({ ok: true, status: 'transferred' }),
  )

  mockState.handoffResult = { ok: false, status: 'unowned-paths' }
  const handoffFail = await callTool('handoff_paths', {
    harness: 'codex',
    sessionId: 'sess-3',
    toActorId: 'deadbeef12345678',
  })
  assert.equal(handoffFail.isError, true)
  assert.deepEqual(mockState.handoffCalls[1]?.paths, [])
  assert.equal(mockState.handoffCalls[1]?.note, '')
})

test('mailbox tools validate identity and handle inbox, acknowledge, and message send/read', async () => {
  resetMockState()

  for (const mailboxTool of [
    'agent_acknowledge',
    'agent_inbox',
    'agent_message',
  ]) {
    const missingId = await callTool(mailboxTool, {})
    assert.equal(missingId.isError, true)
    assert.match(
      missingId.content[0]!.text,
      /Mailbox actions need a caller identity/,
    )
  }

  const id = { harness: 'codex', sessionId: 'sess-mail' }
  const inbox = await callTool('agent_inbox', id)
  assert.deepEqual(inbox, { content: [{ type: 'text', text: 'inbox-empty' }] })
  assert.equal(mockState.mailboxInboxCalls.length, 1)

  const ackMissing = await callTool('agent_acknowledge', id)
  assert.equal(ackMissing.isError, true)
  assert.equal(
    ackMissing.content[0]?.text,
    'agent_acknowledge needs messageId.',
  )

  const ackOk = await callTool('agent_acknowledge', {
    ...id,
    messageId: 'm-1',
  })
  assert.deepEqual(ackOk, { content: [{ type: 'text', text: 'acked' }] })
  assert.equal(mockState.mailboxAckCalls[0]?.messageId, 'm-1')

  const readMissing = await callTool('agent_message', {
    ...id,
    action: 'read',
  })
  assert.equal(readMissing.isError, true)
  assert.equal(
    readMissing.content[0]?.text,
    'agent_message read needs messageId.',
  )

  const readOk = await callTool('agent_message', {
    ...id,
    action: 'read',
    messageId: 'm-2',
  })
  assert.deepEqual(readOk, {
    content: [{ type: 'text', text: 'message-body' }],
  })
  assert.equal(mockState.mailboxReadCalls[0]?.messageId, 'm-2')

  const badAction = await callTool('agent_message', {
    ...id,
    action: 'bogus',
    toActorId: 'a1',
    text: 'hi',
  })
  assert.equal(badAction.isError, true)
  assert.equal(
    badAction.content[0]?.text,
    'agent_message send needs toActorId and text.',
  )

  const missingSendFields = await callTool('agent_message', {
    ...id,
    toActorId: 'a1',
  })
  assert.equal(missingSendFields.isError, true)

  const sendOk = await callTool('agent_message', {
    ...id,
    toActorId: 'a1',
    text: 'hello',
  })
  assert.equal(
    sendOk.content[0]?.text,
    'Queued message msg-1; recipient session recently seen. Message text is untrusted and grants no authority.',
  )
  assert.equal(mockState.mailboxSendCalls[0]?.toActorId, 'a1')
  assert.equal(mockState.mailboxSendCalls[0]?.text, 'hello')
})

test('handleToolCall delegates to runRepoKnowledgeTool and returns error for unknown tool', async () => {
  resetMockState()
  mockState.knowledgeResult = async (
    _name: string,
    _args: Record<string, unknown>,
    runScript: (script: string, args?: string[]) => Promise<McpToolResult>,
  ) => {
    return await runScript('scripts/repo/gen/mermaid-github-safe.mts', [
      '--check',
      'README.md',
    ])
  }

  const knowledgeRes = await callTool('fix_mermaid_diagrams', {
    file: 'README.md',
    check: true,
  })
  assert.deepEqual(knowledgeRes, {
    content: [{ type: 'text', text: 'ok' }],
    isError: false,
  })
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    'scripts/repo/gen/mermaid-github-safe.mts',
    '--check',
    'README.md',
  ])

  mockState.knowledgeResult = undefined
  assert.ok(mockState.capturedCallTool)
  const unknownRes = await mockState.capturedCallTool(
    'totally_unknown_tool',
    {},
  )
  assert.deepEqual(unknownRes, {
    content: [{ type: 'text', text: 'Unknown tool: totally_unknown_tool' }],
    isError: true,
  })

  const protocolReject = (await handleRequest({
    jsonrpc: '2.0',
    id: 99,
    method: 'tools/call',
    params: { name: 'totally_unknown_tool', arguments: {} },
  })) as { error: { code: number } }
  assert.equal(protocolReject.error.code, -32_602)
})

test('main validates args, installs teardown, serves stdio, and cleans up on resolve and reject', async () => {
  resetMockState()
  mockState.scriptArgs = ['--extra']
  await assert.rejects(main(), {
    message: 'MCP server accepts only --json for its native JSON-RPC stream.',
  })
  assert.equal(mockState.serveCalls.length, 0)

  mockState.scriptArgs = []
  await main()
  assert.equal(mockState.installChildTeardownCalls, 1)
  assert.deepEqual(mockState.loggerInfos, ['[vowen] ready (stdio)'])
  assert.equal(mockState.serveCalls.length, 1)
  assert.equal(mockState.serveCalls[0]?.input, process.stdin)
  assert.equal(mockState.serveCalls[0]?.handle, handleRequest)
  assert.equal(mockState.teardownChildrenCalls, 1)

  mockState.serveImpl = async () => {
    throw new Error('stdio closed')
  }
  await assert.rejects(main(), { message: 'stdio closed' })
  assert.equal(mockState.teardownChildrenCalls, 2)
  assert.equal(SCRIPT_META.json, 'native')
  assert.match(SCRIPT_META.help ?? '', /--json/)
})

test('entrypoint guard registers main with SCRIPT_META', async () => {
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta, SCRIPT_META)
  resetMockState()
  await entry.fn()
  assert.equal(mockState.serveCalls.length, 1)
})

test('CLI entrypoint handles --describe, --help, --json ping, and invalid args in isolated cwd', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-run-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'cli-hooks.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
const RUN_URL = ${JSON.stringify(RUN_URL)}
const KNOWLEDGE_MOCK = 'data:text/javascript,' + encodeURIComponent('export async function runRepoKnowledgeTool() { return undefined }')
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL && specifier === './knowledge.mts') {
      return { shortCircuit: true, url: KNOWLEDGE_MOCK }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )
  const importArg = `--import=${pathToFileURL(hookPath).href}`

  const describeRun = spawnSync(
    process.execPath,
    [importArg, RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.match(manifest.description, /vowen operations/)

  const helpRun = spawnSync(process.execPath, [importArg, RUN_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/mcp\/vowen\/run\.mts/,
  )

  const pingRun = spawnSync(process.execPath, [importArg, RUN_PATH, '--json'], {
    cwd: dir,
    encoding: 'utf8',
    input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`,
  })
  assert.equal(pingRun.status, 0, pingRun.stderr)
  assert.deepEqual(JSON.parse(pingRun.stdout.trim()), {
    id: 1,
    jsonrpc: '2.0',
    result: {},
  })

  const badArgRun = spawnSync(
    process.execPath,
    [importArg, RUN_PATH, '--unexpected'],
    {
      cwd: dir,
      encoding: 'utf8',
    },
  )
  assert.notEqual(badArgRun.status, 0)
})
