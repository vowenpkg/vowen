import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { withEnvSync } from '../../../../../.vowen/scripts/env/rewire.mts'

interface PgbotMockState {
  isMainModule: boolean
  runMainCalls: Array<{ fn: () => Promise<unknown>; meta: unknown }>
  scriptArgs: string[]
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnImpl: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{ code?: number | null; signal?: string | null }>
}

const MOCK_KEY = Symbol.for('vowen.mcp.pgbot.run.test.mocks')
const mockState: PgbotMockState = {
  isMainModule: true,
  runMainCalls: [],
  scriptArgs: [],
  spawnCalls: [],
  spawnImpl: async () => ({ code: 0 }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const RUN_PATH = fileURLToPath(
  new URL('../../../../../.vowen/scripts/mcp/pgbot/run.mts', import.meta.url),
)
const RUN_URL = pathToFileURL(RUN_PATH).href
const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const CHILD_PROCESS_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/child-process.mts',
)
const SCRIPT_OUT_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/script-output.mts',
)
const IS_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/is-main-module.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/main/run.mts',
)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CHILD_PROCESS_URL) {
        return { shortCircuit: true, url: 'mock:pgbot-child-process' }
      }
      if (resolved.url === SCRIPT_OUT_URL) {
        return { shortCircuit: true, url: 'mock:pgbot-script-output' }
      }
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:pgbot-is-main' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:pgbot-run-main' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:pgbot-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.mcp.pgbot.run.test.mocks')]
          export async function spawn(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:pgbot-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { scriptStdio } from ${JSON.stringify(SCRIPT_OUT_URL)}
          const state = globalThis[Symbol.for('vowen.mcp.pgbot.run.test.mocks')]
          export { scriptStdio }
          export function getScriptArgs() { return state.scriptArgs }
        `,
      }
    }
    if (url === 'mock:pgbot-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.mcp.pgbot.run.test.mocks')]
          export function isMainModule() { return state.isMainModule }
        `,
      }
    }
    if (url === 'mock:pgbot-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.mcp.pgbot.run.test.mocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const pgbotMod = await import('../../../../../.vowen/scripts/mcp/pgbot/run.mts')

test.after(() => {
  hooks.deregister()
})

function captureStderr(t: test.TestContext): string[] {
  const chunks: string[] = []
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    chunks.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(),
    )
    return true
  })
  return chunks
}

test('top-level entrypoint registers main() via runMain when isMainModule is true', async t => {
  captureStderr(t)
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]?.meta, pgbotMod.SCRIPT_META)

  mockState.scriptArgs = ['--unexpected']
  const exitCode = await mockState.runMainCalls[0]?.fn()
  assert.equal(exitCode, 2)
})

test('pgbotExternalToolsPath and pgbotExecutableName resolve paths and platform binaries', () => {
  assert.equal(
    pgbotMod
      .pgbotExternalToolsPath()
      .endsWith(path.join('.vowen', 'scripts', 'setup', 'external-tools.json')),
    true,
  )
  assert.equal(
    pgbotMod.pgbotExternalToolsPath({
      metaUrl: 'file:///repo/.vowen/scripts/mcp/pgbot/run.mts',
    }),
    path.normalize('/repo/.vowen/scripts/setup/external-tools.json'),
  )

  assert.equal(pgbotMod.pgbotExecutableName({ platform: 'win32' }), 'pgbot.exe')
  assert.equal(
    pgbotMod.pgbotExecutableName({ binaryName: 'custom', platform: 'win32' }),
    'custom.exe',
  )
  assert.equal(pgbotMod.pgbotExecutableName({ platform: 'linux' }), 'pgbot')
  assert.equal(
    pgbotMod.pgbotExecutableName(),
    pgbotMod.PGBOT_TOOL === 'pgbot'
      ? process.platform === 'win32'
        ? 'pgbot.exe'
        : 'pgbot'
      : 'pgbot',
  )
})

test('parsePgbotPin and readPgbotPin parse valid manifests and reject incomplete pins', () => {
  const realPin = pgbotMod.readPgbotPin()
  assert.equal(realPin.binaryName, 'pgbot')
  assert.ok(realPin.version.length > 0)

  const customPin = pgbotMod.readPgbotPin({
    manifestPath: '/fake/external-tools.json',
    readFile: () =>
      JSON.stringify({
        tools: { pgbot: { binaryName: 'pgbot-bin', version: '1.2.3' } },
      }),
  })
  assert.deepEqual(customPin, { binaryName: 'pgbot-bin', version: '1.2.3' })

  assert.throws(
    () => pgbotMod.parsePgbotPin('{}'),
    /Where: external-tools\.json tools\.pgbot\./,
  )
  assert.throws(
    () =>
      pgbotMod.parsePgbotPin(
        JSON.stringify({
          tools: { pgbot: { binaryName: 'pgbot', version: '' } },
        }),
        { manifestPath: '/custom/tools.json' },
      ),
    /Where: \/custom\/tools\.json tools\.pgbot\./,
  )
  assert.throws(
    () =>
      pgbotMod.parsePgbotPin(
        JSON.stringify({
          tools: { pgbot: { binaryName: 42, version: '1.0.0' } },
        }),
      ),
    /pgbot external tool pin is incomplete/,
  )
})

test('resolvePgbotExecutable checks rack path existence', () => {
  const resolved = pgbotMod.resolvePgbotExecutable({
    exists: filePath => filePath.endsWith(path.join('0.8.1', 'pgbot')),
    pin: { binaryName: 'pgbot', version: '0.8.1' },
    platform: 'linux',
    rackToolDir: ({ tool, version }) => path.join('/rack', tool, version),
  })
  assert.equal(resolved, path.join('/rack', 'pgbot', '0.8.1', 'pgbot'))

  const missing = pgbotMod.resolvePgbotExecutable({
    exists: () => false,
    pin: { binaryName: 'pgbot', version: '0.8.1' },
    platform: 'darwin',
    rackToolDir: ({ tool, version }) => path.join('/rack', tool, version),
  })
  assert.equal(missing, undefined)

  // Default options path also runs safely without mutating the workspace.
  const defaultResolved = pgbotMod.resolvePgbotExecutable()
  assert.ok(
    defaultResolved === undefined || typeof defaultResolved === 'string',
  )
})

test('pgbotChildEnv maps POSTGRES_URL and DATABASE_URL cleanly', () => {
  assert.deepEqual(
    pgbotMod.pgbotChildEnv({
      baseEnv: { PATH: '/usr/bin' },
      getEnv: key =>
        key === 'POSTGRES_URL'
          ? 'postgres://primary'
          : key === 'DATABASE_URL'
            ? 'postgres://fallback'
            : undefined,
    }),
    { PATH: '/usr/bin', DATABASE_URL: 'postgres://primary' },
  )

  assert.deepEqual(
    pgbotMod.pgbotChildEnv({
      baseEnv: { PATH: '/usr/bin' },
      getEnv: key =>
        key === 'DATABASE_URL' ? 'postgres://fallback' : undefined,
    }),
    { PATH: '/usr/bin', DATABASE_URL: 'postgres://fallback' },
  )

  assert.deepEqual(
    pgbotMod.pgbotChildEnv({
      baseEnv: { PATH: '/usr/bin' },
      getEnv: () => undefined,
    }),
    { PATH: '/usr/bin' },
  )

  withEnvSync({ POSTGRES_URL: 'postgres://from-rewire' }, () => {
    const env = pgbotMod.pgbotChildEnv()
    assert.equal(env['DATABASE_URL'], 'postgres://from-rewire')
  })
})

test('launchPgbotMcp handles missing binary, exit codes, signals, null status, and spawn errors', async t => {
  const stderr = captureStderr(t)

  assert.equal(
    await pgbotMod.launchPgbotMcp({
      resolveExecutable: () => undefined,
    }),
    1,
  )
  assert.match(stderr.join(''), /pgbot is not installed/)

  stderr.length = 0
  assert.equal(
    await pgbotMod.launchPgbotMcp({
      env: { DATABASE_URL: 'postgres://test' },
      executable: '/fake/pgbot',
      spawnPgbot: async () => ({ code: 0 }),
    }),
    0,
  )

  assert.equal(
    await pgbotMod.launchPgbotMcp({
      env: { DATABASE_URL: 'postgres://test' },
      executable: '/fake/pgbot',
      spawnPgbot: async () => ({ code: 4 }),
    }),
    4,
  )

  stderr.length = 0
  assert.equal(
    await pgbotMod.launchPgbotMcp({
      env: { DATABASE_URL: 'postgres://test' },
      executable: '/fake/pgbot',
      spawnPgbot: async () => ({ signal: 'SIGTERM' }),
    }),
    1,
  )
  assert.match(stderr.join(''), /stopped by a signal/)

  assert.equal(
    await pgbotMod.launchPgbotMcp({
      env: { DATABASE_URL: 'postgres://test' },
      executable: '/fake/pgbot',
      spawnPgbot: async () => ({}),
    }),
    0,
  )

  stderr.length = 0
  assert.equal(
    await pgbotMod.launchPgbotMcp({
      env: { DATABASE_URL: 'postgres://test' },
      executable: '/fake/pgbot',
      spawnPgbot: async () => {
        throw new Error('ENOENT')
      },
    }),
    1,
  )
  assert.match(stderr.join(''), /could not start the pgbot MCP server/)
})

test('main() rejects extra flags and delegates empty args to launchPgbotMcp using default spawn', async t => {
  const stderr = captureStderr(t)

  assert.equal(await pgbotMod.main({ argv: ['--bad-flag'] }), 2)
  assert.match(stderr.join(''), /unsupported server flag/)

  mockState.scriptArgs = []
  mockState.spawnCalls = []
  mockState.spawnImpl = async () => ({ code: 0 })
  // Stub existsSync indirectly isn't needed when executable comes from launchPgbotMcp,
  // but calling main() with empty argv exercises getScriptArgs() and launchPgbotMcp().
  const code = await pgbotMod.main()
  assert.ok(code === 0 || code === 1)
})

test('launchPgbotMcp exercises default spawn import with explicit executable', async () => {
  mockState.spawnCalls = []
  mockState.spawnImpl = async () => ({ code: 0 })
  const code = await pgbotMod.launchPgbotMcp({
    executable: '/fake/bin/pgbot',
  })
  assert.equal(code, 0)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]?.command, '/fake/bin/pgbot')
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['mcp'])
})

test('CLI entrypoint responds to --describe --json in isolated child process', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pgbot-cli-'))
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
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const manifest = JSON.parse(cliRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.equal(manifest.description, pgbotMod.SCRIPT_META.describe)
})
