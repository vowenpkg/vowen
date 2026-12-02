import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT_REAL = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const SCHEMAS_SCRIPT_PATH = path.join(
  REPO_ROOT_REAL,
  '.vowen/scripts/mcp/schemas.mts',
)

const MOCK_KEY = Symbol.for('vowen.test.mcpSchemasMocks')
const TMP_ROOT = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-schemas-'))
const TMP_CACHE_DIR = path.join(TMP_ROOT, '.cache', 'vowen')

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface SchemasMockState {
  spawnCalls: SpawnCall[]
}

const mockState: SchemasMockState = {
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:schemas-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          export const REPO_ROOT = ${JSON.stringify(TMP_ROOT)}
          export const VOWEN_CACHE_DIR = ${JSON.stringify(TMP_CACHE_DIR)}
          export function nodeModulesBinPath(name) {
            return path.join(REPO_ROOT, 'node_modules', '.bin', name)
          }
        `,
      }
    }
    if (url === 'mock:schemas-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpSchemasMocks')]
          export async function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return { code: 0, signal: null, stdout: '', stderr: '' }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/mcp/schemas.mts')) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:schemas-paths' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:schemas-child-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildMcpSchemaArgs,
  main,
  mcpSchemaSpawnOptions,
  selectMcpSchemaTargets,
} = await import('../../../../.vowen/scripts/mcp/schemas.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(TMP_ROOT, { recursive: true, force: true })
})

function writeTempMcpConfig(mcpServers: Record<string, unknown>): void {
  writeFileSync(
    path.join(TMP_ROOT, '.mcp.json'),
    JSON.stringify({ mcpServers }),
    'utf8',
  )
}

test('selectMcpSchemaTargets validates defaults, explicit names, deduplication, and remote servers', () => {
  const servers = {
    vowen: { kind: 'stdio' as const, command: 'node', args: ['a.mjs'] },
    'vowen-slack': {
      kind: 'stdio' as const,
      command: 'node',
      args: ['b.mjs'],
    },
    remote: { kind: 'http' as const, url: 'https://example.invalid/mcp' },
  }

  assert.deepEqual(selectMcpSchemaTargets(servers, []), [
    'vowen',
    'vowen-slack',
  ])
  assert.deepEqual(
    selectMcpSchemaTargets(servers, ['remote', 'vowen', 'remote']),
    ['remote', 'vowen'],
  )

  assert.throws(
    () => selectMcpSchemaTargets({}, []),
    /No local MCP schema targets found/u,
  )
  assert.throws(
    () => selectMcpSchemaTargets(servers, ['-bad']),
    /Invalid MCP server name: -bad/u,
  )
  assert.throws(
    () => selectMcpSchemaTargets(servers, ['missing']),
    /Unknown MCP server: missing/u,
  )
  assert.throws(
    () =>
      selectMcpSchemaTargets(
        {
          vowen: {
            kind: 'http',
            url: 'https://example.invalid/mcp',
          },
        },
        [],
      ),
    /MCP server vowen is remote/u,
  )
})

test('buildMcpSchemaArgs and mcpSchemaSpawnOptions format save and check modes', () => {
  assert.deepEqual(
    buildMcpSchemaArgs('save', 'vowen', '/repo/.mcp.json', '/tmp/vowen.json'),
    [
      'introspect',
      'vowen',
      '--config',
      '/repo/.mcp.json',
      '--timeout',
      '10000',
      '--out',
      '/tmp/vowen.json',
      '--json',
    ],
  )
  assert.deepEqual(
    buildMcpSchemaArgs('check', 'vowen', '/repo/.mcp.json', '/tmp/vowen.json'),
    [
      'check',
      'vowen',
      '--config',
      '/repo/.mcp.json',
      '--timeout',
      '10000',
      '--against',
      '/tmp/vowen.json',
    ],
  )

  const saveOpts = mcpSchemaSpawnOptions('save')
  assert.equal(saveOpts.cwd, TMP_ROOT)
  assert.equal(saveOpts.localTimeout, 30_000)
  assert.deepEqual(saveOpts.stdio, ['ignore', 'ignore', 'inherit'])

  const checkOpts = mcpSchemaSpawnOptions('check')
  assert.equal(checkOpts.stdio, 'inherit')
})

test('main validates command mode, saves snapshots, checks existing snapshots, and rejects missing snapshots', async t => {
  const originalArgv = process.argv
  const stdoutChunks: string[] = []
  mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stdoutChunks.push(String(chunk))
      return true
    },
  )
  t.after(() => {
    process.argv = originalArgv
    mock.restoreAll()
    mockState.spawnCalls.length = 0
    rmSync(TMP_CACHE_DIR, { recursive: true, force: true })
  })

  writeTempMcpConfig({
    vowen: { command: 'node', args: ['vowen.mjs'] },
  })

  process.argv = ['node', 'schemas.mts', 'bogus']
  await assert.rejects(() => main(), /Invalid MCP schema command/u)

  process.argv = ['node', 'schemas.mts', 'check', 'vowen']
  await assert.rejects(() => main(), /Missing MCP schema snapshot for vowen/u)

  process.argv = ['node', 'schemas.mts', 'save', 'vowen']
  await main()
  assert.equal(existsSync(path.join(TMP_CACHE_DIR, 'mcp-schemas')), true)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(
    mockState.spawnCalls[0]?.command,
    path.join(TMP_ROOT, 'node_modules', '.bin', 'mcp-tada'),
  )
  assert.equal(mockState.spawnCalls[0]?.args[0], 'introspect')
  assert.match(stdoutChunks.join(''), /vowen: MCP schema save completed/u)

  const snapshotPath = path.join(TMP_CACHE_DIR, 'mcp-schemas', 'vowen.json')
  mkdirSync(path.dirname(snapshotPath), { recursive: true })
  writeFileSync(snapshotPath, '{}', 'utf8')

  process.argv = ['node', 'schemas.mts', 'check', 'vowen']
  await main()
  assert.equal(mockState.spawnCalls.length, 2)
  assert.equal(mockState.spawnCalls[1]?.args[0], 'check')
  assert.match(stdoutChunks.join(''), /vowen: MCP schema check completed/u)
})

test('CLI entrypoint responds to --help and executes main via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-schemas-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const helpRes = spawnSync(process.execPath, [SCHEMAS_SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /Usage: pnpm run mcp:schemas:save/u)

  const cliRepo = path.join(dir, 'repo')
  const cliCache = path.join(cliRepo, '.cache', 'vowen')
  mkdirSync(cliRepo, { recursive: true })
  writeFileSync(
    path.join(cliRepo, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        vowen: { command: 'node', args: ['server.mjs'] },
      },
    }),
    'utf8',
  )

  const pathsMock = path.join(dir, 'paths-mock.mjs')
  writeFileSync(
    pathsMock,
    `import path from 'node:path'
export const REPO_ROOT = ${JSON.stringify(cliRepo)}
export const VOWEN_CACHE_DIR = ${JSON.stringify(cliCache)}
export function nodeModulesBinPath(name) {
  return path.join(REPO_ROOT, 'node_modules', '.bin', name)
}
`,
  )
  const childProcessMock = path.join(dir, 'cp-mock.mjs')
  writeFileSync(
    childProcessMock,
    `export async function spawn() {
  return { code: 0, signal: null, stdout: '', stderr: '' }
}
`,
  )
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/mcp/schemas.mts')) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childProcessMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const cliRes = spawnSync(
    process.execPath,
    ['--import', preload, SCHEMAS_SCRIPT_PATH, 'save', 'vowen'],
    { encoding: 'utf8' },
  )
  assert.equal(cliRes.status, 0, cliRes.stderr)
  assert.match(cliRes.stdout, /vowen: MCP schema save completed/u)
})
