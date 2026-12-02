import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  ListenEndpoint,
  ProcessEntry,
} from '../../../../.vowen/scripts/mcp/reset-process.mts'

const REPO_ROOT_REAL = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const RESET_SCRIPT_PATH = path.join(
  REPO_ROOT_REAL,
  '.vowen/scripts/mcp/reset.mts',
)

const MOCK_KEY = Symbol.for('vowen.test.mcpResetMocks')
const TMP_ROOT = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-reset-'))

interface LogEntry {
  level: 'info' | 'warn' | 'success'
  message: string
}

interface ResetMockState {
  args: string[]
  logs: LogEntry[]
  entries: ProcessEntry[]
  ancestors: Set<number>
  cwds: Map<number, string[]>
  descendants: Set<number>
  endpointsByPid: Map<number, ListenEndpoint[]>
  unkillable: number[]
  verifiedEndpoints: ListenEndpoint[][]
  killedEntries: ProcessEntry[][]
}

const mockState: ResetMockState = {
  args: [],
  logs: [],
  entries: [],
  ancestors: new Set(),
  cwds: new Map(),
  descendants: new Set(),
  endpointsByPid: new Map(),
  unkillable: [],
  verifiedEndpoints: [],
  killedEntries: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:reset-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = ${JSON.stringify(TMP_ROOT)}\n`,
      }
    }
    if (url === 'mock:reset-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpResetMocks')]
          export function getScriptArgs() {
            return [...state.args]
          }
          export function getScriptLogger() {
            return {
              info(message) { state.logs.push({ level: 'info', message }) },
              log(message) { state.logs.push({ level: 'info', message }) },
              warn(message) { state.logs.push({ level: 'warn', message }) },
              error(message) { state.logs.push({ level: 'warn', message }) },
              fail(message) { state.logs.push({ level: 'warn', message }) },
              success(message) { state.logs.push({ level: 'success', message }) },
            }
          }
        `,
      }
    }
    if (url === 'mock:reset-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpResetMocks')]
          export function readProcessTable() {
            return state.entries
          }
          export function collectAncestorPids() {
            return state.ancestors
          }
          export function readCwds() {
            return state.cwds
          }
          export function collectWithDescendants(_entries, roots) {
            return state.descendants.size > 0 ? state.descendants : roots
          }
          export function readListenEndpoints() {
            return state.endpointsByPid
          }
          export async function killProcesses(entries) {
            state.killedEntries.push(entries)
            return state.unkillable
          }
          export function verifyReleasedEndpoints(endpoints) {
            state.verifiedEndpoints.push(endpoints)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/mcp/reset.mts')) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:reset-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:reset-script-output' }
      }
      if (specifier === './reset-process.mts') {
        return { shortCircuit: true, url: 'mock:reset-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { deriveServerSignatures, main, selectCandidates } =
  await import('../../../../.vowen/scripts/mcp/reset.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(TMP_ROOT, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.args = []
  mockState.logs = []
  mockState.entries = []
  mockState.ancestors = new Set()
  mockState.cwds = new Map()
  mockState.descendants = new Set()
  mockState.endpointsByPid = new Map()
  mockState.unkillable = []
  mockState.verifiedEndpoints = []
  mockState.killedEntries = []
}

function writeMcpConfig(mcpServers: Record<string, unknown>): void {
  writeFileSync(
    path.join(TMP_ROOT, '.mcp.json'),
    JSON.stringify({ mcpServers }),
    'utf8',
  )
}

test('deriveServerSignatures extracts stdio signatures and skips http or flag-only runners', () => {
  const repoRoot = path.join(TMP_ROOT, 'sig-repo')
  const signatures = deriveServerSignatures(
    {
      remote: { kind: 'http', url: 'https://example.invalid/mcp' },
      customBin: {
        kind: 'stdio',
        command: '/usr/local/bin/custom-mcp',
        args: ['--stdio'],
      },
      shellWrapper: {
        kind: 'stdio',
        command: 'bash',
        args: ['-e', 'scripts/launch.sh', 'scripts/server.mjs', 'extra-arg'],
      },
      emptyGeneric: {
        kind: 'stdio',
        command: 'pnpm',
        args: ['exec', '--silent'],
      },
      absRunner: {
        kind: 'stdio',
        command: 'node',
        args: ['/opt/mcp/index.mjs'],
      },
    },
    repoRoot,
  )

  assert.equal(signatures.has('remote'), false)
  assert.equal(signatures.has('emptyGeneric'), false)
  assert.deepEqual(signatures.get('customBin'), ['custom-mcp'])
  assert.deepEqual(signatures.get('shellWrapper'), [
    'scripts/launch.sh',
    path.resolve(repoRoot, 'scripts/launch.sh'),
    'scripts/server.mjs',
    path.resolve(repoRoot, 'scripts/server.mjs'),
  ])
  assert.deepEqual(signatures.get('absRunner'), ['/opt/mcp/index.mjs'])
})

test('selectCandidates filters out ancestors, mcp/reset processes, and non-matching commands', () => {
  const entries: ProcessEntry[] = [
    {
      pid: 10,
      ppid: 1,
      startedAt: 'Mon Jan 1 00:00:00 2026',
      command: 'node scripts/server.mjs',
    },
    {
      pid: 20,
      ppid: 1,
      startedAt: 'Mon Jan 1 00:00:00 2026',
      command: 'node .vowen/scripts/mcp/reset.mts',
    },
    {
      pid: 30,
      ppid: 1,
      startedAt: 'Mon Jan 1 00:00:00 2026',
      command: 'node scripts/server.mjs',
    },
    {
      pid: 40,
      ppid: 1,
      startedAt: 'Mon Jan 1 00:00:00 2026',
      command: 'node unrelated.mjs',
    },
  ]
  const selected = selectCandidates(
    entries,
    ['scripts/server.mjs'],
    new Set([10]),
  )
  assert.deepEqual(
    selected.map(entry => entry.pid),
    [30],
  )
})

test('main rejects invalid arguments and handles no matching repo processes', async () => {
  resetMocks()
  mockState.args = ['--bogus']
  await assert.rejects(() => main(), /Invalid reset argument/u)

  resetMocks()
  writeMcpConfig({
    remoteOnly: { type: 'http', url: 'https://example.invalid/mcp' },
  })
  const emptyResult = await main()
  assert.equal(emptyResult, undefined)
  assert.deepEqual(mockState.logs, [
    { level: 'info', message: 'Servers: (none)' },
    { level: 'success', message: 'No stale MCP processes for this repo.' },
  ])
})

test('main supports --dry-run with outside-repo warnings, descendants, and deduplicated endpoints', async () => {
  resetMocks()
  mockState.args = ['--dry-run']
  writeMcpConfig({
    vowen: { command: 'node', args: ['scripts/vowen-mcp.mjs'] },
  })

  mockState.entries = [
    {
      pid: 100,
      ppid: 1,
      startedAt: 'Mon Jan 1 00:00:00 2026',
      command: 'node scripts/vowen-mcp.mjs',
    },
    {
      pid: 101,
      ppid: 100,
      startedAt: 'Mon Jan 1 00:00:00 2026',
      command: 'node worker.mjs',
    },
    {
      pid: 200,
      ppid: 1,
      startedAt: 'Mon Jan 1 00:00:00 2026',
      command: 'node scripts/vowen-mcp.mjs',
    },
    {
      pid: 300,
      ppid: 1,
      startedAt: 'Mon Jan 1 00:00:00 2026',
      command: 'node scripts/vowen-mcp.mjs',
    },
  ]
  mockState.cwds = new Map([
    [100, [path.join(TMP_ROOT, 'packages', 'sub')]],
    [200, ['/other/repo']],
  ])
  mockState.descendants = new Set([100, 101])
  mockState.endpointsByPid = new Map([
    [100, [{ address: '127.0.0.1:4100', port: 4100 }]],
    [
      101,
      [
        { address: '127.0.0.1:4100', port: 4100 },
        { address: '127.0.0.1:4101', port: 4101 },
      ],
    ],
  ])

  const result = await main()
  assert.deepEqual(result, {
    exitCode: 0,
    data: {
      roots: [100],
      processes: [100, 101],
      endpoints: ['127.0.0.1:4100', '127.0.0.1:4101'],
    },
  })
  assert.equal(
    mockState.logs.some(
      log =>
        log.level === 'warn' &&
        log.message.includes('Skipping pid 200 (cwd /other/repo'),
    ),
    true,
  )
  assert.equal(
    mockState.logs.some(
      log =>
        log.level === 'warn' &&
        log.message.includes('Skipping pid 300 (cwd unreadable'),
    ),
    true,
  )
  assert.equal(
    mockState.logs.some(
      log => log.level === 'info' && log.message.includes('Would kill pid 101'),
    ),
    true,
  )
  assert.equal(
    mockState.logs.some(
      log =>
        log.level === 'info' &&
        log.message.includes('Including 1 descendant process(es).'),
    ),
    true,
  )
  assert.equal(mockState.killedEntries.length, 0)
})

test('main kills matched trees, throws on unkillable processes, and verifies released endpoints', async () => {
  resetMocks()
  writeMcpConfig({
    vowen: { command: 'node', args: ['scripts/vowen-mcp.mjs'] },
  })
  mockState.entries = [
    {
      pid: 500,
      ppid: 1,
      startedAt: 'Mon Jan 1 00:00:00 2026',
      command: 'node scripts/vowen-mcp.mjs',
    },
  ]
  mockState.cwds = new Map([[500, [TMP_ROOT]]])
  mockState.endpointsByPid = new Map([
    [500, [{ address: '127.0.0.1:4200', port: 4200 }]],
  ])
  mockState.unkillable = [500]

  await assert.rejects(() => main(), /Could not kill pid\(s\) 500/u)
  assert.equal(mockState.verifiedEndpoints.length, 0)

  mockState.logs = []
  mockState.unkillable = []
  const result = await main()
  assert.equal(result, undefined)
  assert.deepEqual(mockState.verifiedEndpoints, [
    [{ address: '127.0.0.1:4200', port: 4200 }],
  ])
  assert.equal(
    mockState.logs.some(
      log =>
        log.level === 'success' &&
        log.message.includes('Killed 1 process(es).'),
    ),
    true,
  )
})

test('CLI entrypoint responds to --help and executes main via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-reset-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const helpRes = spawnSync(process.execPath, [RESET_SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /Usage: pnpm run mcp:reset/u)

  const cliRepo = path.join(dir, 'repo')
  mkdirSync(cliRepo, { recursive: true })
  writeFileSync(
    path.join(cliRepo, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        vowen: { command: 'node', args: ['scripts/vowen-mcp.mjs'] },
      },
    }),
    'utf8',
  )

  const pathsMock = path.join(dir, 'paths-mock.mjs')
  writeFileSync(
    pathsMock,
    `export const REPO_ROOT = ${JSON.stringify(cliRepo)}\n`,
  )
  const resetProcessMock = path.join(dir, 'reset-process-mock.mjs')
  writeFileSync(
    resetProcessMock,
    `export function readProcessTable() {
  return [{ pid: 901, ppid: 1, startedAt: 'Mon Jan 1 00:00:00 2026', command: 'node scripts/vowen-mcp.mjs' }]
}
export function collectAncestorPids() { return new Set() }
export function readCwds() { return new Map([[901, [${JSON.stringify(cliRepo)}]]]) }
export function collectWithDescendants(_entries, roots) { return roots }
export function readListenEndpoints() { return new Map() }
export async function killProcesses() { return [] }
export function verifyReleasedEndpoints() {}
`,
  )
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/mcp/reset.mts')) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === './reset-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(resetProcessMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const cliRes = spawnSync(
    process.execPath,
    ['--import', preload, RESET_SCRIPT_PATH, '--dry-run', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(cliRes.status, 0, cliRes.stderr)
  const parsed = JSON.parse(cliRes.stdout) as {
    ok: boolean
    exitCode: number
    data: { roots: number[]; processes: number[]; endpoints: string[] }
  }
  assert.deepEqual(parsed, {
    ok: true,
    exitCode: 0,
    data: {
      roots: [901],
      processes: [901],
      endpoints: [],
    },
  })
})
