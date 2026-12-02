import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import type * as VersionsBrowserReadModule from '../../../../../.vowen/scripts/registry/npm/versions-browser-read.mts'
import type { ScriptMeta } from '../../../../../.vowen/scripts/process/main/run.mts'
import { VERSIONS_CONTEXT_OBSERVATION } from '../../../../../.vowen/scripts/registry/npm/versions-context-schema.mts'

const execFileAsync = promisify(execFile)

interface MockTask {
  callCalls: Array<{ args: Record<string, unknown>; tool: string }>
  callImpl?:
    | ((
        tool: string,
        args: Record<string, unknown>,
      ) => Promise<Record<string, unknown>>)
    | undefined
  handoffCalls: string[]
  handoffImpl?: ((reason: string) => Promise<unknown>) | undefined
}

interface MockState {
  browseHandoffContinuedImpl?: ((value: unknown) => boolean) | undefined
  capturedMain?: (() => Promise<number>) | undefined
  capturedMeta?: ScriptMeta | undefined
  failLogs: string[]
  initialMainPromise?: Promise<number> | undefined
  isMain: boolean
  logs: string[]
  task: MockTask
  verifyIdentityCalls: Array<{ account: string; task: unknown }>
  whoamiImpl?: (() => Promise<string | undefined>) | undefined
  withBrowseTaskCalls: Array<Record<string, unknown>>
}

const MOCK_KEY = Symbol.for('vowen.test.versionsBrowserReadMocks')
const mockState: MockState = {
  failLogs: [],
  isMain: true,
  logs: [],
  task: {
    callCalls: [],
    handoffCalls: [],
  },
  verifyIdentityCalls: [],
  withBrowseTaskCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPT_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/registry/npm/versions-browser-read.mts',
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href

const WRAPPER_SOURCES = new Map<string, string>([
  [
    'mock:vbr-is-main',
    `
      const state = globalThis[Symbol.for('vowen.test.versionsBrowserReadMocks')]
      export function isMainModule() {
        return state.isMain
      }
    `,
  ],
  [
    'mock:vbr-run-main',
    `
      const state = globalThis[Symbol.for('vowen.test.versionsBrowserReadMocks')]
      export function isJsonRequested(argv = []) {
        return argv.includes('--json')
      }
      export function runMain(fn, meta) {
        state.capturedMain = fn
        state.capturedMeta = meta
        state.initialMainPromise = fn()
      }
    `,
  ],
  [
    'mock:vbr-shared',
    `
      const state = globalThis[Symbol.for('vowen.test.versionsBrowserReadMocks')]
      export const logger = {
        fail(msg) { state.failLogs.push(String(msg)) },
        log(msg) { state.logs.push(String(msg)) },
      }
    `,
  ],
  [
    'mock:vbr-browse-task',
    `
      const state = globalThis[Symbol.for('vowen.test.versionsBrowserReadMocks')]
      export async function withBrowseTask(opts, fn) {
        state.withBrowseTaskCalls.push(opts)
        const task = {
          tabId: 11,
          async call(tool, args = {}) {
            state.task.callCalls.push({ tool, args })
            if (state.task.callImpl) {
              return await state.task.callImpl(tool, args)
            }
            return {
              state: 'ok',
              rows: [{ source: 'payload', status: 'staged', version: '1.0.0' }],
              payloadRowCount: 1,
              markupRowCount: 0,
              stagedCopyPresent: true,
            }
          },
          async close() {},
          async handoff(reason) {
            state.task.handoffCalls.push(reason)
            if (state.task.handoffImpl) {
              return await state.task.handoffImpl(reason)
            }
            return { outcome: 'continued' }
          },
          async navigate() {
            return {}
          },
        }
        return await fn(task)
      }
    `,
  ],
  [
    'mock:vbr-auth-identity',
    `
      const state = globalThis[Symbol.for('vowen.test.versionsBrowserReadMocks')]
      export async function npmWhoami() {
        if (state.whoamiImpl) {
          return await state.whoamiImpl()
        }
        return 'alice'
      }
    `,
  ],
  [
    'mock:vbr-browse-identity',
    `
      const state = globalThis[Symbol.for('vowen.test.versionsBrowserReadMocks')]
      export function browseHandoffContinued(value) {
        if (state.browseHandoffContinuedImpl) {
          return state.browseHandoffContinuedImpl(value)
        }
        return typeof value === 'object' && value !== null && value.outcome === 'continued'
      }
      export async function verifyNpmBrowseIdentity(task, account) {
        state.verifyIdentityCalls.push({ task, account })
      }
    `,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      const map: Record<string, string> = {
        '../../process/is-main-module.mts': 'mock:vbr-is-main',
        '../../process/main/run.mts': 'mock:vbr-run-main',
        '../shared.mts': 'mock:vbr-shared',
        '../../browser/browse/task.mts': 'mock:vbr-browse-task',
        './auth-identity.mts': 'mock:vbr-auth-identity',
        './npm-browse-identity.mts': 'mock:vbr-browse-identity',
      }
      if (map[specifier]) {
        return { shortCircuit: true, url: map[specifier] }
      }
    }
    return nextResolve(specifier, context)
  },
})

const savedArgv = process.argv
process.argv = ['node', SCRIPT_PATH, '--package', 'demo']
const mod: typeof VersionsBrowserReadModule =
  await import('../../../../../.vowen/scripts/registry/npm/versions-browser-read.mts')
const initialExitCode = await mockState.initialMainPromise
process.argv = savedArgv

test.after(() => {
  hooks.deregister()
})

function resetMocks(): void {
  mockState.browseHandoffContinuedImpl = undefined
  mockState.failLogs = []
  mockState.logs = []
  mockState.task.callCalls = []
  mockState.task.callImpl = undefined
  mockState.task.handoffCalls = []
  mockState.task.handoffImpl = undefined
  mockState.verifyIdentityCalls = []
  mockState.whoamiImpl = undefined
  mockState.withBrowseTaskCalls = []
}

test('top-level entrypoint invokes runMain when isMainModule is true', () => {
  assert.equal(initialExitCode, 0)
  assert.equal(typeof mockState.capturedMain, 'function')
  assert.equal(mockState.capturedMeta?.json, 'native')
  assert.match(mockState.capturedMeta?.help ?? '', /--package <name>/u)
  assert.ok(mockState.logs.some(line => line.includes('package: demo')))
})

test('parseVersionsPayload handles empty, valid, and invalid bodies', () => {
  assert.deepEqual(mod.parseVersionsPayload(''), {})
  assert.deepEqual(mod.parseVersionsPayload('<html>not json</html>'), {})
  assert.deepEqual(
    mod.parseVersionsPayload(
      JSON.stringify({ context: { package: 'demo', versions: [] } }),
    ),
    { package: 'demo', versions: [] },
  )
})

test('parseVersionsReadArgs parses --package, --package=, and --json', () => {
  assert.deepEqual(mod.parseVersionsReadArgs(['--package', 'demo']), {
    json: false,
    packageName: 'demo',
  })
  assert.deepEqual(
    mod.parseVersionsReadArgs(['--package=@scope/pkg', '--json']),
    {
      json: true,
      packageName: '@scope/pkg',
    },
  )
  assert.deepEqual(mod.parseVersionsReadArgs(['--json']), {
    json: true,
    packageName: undefined,
  })
})

test('formatVersionsRead formats modelled, unmodelled, empty, and pending rows', () => {
  assert.deepEqual(
    mod.formatVersionsRead({
      markupRowCount: 0,
      packageName: 'empty-pkg',
      payloadModelled: false,
      payloadRowCount: 0,
      rows: [],
      stagedCopyPresent: false,
    }),
    [
      'package: empty-pkg',
      'payload: no rows. The versions-tab payload keys are unobserved; rows below are the confirmed markup ones.',
      'no version rows found.',
    ],
  )

  const lines = mod.formatVersionsRead({
    markupRowCount: 1,
    packageName: 'demo',
    payloadModelled: true,
    payloadRowCount: 2,
    rows: [
      { source: 'markup', status: 'staged', version: '2.0.0' },
      { source: 'payload', statusText: 'Custom', version: '1.5.0' },
      { source: 'payload', version: '1.0.0' },
    ],
    stagedCopyPresent: true,
  })
  assert.deepEqual(lines, [
    'package: demo',
    'staged       2.0.0 (markup)',
    'Custom       1.5.0 (payload)',
    'unknown      1.0.0 (payload)',
    'pending: 2.0.0',
  ])
})

test('readVersionStatuses handles success, challenge handoff, and failure modes', async () => {
  resetMocks()
  mockState.whoamiImpl = async () => undefined
  await assert.rejects(
    () => mod.readVersionStatuses('demo'),
    /npm CLI identity is unavailable/u,
  )
  assert.equal(mockState.withBrowseTaskCalls.length, 0)

  // Challenge -> handoff cancelled
  resetMocks()
  mockState.task.callImpl = async () => ({ state: 'challenge' })
  mockState.task.handoffImpl = async () => ({ outcome: 'cancelled' })
  await assert.rejects(
    () => mod.readVersionStatuses('demo'),
    /npm versions verification handoff did not continue/u,
  )
  assert.equal(mockState.task.handoffCalls.length, 1)
  assert.equal(mockState.verifyIdentityCalls.length, 1)

  // Challenge -> handoff continued -> ok
  resetMocks()
  let callIndex = 0
  mockState.task.callImpl = async () => {
    callIndex += 1
    if (callIndex === 1) {
      return { state: 'challenge' }
    }
    return {
      markupRowCount: 1,
      payloadRowCount: 0,
      rows: [{ source: 'markup', status: 'staged', version: '1.0.0' }],
      stagedCopyPresent: true,
      state: 'ok',
    }
  }
  const recovered = await mod.readVersionStatuses('demo')
  assert.equal(recovered.packageName, 'demo')
  assert.equal(recovered.payloadModelled, false)
  assert.equal(recovered.markupRowCount, 1)
  assert.equal(mockState.verifyIdentityCalls.length, 2)
  assert.deepEqual(mockState.withBrowseTaskCalls[0], {
    allowedOrigins: ['https://www.npmjs.com'],
    group: 'npm-versions-read',
    targetUrl: 'https://www.npmjs.com/package/demo?activeTab=versions',
  })

  // Malformed / non-ok results fail loud
  resetMocks()
  mockState.task.callImpl = async () => ({ state: 'auth' })
  await assert.rejects(
    () => mod.readVersionStatuses('demo'),
    /Versions read failed.*Saw: auth; wanted ok/u,
  )

  resetMocks()
  mockState.task.callImpl = async () => ({
    markupRowCount: 'bad',
    payloadRowCount: 0,
    rows: [],
    stagedCopyPresent: false,
    state: 'ok',
  })
  await assert.rejects(
    () => mod.readVersionStatuses('demo'),
    /Versions read failed/u,
  )
})

test('main handles missing --package and --json output', async t => {
  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })

  resetMocks()
  process.argv = ['node', SCRIPT_PATH]
  const missingCode = await mockState.capturedMain!()
  assert.equal(missingCode, 2)
  assert.equal(mockState.failLogs.length, 1)
  assert.match(mockState.failLogs[0]!, /--package flag/u)

  resetMocks()
  process.argv = ['node', SCRIPT_PATH, '--package=demo', '--json']
  const jsonCode = await mockState.capturedMain!()
  assert.equal(jsonCode, 0)
  assert.equal(mockState.logs.length, 1)
  const parsed = JSON.parse(mockState.logs[0]!) as {
    observation: string
    packageName: string
  }
  assert.equal(parsed.packageName, 'demo')
  assert.equal(parsed.observation, VERSIONS_CONTEXT_OBSERVATION)
})

test('CLI subprocess responds to --describe and runs with mocked browser hooks', async t => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-vbr-cli-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

  const preloadPath = path.join(tmpDir, 'preload.mts')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(SCRIPT_URL)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-vbr-browse') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function withBrowseTask(_opts, fn) {
            return await fn({
              tabId: 1,
              async call() {
                return {
                  state: 'ok',
                  rows: [{ source: 'markup', status: 'staged', version: '3.0.0' }],
                  payloadRowCount: 0,
                  markupRowCount: 1,
                  stagedCopyPresent: true,
                }
              },
              async handoff() { return { outcome: 'continued' } },
              async close() {},
              async navigate() { return {} },
            })
          }
        \`,
      }
    }
    if (url === 'mock:cli-vbr-auth') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export async function npmWhoami() { return "alice" }',
      }
    }
    if (url === 'mock:cli-vbr-identity') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function browseHandoffContinued() { return true }
          export async function verifyNpmBrowseIdentity() {}
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      if (specifier === '../../browser/browse/task.mts') return { shortCircuit: true, url: 'mock:cli-vbr-browse' }
      if (specifier === './auth-identity.mts') return { shortCircuit: true, url: 'mock:cli-vbr-auth' }
      if (specifier === './npm-browse-identity.mts') return { shortCircuit: true, url: 'mock:cli-vbr-identity' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeResult = await execFileAsync(process.execPath, [
    '--import',
    pathToFileURL(preloadPath).href,
    SCRIPT_PATH,
    '--describe',
  ])
  assert.match(describeResult.stdout, /per-version lifecycle state/u)

  const jsonResult = await execFileAsync(process.execPath, [
    '--import',
    pathToFileURL(preloadPath).href,
    SCRIPT_PATH,
    '--package',
    'demo',
    '--json',
  ])
  const parsed = JSON.parse(jsonResult.stdout) as {
    packageName: string
    rows: Array<{ version: string }>
  }
  assert.equal(parsed.packageName, 'demo')
  assert.equal(parsed.rows[0]?.version, '3.0.0')
})
