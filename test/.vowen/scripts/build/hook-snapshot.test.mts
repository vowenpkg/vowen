import assert from 'node:assert/strict'
import { spawnSync as realSpawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnResult {
  error?: Error | undefined
  signal?: string | null | undefined
  status: number | null
  stderr?: string | undefined
}

interface HookSnapshotMockState {
  calls: Array<{ args: unknown[]; fn: string }>
  hasSource: boolean
  logs: Array<{ level: 'error' | 'log'; message: string }>
  prunedKeep: string[]
  repoRoot: string
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => SpawnResult
  win32: boolean
}

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-hook-snapshot-test-'),
)
writeFileSync(path.join(tempRepoRoot, '.node-version'), '26.12.0\n', 'utf8')

const MOCK_KEY = Symbol.for('vowen.test.hookSnapshotMocks')
const mockState: HookSnapshotMockState = {
  calls: [],
  hasSource: true,
  logs: [],
  prunedKeep: [],
  repoRoot: tempRepoRoot,
  spawnCalls: [],
  spawnHandler: () => ({ status: 0 }),
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:hs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const root = globalThis[Symbol.for('vowen.test.hookSnapshotMocks')].repoRoot
          export const REPO_ROOT = root
          export const CATALOG_VOWEN_HOOKS_DIR = path.join(root, 'catalog', 'hooks')
          export const DISPATCH_TABLE_EXCLUDED_PATH = path.join(root, 'hooks', '_shared', 'dispatch-table.excluded.generated.mts')
          export const DISPATCH_TABLE_SNAPSHOT_PATH = path.join(root, 'hooks', '_shared', 'dispatch-table.snapshot.generated.mts')
          export const EXCLUDED_BUNDLE_PATH = path.join(root, 'hooks', '_shared', '_dist', 'vowen-pack.excluded.generated.cjs')
          export const SNAPSHOT_BUNDLE_PATH = path.join(root, 'hooks', '_shared', '_dist', 'vowen-pack.snapshot.generated.cjs')
          export const HOOK_SNAPSHOT_BLOB_PATH = path.join(root, '.cache', 'vowen', 'hook-dispatch.blob')
        `,
      }
    }
    if (url === 'mock:hs-paths-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          export const sharedNodeModulesBinRolldownPath = root => path.join(root, 'node_modules', '.bin', 'rolldown')
          export const sharedTemplateBaseClaudeHooksVowenPath = root => path.join(root, 'template', 'base', 'universal', '.claude', 'hooks', 'vowen')
        `,
      }
    }
    if (url === 'mock:hs-hook-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.hookSnapshotMocks')]
          export const DISPATCH_DIR = path.join(state.repoRoot, 'hooks', '_shared')
          export const DISPATCH_TABLE_PATH = path.join(DISPATCH_DIR, 'dispatch-table.generated.mts')
          export const VOWEN_HOOKS_DIR = path.join(state.repoRoot, 'hooks')
          export const generateDispatchTableSource = (dir, variant) => {
            state.calls.push({ fn: 'generateDispatchTableSource', args: [dir, variant] })
            return '// generated ' + String(variant ?? 'full')
          }
          export const writeTemplateDispatchTables = opts => {
            state.calls.push({ fn: 'writeTemplateDispatchTables', args: [opts] })
          }
        `,
      }
    }
    if (url === 'mock:hs-generated-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookSnapshotMocks')]
          export const writeGeneratedOutput = (filePath, content) => {
            state.calls.push({ fn: 'writeGeneratedOutput', args: [filePath, content] })
          }
          export const retireGeneratedOutput = filePath => {
            state.calls.push({ fn: 'retireGeneratedOutput', args: [filePath] })
          }
        `,
      }
    }
    if (url === 'mock:hs-validators') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookSnapshotMocks')]
          export const writeHookValidators = () => {
            state.calls.push({ fn: 'writeHookValidators', args: [] })
          }
        `,
      }
    }
    if (url === 'mock:hs-pricing') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookSnapshotMocks')]
          export const bakePricingModule = () => {
            state.calls.push({ fn: 'bakePricingModule', args: [] })
          }
        `,
      }
    }
    if (url === 'mock:hs-pack-version') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookSnapshotMocks')]
          export const bakePackVersion = () => {
            state.calls.push({ fn: 'bakePackVersion', args: [] })
          }
        `,
      }
    }
    if (url === 'mock:hs-source-present') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookSnapshotMocks')]
          export const hasVowenHookSource = () => state.hasSource
        `,
      }
    }
    if (url === 'mock:hs-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookSnapshotMocks')]
          export const isWin32 = () => state.win32
        `,
      }
    }
    if (url === 'mock:hs-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookSnapshotMocks')]
          export const getScriptLogger = () => ({
            log: message => state.logs.push({ level: 'log', message }),
            error: message => state.logs.push({ level: 'error', message }),
          })
          export const scriptStdio = stdio => stdio
        `,
      }
    }
    if (url === 'mock:hs-safe') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { rmSync } from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.hookSnapshotMocks')]
          export const safeDeleteSync = target => {
            state.calls.push({ fn: 'safeDeleteSync', args: [target] })
            rmSync(target, { force: true })
          }
        `,
      }
    }
    if (url === 'mock:hs-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookSnapshotMocks')]
          export const spawnSync = (command, args = [], options = {}) => {
            state.spawnCalls.push({ args, command, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:hs-module') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.hookSnapshotMocks')]
          export const createRequire = () => id => {
            state.calls.push({ fn: 'require', args: [id] })
            return {
              blobPath: (entryId, sourceHash) =>
                path.join(state.repoRoot, '.cache', 'blobs', entryId + '-' + sourceHash + '.blob'),
              pruneStaleBlobs: keep => {
                state.prunedKeep.push(keep)
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/build/hook-snapshot.mts')
    ) {
      const mapping: Record<string, string> = {
        '../constants/platform.mts': 'mock:hs-platform',
        '../fs/safe.mts': 'mock:hs-safe',
        '../gen/generated-output.mts': 'mock:hs-generated-output',
        '../gen/hook-dispatch.mts': 'mock:hs-hook-dispatch',
        '../gen/hook-validators.mts': 'mock:hs-validators',
        '../gen/model-pricing-module.mts': 'mock:hs-pricing',
        '../gen/vowen-pack-version.mts': 'mock:hs-pack-version',
        '../member/vowen-source-present.mts': 'mock:hs-source-present',
        '../paths.mts': 'mock:hs-paths',
        '../paths/util.mts': 'mock:hs-paths-util',
        '../process/script-output.mts': 'mock:hs-script-output',
        'node:child_process': 'mock:hs-child-process',
        'node:module': 'mock:hs-module',
      }
      const target = mapping[specifier]
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildShippedSnapshotPacks,
  classifySpawnOutcome,
  computeSourceHash,
  main,
} = await import('../../../../.vowen/scripts/build/hook-snapshot.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepoRoot, { force: true, recursive: true })
})

function clearMockState(): void {
  process.exitCode = undefined
  mockState.calls.length = 0
  mockState.logs.length = 0
  mockState.prunedKeep.length = 0
  mockState.spawnCalls.length = 0
  mockState.hasSource = true
  mockState.win32 = false
  mockState.spawnHandler = () => ({ status: 0 })

  for (const sub of ['hooks', 'node_modules', '.cache', 'template']) {
    rmSync(path.join(tempRepoRoot, sub), { force: true, recursive: true })
  }
}

function resetState(t: test.TestContext): void {
  const prevExitCode = process.exitCode
  clearMockState()

  t.after(() => {
    process.exitCode = prevExitCode
  })
}

function createRolldownBin(): string {
  const bin = path.join(tempRepoRoot, 'node_modules', '.bin', 'rolldown')
  mkdirSync(path.dirname(bin), { recursive: true })
  writeFileSync(bin, '', 'utf8')
  return bin
}

function templateDistDir(): string {
  return path.join(
    tempRepoRoot,
    'template',
    'base',
    'universal',
    '.claude',
    'hooks',
    'vowen',
    '_dist',
  )
}

function excludedBundlePath(): string {
  return path.join(
    tempRepoRoot,
    'hooks',
    '_shared',
    '_dist',
    'vowen-pack.excluded.generated.cjs',
  )
}

function snapshotBundlePath(): string {
  return path.join(
    tempRepoRoot,
    'hooks',
    '_shared',
    '_dist',
    'vowen-pack.snapshot.generated.cjs',
  )
}

test('computeSourceHash returns deterministic 16-char sha256 prefix', () => {
  const h1 = computeSourceHash('hello world')
  const h2 = computeSourceHash(Buffer.from('hello world'))
  assert.equal(h1.length, 16)
  assert.equal(h1, h2)
  assert.notEqual(h1, computeSourceHash('other'))
})

test('classifySpawnOutcome checks both zero exit status and output existence', () => {
  assert.deepEqual(
    classifySpawnOutcome({ exitStatus: 0, outputExists: true }),
    { ok: true },
  )
  assert.deepEqual(
    classifySpawnOutcome({ exitStatus: 1, outputExists: true }),
    { ok: false },
  )
  assert.deepEqual(
    classifySpawnOutcome({ exitStatus: 0, outputExists: false }),
    { ok: false },
  )
  assert.deepEqual(
    classifySpawnOutcome({ exitStatus: null, outputExists: true }),
    { ok: false },
  )
})

test('main skips snapshot build when no vowen hook source exists', t => {
  resetState(t)
  mockState.hasSource = false

  main()

  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs.length, 1)
  assert.match(mockState.logs[0]!.message, /bundle-only.*skipping/)
  assert.equal(mockState.spawnCalls.length, 0)
})

test('main fails with exit code 2 when rolldown binary is missing', t => {
  resetState(t)

  main()

  assert.equal(process.exitCode, 2)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('rolldown not found'),
    ),
  )
  assert.equal(
    mockState.calls.filter(c => c.fn === 'writeGeneratedOutput').length,
    3,
  )
  assert.equal(
    mockState.calls.filter(c => c.fn === 'writeTemplateDispatchTables').length,
    1,
  )
  assert.equal(
    mockState.calls.filter(c => c.fn === 'writeHookValidators').length,
    1,
  )
  assert.equal(
    mockState.calls.filter(c => c.fn === 'bakePricingModule').length,
    1,
  )
  assert.equal(
    mockState.calls.filter(c => c.fn === 'bakePackVersion').length,
    1,
  )
})

test('main handles excluded bundle and snapshot bundle build failures', t => {
  resetState(t)
  createRolldownBin()

  // Excluded bundle build fails
  mockState.spawnHandler = () => ({ status: 7 })
  main()
  assert.equal(process.exitCode, 7)
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes('excluded bundle build failed'),
    ),
  )

  // Excluded succeeds, snapshot bundle fails
  clearMockState()
  createRolldownBin()
  mockState.spawnHandler = (_cmd, args) => {
    if (String(args[1]).includes('excluded')) {
      writeFileSync(excludedBundlePath(), 'excluded', 'utf8')
      return { status: 0 }
    }
    return { status: 5 }
  }
  main()
  assert.equal(process.exitCode, 5)
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes('snapshot bundle build failed'),
    ),
  )
})

test('main handles --build-snapshot failure with hostile requires and stale blob cleanup', t => {
  resetState(t)
  createRolldownBin()

  mockState.spawnHandler = (cmd, args) => {
    if (cmd.endsWith('rolldown')) {
      const target = String(args[1]).includes('excluded')
        ? excludedBundlePath()
        : snapshotBundlePath()
      const content = target.includes('snapshot')
        ? "require('node:sqlite')"
        : 'excluded'
      writeFileSync(target, content, 'utf8')
      return { status: 0 }
    }
    const blobOut = String(args[args.indexOf('--snapshot-blob') + 1])
    mkdirSync(path.dirname(blobOut), { recursive: true })
    writeFileSync(blobOut, 'partial blob', 'utf8')
    return { status: 133, stderr: 'Unknown external reference' }
  }

  main()

  assert.equal(process.exitCode, 133)
  assert.ok(mockState.calls.some(c => c.fn === 'safeDeleteSync'))
  assert.ok(
    mockState.logs.some(l => l.message === 'Unknown external reference'),
  )
  assert.ok(
    mockState.logs.some(l => l.message.includes('--build-snapshot failed')),
  )
  assert.ok(mockState.logs.some(l => l.message.includes('node:sqlite')))
})

test('main handles --build-snapshot failure without hostile requires', t => {
  resetState(t)
  createRolldownBin()

  mockState.spawnHandler = (cmd, args) => {
    if (cmd.endsWith('rolldown')) {
      const target = String(args[1]).includes('excluded')
        ? excludedBundlePath()
        : snapshotBundlePath()
      writeFileSync(target, 'clean bundle', 'utf8')
      return { status: 0 }
    }
    return { status: 2 }
  }

  main()

  assert.equal(process.exitCode, 2)
  assert.ok(
    mockState.logs.some(l => l.message.includes('--build-snapshot failed')),
  )
  assert.ok(!mockState.logs.some(l => l.message.includes('where:')))
})

test('main handles unsupported Windows snapshot build (sets exit code 78, or preserves failure from shipped packs)', t => {
  resetState(t)
  createRolldownBin()
  mockState.win32 = true

  const unsupportedStderr =
    'node::Environment::Serialize(SnapshotCreator *): Assertion failed: (contexts_.size()) == (1)'

  mockState.spawnHandler = (cmd, args) => {
    if (cmd.endsWith('rolldown')) {
      const target = String(args[1]).includes('excluded')
        ? excludedBundlePath()
        : snapshotBundlePath()
      writeFileSync(target, 'snapshot code', 'utf8')
      return { status: 0 }
    }
    return { signal: 'SIGABRT', status: 134, stderr: unsupportedStderr }
  }

  main()
  assert.equal(process.exitCode, 78)

  // Now with template hooks present and failing during buildShippedSnapshotPacks
  clearMockState()
  createRolldownBin()
  mockState.win32 = true
  mkdirSync(templateDistDir(), { recursive: true })
  mockState.spawnHandler = (cmd, args, options) => {
    if (cmd.endsWith('rolldown')) {
      if (
        (options['env'] as Record<string, string> | undefined)?.[
          'VOWEN_HOOKS_ROOT'
        ]
      ) {
        return { status: 9 }
      }
      const target = String(args[1]).includes('excluded')
        ? excludedBundlePath()
        : snapshotBundlePath()
      writeFileSync(target, 'snapshot code', 'utf8')
      return { status: 0 }
    }
    return { signal: 'SIGABRT', status: 134, stderr: unsupportedStderr }
  }

  main()
  assert.equal(process.exitCode, 9)
})

test('main installs snapshot blob, prunes stale blobs, and builds shipped snapshot packs', t => {
  resetState(t)
  createRolldownBin()
  mkdirSync(templateDistDir(), { recursive: true })

  mockState.spawnHandler = (cmd, args, options) => {
    if (cmd.endsWith('rolldown')) {
      const envRoot = (options['env'] as Record<string, string> | undefined)?.[
        'VOWEN_HOOKS_ROOT'
      ]
      if (envRoot) {
        const name = String(args[1]).includes('excluded')
          ? 'vowen-pack.excluded.generated.cjs'
          : 'vowen-pack.snapshot.generated.cjs'
        writeFileSync(path.join(envRoot, '_dist', name), 'shipped', 'utf8')
        return { status: 0 }
      }
      const target = String(args[1]).includes('excluded')
        ? excludedBundlePath()
        : snapshotBundlePath()
      writeFileSync(target, 'built bundle bytes', 'utf8')
      return { status: 0 }
    }
    const blobOut = String(args[args.indexOf('--snapshot-blob') + 1])
    mkdirSync(path.dirname(blobOut), { recursive: true })
    writeFileSync(blobOut, 'blob-bytes', 'utf8')
    return { status: 0 }
  }

  main()

  assert.equal(process.exitCode, undefined)
  const installedBlob = path.join(
    tempRepoRoot,
    '.cache',
    'vowen',
    'hook-dispatch.blob',
  )
  assert.equal(readFileSync(installedBlob, 'utf8'), 'blob-bytes')
  assert.equal(mockState.prunedKeep.length, 1)
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes('installed .cache/vowen/hook-dispatch.blob'),
    ),
  )
  assert.equal(
    mockState.logs.filter(l => l.message.includes('(shipped pack)')).length,
    2,
  )
  assert.ok(
    existsSync(
      path.join(templateDistDir(), 'vowen-pack.excluded.generated.cjs'),
    ),
  )
  assert.ok(
    existsSync(
      path.join(templateDistDir(), 'vowen-pack.snapshot.generated.cjs'),
    ),
  )
})

test('buildShippedSnapshotPacks no-ops when template hooks root is absent and logs error on build failure', t => {
  resetState(t)
  buildShippedSnapshotPacks()
  assert.equal(mockState.spawnCalls.length, 0)

  mkdirSync(templateDistDir(), { recursive: true })
  mockState.spawnHandler = () => ({ status: 4 })
  buildShippedSnapshotPacks()
  assert.equal(process.exitCode, 4)
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes('rolldown could not build the shipped'),
    ),
  )
})

test('CLI entrypoint executes main via isMainModule and runMain when invoked directly', t => {
  const cliTmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-snapshot-cli-'))
  t.after(() => rmSync(cliTmp, { force: true, recursive: true }))

  const preloadPath = path.join(cliTmp, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
      import { registerHooks } from 'node:module'
      registerHooks({
        load(url, context, nextLoad) {
          if (url === 'mock:cli-source-present') {
            return {
              format: 'module',
              shortCircuit: true,
              source: 'export const hasVowenHookSource = () => false',
            }
          }
          if (url === 'mock:cli-module') {
            return {
              format: 'module',
              shortCircuit: true,
              source: 'export const createRequire = () => () => ({ blobPath: () => "", pruneStaleBlobs: () => {} })',
            }
          }
          return nextLoad(url, context)
        },
        resolve(specifier, context, nextResolve) {
          if (context.parentURL?.endsWith('/.vowen/scripts/build/hook-snapshot.mts')) {
            if (specifier === '../member/vowen-source-present.mts') {
              return { shortCircuit: true, url: 'mock:cli-source-present' }
            }
            if (specifier === 'node:module') {
              return { shortCircuit: true, url: 'mock:cli-module' }
            }
          }
          return nextResolve(specifier, context)
        },
      })
    `,
    'utf8',
  )

  const scriptPath = fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/build/hook-snapshot.mts',
      import.meta.url,
    ),
  )
  const result = realSpawnSync(
    process.execPath,
    ['--import', pathToFileURL(preloadPath).href, scriptPath],
    { encoding: 'utf8' },
  )

  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /bundle-only.*skipping/)
})
