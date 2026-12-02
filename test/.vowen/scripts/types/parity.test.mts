import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { sharedTypescriptBinTscPath } from '../../../../.vowen/scripts/paths/util.mts'

interface SpawnCall {
  args: string[]
  command: string
  options: Record<string, unknown>
}

interface ParityMockState {
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: {
      describe: string
      heavyJob?: string
      help: string
      json: string
    }
  }>
  runPreparedTypeCheck: (config: {
    check: () => Promise<number>
    repoDir: string
  }) => Promise<number>
  spawn: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => Promise<{ code: number; stderr?: string; stdout?: string }>
  tsconfigCheckPath: string
}

const tempRepoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-types-parity-'))
mkdirSync(path.join(tempRepoDir, 'node_modules', 'tsrs'), { recursive: true })
writeFileSync(
  path.join(tempRepoDir, 'node_modules', 'tsrs', 'package.json'),
  JSON.stringify({ bin: { tsrs: 'bin/tsrs.mjs' } }),
)

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/types/parity.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.types.parity.mocks')

const state: ParityMockState = {
  isMainModule: () => true,
  repoRoot: tempRepoDir,
  runMainCalls: [],
  runPreparedTypeCheck: async config => await config.check(),
  spawn: async () => ({ code: 0, stderr: '', stdout: '' }),
  tsconfigCheckPath: path.join(
    tempRepoDir,
    '.config/vowen/tsconfig.check.json',
  ),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.types.parity.mocks')]
export async function spawn(command, args, options) {
  return await state.spawn(command, args, options)
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.types.parity.mocks')]
export const REPO_ROOT = state.repoRoot
export const TSCONFIG_CHECK_PATH = state.tsconfigCheckPath
`)

const PREPARE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.types.parity.mocks')]
export async function runPreparedTypeCheck(config) {
  return await state.runPreparedTypeCheck(config)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.types.parity.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.types.parity.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === './prepare.mts') {
        return { shortCircuit: true, url: PREPARE_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
  rmSync(tempRepoDir, { force: true, recursive: true })
})

const parityModule = await import('../../../../.vowen/scripts/types/parity.mts')

test('entrypoint guard registers runTypeParity with SCRIPT_META', async () => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.fn, parityModule.runTypeParity)
  assert.deepEqual(entry.meta, parityModule.SCRIPT_META)
  assert.deepEqual(parityModule.SCRIPT_META, {
    describe: 'compares TypeScript and TSRS checks with shared host admission',
    heavyJob: 'type',
    help: 'Usage: pnpm run type:parity',
    json: 'result',
  })

  state.spawn = async () => ({ code: 0, stderr: '', stdout: '' })
  assert.equal(await entry.fn(), 0)
})

test('normalization helpers normalize paths, compiler lib paths, and line ordering', () => {
  const repoFile = path.join(state.repoRoot, 'src', 'index.ts')
  assert.equal(
    parityModule.normalizeTypescriptLibraryPath(
      '/repo/node_modules/.pnpm/x/node_modules/@typescript/typescript-darwin-arm64/lib/lib.es5.d.ts',
    ),
    '<compiler-lib>/lib.es5.d.ts',
  )
  assert.equal(
    parityModule.normalizeTypescriptLibraryPath('/repo/src/index.ts'),
    '/repo/src/index.ts',
  )
  assert.equal(
    parityModule.normalizeTsrsLibraryPath(
      '/repo/node_modules/@tsrs/darwin-arm64/lib.d.ts',
    ),
    '<compiler-lib>/lib.d.ts',
  )
  assert.equal(
    parityModule.normalizeTsrsLibraryPath('/repo/src/index.ts'),
    '/repo/src/index.ts',
  )

  assert.equal(
    parityModule.normalizeCompilerOutputLine(
      `${repoFile}:1:1 - error TS1005: ';' expected.`,
    ),
    "<repo>/src/index.ts:1:1 - error TS1005: ';' expected.",
  )

  const output = [
    '',
    '/x/node_modules/@typescript/typescript-linux-x64/lib/lib.dom.d.ts',
    `${repoFile}`,
    '/x/node_modules/@tsrs/linux-x64/lib.es2022.d.ts',
    '',
  ].join('\r\n')
  assert.deepEqual(parityModule.normalizeCompilerOutput(output), [
    '<compiler-lib>/lib.dom.d.ts',
    '<compiler-lib>/lib.es2022.d.ts',
    '<repo>/src/index.ts',
  ])
})

test('compilerResultsMatch compares exit codes and normalized output', () => {
  const tsOutput = [
    `${path.join(state.repoRoot, 'b.ts')}`,
    '/a/node_modules/@typescript/typescript-darwin-arm64/lib/lib.esnext.d.ts',
    `${path.join(state.repoRoot, 'a.ts')}`,
  ].join('\n')
  const tsrsOutput = [
    `${path.join(state.repoRoot, 'a.ts')}`,
    '/b/node_modules/@tsrs/darwin-arm64/lib.esnext.d.ts',
    `${path.join(state.repoRoot, 'b.ts')}`,
  ].join('\r\n')

  assert.equal(
    parityModule.compilerResultsMatch(
      { code: 0, output: tsOutput },
      { code: 0, output: tsrsOutput },
    ),
    true,
  )
  assert.equal(
    parityModule.compilerResultsMatch(
      { code: 0, output: tsOutput },
      { code: 1, output: tsrsOutput },
    ),
    false,
  )
  assert.equal(
    parityModule.compilerResultsMatch(
      { code: 2, output: 'error A' },
      { code: 2, output: 'error B' },
    ),
    false,
  )
})

test('resolveTsrsLauncher resolves string and object bin manifests and validates errors', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tsrs-launcher-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const manifestDir = path.join(dir, 'node_modules', 'tsrs')
  mkdirSync(manifestDir, { recursive: true })
  writeFileSync(
    path.join(manifestDir, 'package.json'),
    JSON.stringify({ bin: { tsrs: './dist/cli.mjs' } }),
  )

  assert.equal(
    parityModule.resolveTsrsLauncher(dir),
    path.resolve(manifestDir, './dist/cli.mjs'),
  )
  assert.equal(
    parityModule.resolveTsrsLauncher(dir, {
      readManifest: () => JSON.stringify({ bin: 'bin/tsrs.js' }),
    }),
    path.resolve(manifestDir, 'bin/tsrs.js'),
  )

  assert.throws(
    () =>
      parityModule.resolveTsrsLauncher(dir, {
        readManifest: () => JSON.stringify(null),
      }),
    /TSRS package metadata has no bin entry/,
  )
  assert.throws(
    () =>
      parityModule.resolveTsrsLauncher(dir, {
        readManifest: () => JSON.stringify({ name: 'tsrs' }),
      }),
    /TSRS package metadata has no bin entry/,
  )
  assert.throws(
    () =>
      parityModule.resolveTsrsLauncher(dir, {
        readManifest: () => JSON.stringify({ bin: null }),
      }),
    /TSRS package metadata has no tsrs launcher/,
  )
  assert.throws(
    () =>
      parityModule.resolveTsrsLauncher(dir, {
        readManifest: () => JSON.stringify({ bin: { other: 'a.js' } }),
      }),
    /TSRS package metadata has no tsrs launcher/,
  )
  assert.throws(
    () =>
      parityModule.resolveTsrsLauncher(dir, {
        readManifest: () => JSON.stringify({ bin: { tsrs: '' } }),
      }),
    /TSRS package metadata has no tsrs launcher/,
  )
})

test('runTypeParity spawns tsc and tsrs, returns matching codes, and reports mismatches', async t => {
  const spawnCalls: SpawnCall[] = []
  const preparedRepoDirs: string[] = []
  const expectedArgs = [
    '--noEmit',
    '--listFiles',
    '-p',
    state.tsconfigCheckPath,
    '--pretty',
    'false',
  ]
  const expectedTsrsLauncher = path.resolve(
    tempRepoDir,
    'node_modules',
    'tsrs',
    'bin/tsrs.mjs',
  )

  state.runPreparedTypeCheck = async config => {
    preparedRepoDirs.push(config.repoDir)
    return await config.check()
  }
  state.spawn = async (command, args, options) => {
    spawnCalls.push({ args, command, options })
    if (args[0] === sharedTypescriptBinTscPath('node_modules')) {
      return { code: 2, stderr: 'err', stdout: 'out' }
    }
    return { code: 2, stderr: 'err', stdout: 'out' }
  }

  const matchingCode = await parityModule.runTypeParity()
  assert.equal(matchingCode, 2)
  assert.deepEqual(preparedRepoDirs, [tempRepoDir])
  assert.deepEqual(spawnCalls, [
    {
      args: [sharedTypescriptBinTscPath('node_modules'), ...expectedArgs],
      command: process.execPath,
      options: {
        cwd: tempRepoDir,
        stdio: 'pipe',
        stdioString: true,
        throws: false,
      },
    },
    {
      args: [expectedTsrsLauncher, ...expectedArgs],
      command: process.execPath,
      options: {
        cwd: tempRepoDir,
        stdio: 'pipe',
        stdioString: true,
        throws: false,
      },
    },
  ])

  const stderrChunks: string[] = []
  const writeMock = t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    },
  )

  let callIndex = 0
  state.spawn = async () => {
    callIndex += 1
    if (callIndex === 1) {
      return { code: 0 }
    }
    return { code: 1 }
  }

  const mismatchCode = await parityModule.runTypeParity()
  assert.equal(mismatchCode, 1)
  assert.equal(writeMock.mock.callCount(), 3)
  assert.match(
    stderrChunks[0] ?? '',
    /TypeScript and TSRS diagnostics differ\./,
  )
  assert.match(stderrChunks[1] ?? '', /TypeScript \(0\):/)
  assert.match(stderrChunks[2] ?? '', /TSRS \(1\):/)
})

test('CLI entrypoint responds to --describe --json, --help, and runTypeParity via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-types-parity-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(parsed.name, 'parity.mts')
  assert.equal(
    parsed.description,
    'compares TypeScript and TSRS checks with shared host admission',
  )

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run type:parity/)

  mkdirSync(path.join(dir, 'node_modules', 'tsrs'), { recursive: true })
  writeFileSync(
    path.join(dir, 'node_modules', 'tsrs', 'package.json'),
    JSON.stringify({ bin: 'bin/tsrs.mjs' }),
  )

  const mockPaths = path.join(dir, 'mock-paths.mjs')
  const mockPrepare = path.join(dir, 'mock-prepare.mjs')
  const mockChildProcess = path.join(dir, 'mock-child-process.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    mockPaths,
    `export const REPO_ROOT = ${JSON.stringify(dir)}
export const TSCONFIG_CHECK_PATH = ${JSON.stringify(path.join(dir, 'tsconfig.check.json'))}
`,
  )
  writeFileSync(
    mockPrepare,
    `export async function runPreparedTypeCheck(config) {
  return await config.check()
}
`,
  )
  writeFileSync(
    mockChildProcess,
    `export async function spawn() {
  return { code: 0, stdout: 'ok.ts\\n', stderr: '' }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ${JSON.stringify(SCRIPT_URL)}) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockPaths).href)} }
      }
      if (specifier === './prepare.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockPrepare).href)} }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockChildProcess).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const run = spawnSync(process.execPath, ['--import', preload, SCRIPT_PATH], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(run.status, 0, run.stderr)
})
