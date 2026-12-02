import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  NAPI_TARGETS,
  NAPI_TARGETS_DEFAULT,
} from '../../../../.vowen/scripts/util/napi-targets.mts'

interface NapiMatrixMockState {
  isMainModule: boolean
  runMainCalls: Array<{ fn: () => void; meta: unknown }>
  vowenConfig: { value: Record<string, unknown> } | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.registryNapiMatrixMocks')
const mockState: NapiMatrixMockState = {
  isMainModule: true,
  runMainCalls: [],
  vowenConfig: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (rel: string): string =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const NAPI_MATRIX_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/registry/napi-matrix.mts',
    import.meta.url,
  ),
)
const NAPI_MATRIX_URL = pathToFileURL(NAPI_MATRIX_PATH).href
const IS_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/is-main-module.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/main/run.mts',
)
const PATHS_URL = resolveUrl('../../../../.vowen/scripts/paths.mts')

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === NAPI_MATRIX_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:napi-is-main' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:napi-run-main' }
      }
      if (resolved.url === PATHS_URL) {
        return { shortCircuit: true, url: 'mock:napi-paths' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:napi-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNapiMatrixMocks')]
          export function isMainModule() {
            return state.isMainModule
          }
        `,
      }
    }
    if (url === 'mock:napi-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNapiMatrixMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:napi-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNapiMatrixMocks')]
          export function loadVowenConfig() {
            return state.vowenConfig
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  NAPI_TARGET_DEFAULT_RUNNER,
  buildNapiMatrix,
  napiPlatformId,
  resolveRepoNapiMatrix,
} = await import('../../../../.vowen/scripts/registry/napi-matrix.mts')

test.after(() => {
  hooks.deregister()
})

test('NAPI_TARGET_DEFAULT_RUNNER covers every native NAPI_TARGETS entry', () => {
  for (const target of NAPI_TARGETS) {
    if (target === 'wasm32-wasi') {
      continue
    }
    assert.equal(typeof NAPI_TARGET_DEFAULT_RUNNER[target], 'string')
    assert.ok(NAPI_TARGET_DEFAULT_RUNNER[target].length > 0)
  }
})

test('napiPlatformId strips -gnu and -msvc suffixes and shortens win32 to win', () => {
  assert.equal(napiPlatformId('darwin-arm64'), 'darwin-arm64')
  assert.equal(napiPlatformId('darwin-x64'), 'darwin-x64')
  assert.equal(napiPlatformId('linux-arm64-gnu'), 'linux-arm64')
  assert.equal(napiPlatformId('linux-arm64-musl'), 'linux-arm64-musl')
  assert.equal(napiPlatformId('linux-x64-gnu'), 'linux-x64')
  assert.equal(napiPlatformId('linux-x64-musl'), 'linux-x64-musl')
  assert.equal(napiPlatformId('win32-arm64-msvc'), 'win-arm64')
  assert.equal(napiPlatformId('win32-x64-msvc'), 'win-x64')
})

test('buildNapiMatrix uses default targets and preserves canonical NAPI_TARGETS order', () => {
  const defaults = buildNapiMatrix()
  assert.deepEqual(
    defaults.include.map(entry => entry.target),
    [...NAPI_TARGETS_DEFAULT],
  )
  assert.equal(
    defaults.include.every(entry => entry.customBuild === false),
    true,
  )

  const custom = buildNapiMatrix({
    customBuild: true,
    runnerOverrides: { 'darwin-x64': 'macos-custom' },
    targets: [
      'win32-arm64-msvc',
      'wasm32-wasi',
      'linux-x64-musl',
      'darwin-x64',
    ],
  })
  assert.deepEqual(custom, {
    include: [
      {
        customBuild: true,
        platformId: 'darwin-x64',
        runner: 'macos-custom',
        target: 'darwin-x64',
      },
      {
        customBuild: true,
        platformId: 'linux-x64-musl',
        runner: NAPI_TARGET_DEFAULT_RUNNER['linux-x64-musl'],
        target: 'linux-x64-musl',
      },
      {
        customBuild: true,
        platformId: 'win-arm64',
        runner: NAPI_TARGET_DEFAULT_RUNNER['win32-arm64-msvc'],
        target: 'win32-arm64-msvc',
      },
    ],
  })
})

test('resolveRepoNapiMatrix handles absent, malformed, and configured napi blocks', t => {
  t.after(() => {
    mockState.vowenConfig = undefined
  })

  mockState.vowenConfig = undefined
  assert.deepEqual(resolveRepoNapiMatrix(), { include: [] })

  mockState.vowenConfig = {
    value: {
      napi: {
        platforms: ['linux-x64-gnu'],
      },
    },
  }
  assert.deepEqual(resolveRepoNapiMatrix(), {
    include: [
      {
        customBuild: false,
        platformId: 'linux-x64',
        runner: NAPI_TARGET_DEFAULT_RUNNER['linux-x64-gnu'],
        target: 'linux-x64-gnu',
      },
    ],
  })

  assert.deepEqual(resolveRepoNapiMatrix({ readConfig: () => undefined }), {
    include: [],
  })
  assert.deepEqual(resolveRepoNapiMatrix({ readConfig: () => ({}) }), {
    include: [],
  })
  assert.deepEqual(
    resolveRepoNapiMatrix({
      readConfig: () => ({
        napi: { platforms: 'not-an-array', runners: null },
      }),
    }),
    { include: [] },
  )
  assert.deepEqual(
    resolveRepoNapiMatrix({
      readConfig: () => ({
        napi: {
          buildScript: 'node scripts/build.mjs',
          platforms: [
            'win32-x64-msvc',
            'unknown-target',
            'wasm32-wasi',
            'darwin-arm64',
          ],
          runners: { 'darwin-arm64': 'macos-custom-arm' },
        },
      }),
    }),
    {
      include: [
        {
          customBuild: true,
          platformId: 'darwin-arm64',
          runner: 'macos-custom-arm',
          target: 'darwin-arm64',
        },
        {
          customBuild: true,
          platformId: 'win-x64',
          runner: NAPI_TARGET_DEFAULT_RUNNER['win32-x64-msvc'],
          target: 'win32-x64-msvc',
        },
      ],
    },
  )
})

test('entrypoint registers runMain handler and handles --print-matrix branches', t => {
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.deepEqual(entry.meta, {
    describe:
      'derives the canonical GitHub Actions build matrix for a repo napi addon target set',
    help: `Usage: node .vowen/scripts/registry/napi-matrix.mts [flags]

  --print-matrix  emit the repo matrix as single-line JSON for $GITHUB_OUTPUT`,
    json: 'native',
  })

  const origArgv = process.argv
  const origExitCode = process.exitCode
  const origStdoutWrite = process.stdout.write.bind(process.stdout)
  const origStderrWrite = process.stderr.write.bind(process.stderr)
  let stdout = ''
  let stderr = ''

  t.after(() => {
    process.argv = origArgv
    process.exitCode = origExitCode
    process.stdout.write = origStdoutWrite
    process.stderr.write = origStderrWrite
    mockState.vowenConfig = undefined
  })

  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk)
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk)
    return true
  }) as typeof process.stderr.write

  // Without --print-matrix: no-op.
  process.argv = ['node', NAPI_MATRIX_PATH]
  process.exitCode = undefined
  entry.fn()
  assert.equal(stdout, '')
  assert.equal(stderr, '')
  assert.equal(process.exitCode, undefined)

  // With --print-matrix and empty platforms: writes stderr and sets exitCode 1.
  process.argv = ['node', NAPI_MATRIX_PATH, '--print-matrix']
  mockState.vowenConfig = undefined
  entry.fn()
  assert.equal(stdout, '')
  assert.match(stderr, /no recognized napi\.platforms/)
  assert.equal(process.exitCode, 1)

  // With --print-matrix and valid platforms: writes single-line JSON.
  stderr = ''
  process.exitCode = undefined
  mockState.vowenConfig = {
    value: { napi: { platforms: ['darwin-arm64'] } },
  }
  entry.fn()
  assert.equal(stderr, '')
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(JSON.parse(stdout), {
    include: [
      {
        customBuild: false,
        platformId: 'darwin-arm64',
        runner: NAPI_TARGET_DEFAULT_RUNNER['darwin-arm64'],
        target: 'darwin-arm64',
      },
    ],
  })
})

test('CLI subprocess supports --describe --json and --print-matrix via --import hooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'napi-matrix-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ${JSON.stringify(NAPI_MATRIX_URL)}) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === ${JSON.stringify(PATHS_URL)}) {
        return { shortCircuit: true, url: 'mock:cli-paths' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export function loadVowenConfig() {
          return process.env.MOCK_NAPI_PLATFORMS
            ? { value: { napi: { platforms: JSON.parse(process.env.MOCK_NAPI_PLATFORMS) } } }
            : undefined
        }\`,
      }
    }
    return nextLoad(url, context)
  },
})\n`,
  )

  const described = spawnSync(
    process.execPath,
    [NAPI_MATRIX_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(described.status, 0, described.stderr)
  const manifest = JSON.parse(described.stdout) as { description: string }
  assert.match(manifest.description, /GitHub Actions build matrix/)

  const okCli = spawnSync(
    process.execPath,
    ['--import', preload, NAPI_MATRIX_PATH, '--print-matrix'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        MOCK_NAPI_PLATFORMS: JSON.stringify(['linux-x64-gnu']),
      },
    },
  )
  assert.equal(okCli.status, 0, okCli.stderr)
  assert.equal(
    okCli.stdout,
    JSON.stringify({
      include: [
        {
          customBuild: false,
          platformId: 'linux-x64',
          runner: NAPI_TARGET_DEFAULT_RUNNER['linux-x64-gnu'],
          target: 'linux-x64-gnu',
        },
      ],
    }),
  )

  const failCli = spawnSync(
    process.execPath,
    ['--import', preload, NAPI_MATRIX_PATH, '--print-matrix'],
    {
      encoding: 'utf8',
      env: { ...process.env, MOCK_NAPI_PLATFORMS: '' },
    },
  )
  assert.equal(failCli.status, 1)
  assert.match(failCli.stderr, /no recognized napi\.platforms/)
})
