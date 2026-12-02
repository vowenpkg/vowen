import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { COPYLEFT_UPSTREAMS as REAL_COPYLEFT_UPSTREAMS } from '../../../../packages/ai/catalog/hooks/vowen/_shared/copyleft-upstreams.mts'
import type { CopyleftUpstream } from '../../../../packages/ai/catalog/hooks/vowen/_shared/copyleft-upstreams.mts'

const TARGET_SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/copyleft-slices-are-tests-only.mts',
    import.meta.url,
  ),
)
const TARGET_SCRIPT_URL = pathToFileURL(TARGET_SCRIPT_PATH).href
const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url))
const REAL_UPSTREAMS_URL = new URL(
  '../../../../packages/ai/catalog/hooks/vowen/_shared/copyleft-upstreams.mts',
  import.meta.url,
).href

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

type SpawnHandler = (
  command: string,
  args: readonly string[],
  options?: unknown,
) => Promise<{ stdout?: string | undefined }>

interface MockState {
  existsSyncOverride?: (
    target: string,
    realExists: (p: string) => boolean,
  ) => boolean
  logs: LogEntry[]
  repoRoot: string
  spawnHandler: SpawnHandler
  syncRepoRoot?: (next: string) => void
  upstreams: CopyleftUpstream[]
}

const MOCK_KEY = Symbol.for('vowen.test.copyleftSlicesAreTestsOnlyMocks')
const mockState: MockState = {
  logs: [],
  repoRoot: DEFAULT_REPO_ROOT,
  spawnHandler: async () => ({ stdout: '' }),
  upstreams: [...REAL_COPYLEFT_UPSTREAMS],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:copyleft-slices-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.copyleftSlicesAreTestsOnlyMocks')
          export let REPO_ROOT = globalThis[key].repoRoot
          globalThis[key].syncRepoRoot = next => {
            REPO_ROOT = next
          }
        `,
      }
    }
    if (url === 'mock:copyleft-slices-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.copyleftSlicesAreTestsOnlyMocks')
          const emit = (level, message) => {
            globalThis[key].logs.push({ level, message })
          }
          export function getScriptLogger() {
            return {
              info: m => emit('info', m),
              log: m => emit('log', m),
              warn: m => emit('warn', m),
              error: m => emit('error', m),
              fail: m => emit('fail', m),
              success: m => emit('success', m),
            }
          }
        `,
      }
    }
    if (url === 'mock:copyleft-slices-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.copyleftSlicesAreTestsOnlyMocks')
          export function spawn(command, args, options) {
            return globalThis[key].spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:copyleft-slices-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const key = Symbol.for('vowen.test.copyleftSlicesAreTestsOnlyMocks')
          export const readdirSync = realFs.readdirSync
          export const readFileSync = realFs.readFileSync
          export const statSync = realFs.statSync
          export function existsSync(target) {
            const override = globalThis[key].existsSyncOverride
            return override
              ? override(target, realFs.existsSync)
              : realFs.existsSync(target)
          }
        `,
      }
    }
    if (url === 'mock:copyleft-slices-upstreams') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(REAL_UPSTREAMS_URL)}
          const key = Symbol.for('vowen.test.copyleftSlicesAreTestsOnlyMocks')
          export const copyleftSparseRecipe = real.copyleftSparseRecipe
          export const isCopyleftObservablePath = real.isCopyleftObservablePath
          export const isCopyleftSparsePatternAllowed = real.isCopyleftSparsePatternAllowed
          export const COPYLEFT_UPSTREAMS = new Proxy([], {
            get(_target, prop) {
              const arr = globalThis[key].upstreams
              const value = Reflect.get(arr, prop)
              return typeof value === 'function' ? value.bind(arr) : value
            },
          })
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:copyleft-slices-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:copyleft-slices-script-output' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:copyleft-slices-child-process' }
      }
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:copyleft-slices-fs' }
      }
      if (
        specifier ===
        '../../../packages/ai/catalog/hooks/vowen/_shared/copyleft-upstreams.mts'
      ) {
        return { shortCircuit: true, url: 'mock:copyleft-slices-upstreams' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/copyleft-slices-are-tests-only.mts')

const {
  citesCopyleftDerivation,
  findCopyleftSliceViolations,
  findMaterializedImplementation,
  findWideningSparsePatterns,
  main,
} = mod

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const RUST_CACHE = REAL_COPYLEFT_UPSTREAMS[0]!
const TRUFFLEHOG = REAL_COPYLEFT_UPSTREAMS[1]!

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'copyleft-slices-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(repoRoot: string, rel: string, content: string): void {
  const abs = path.join(repoRoot, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function setupMainEnv(
  t: test.TestContext,
  options: {
    argv?: string[]
    existsSyncOverride?: MockState['existsSyncOverride']
    repoRoot: string
    spawnHandler?: SpawnHandler
    upstreams?: CopyleftUpstream[]
  },
): void {
  const prevRoot = mockState.repoRoot
  const prevSpawn = mockState.spawnHandler
  const prevExists = mockState.existsSyncOverride
  const prevUpstreams = mockState.upstreams
  const prevArgv = process.argv
  const prevExitCode = process.exitCode

  mockState.repoRoot = options.repoRoot
  mockState.syncRepoRoot?.(options.repoRoot)
  mockState.spawnHandler =
    options.spawnHandler ?? (async () => ({ stdout: '' }))
  mockState.existsSyncOverride = options.existsSyncOverride
  mockState.upstreams = options.upstreams ?? [...REAL_COPYLEFT_UPSTREAMS]
  mockState.logs.length = 0
  process.argv = ['node', TARGET_SCRIPT_PATH, ...(options.argv ?? [])]
  process.exitCode = undefined

  t.after(() => {
    mockState.repoRoot = prevRoot
    mockState.syncRepoRoot?.(prevRoot)
    mockState.spawnHandler = prevSpawn
    mockState.existsSyncOverride = prevExists
    mockState.upstreams = prevUpstreams
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })
}

test('findWideningSparsePatterns flags disallowed lines and ignores comments/negations', () => {
  const config = [
    '',
    '# comment',
    '!src/secret.ts',
    '**/tests/**',
    '/LICENSE*',
    'src/**',
    'README*',
  ].join('\n')

  assert.deepEqual(findWideningSparsePatterns(RUST_CACHE, config), [
    'README*',
    'src/**',
  ])
  assert.deepEqual(
    findWideningSparsePatterns(RUST_CACHE, '**/tests/**\n/LICENSE*\n'),
    [],
  )
})

test('findMaterializedImplementation normalizes and returns non-observable paths sorted', () => {
  const findings = findMaterializedImplementation(TRUFFLEHOG, [
    'LICENSE',
    'pkg/detectors/aws_test.go',
    'pkg\\detectors\\aws.go',
    'cmd/main.go',
    'pkg/testdata/keys.txt',
  ])

  assert.deepEqual(findings, ['cmd/main.go', 'pkg/detectors/aws.go'])
})

test('citesCopyleftDerivation requires both upstream slug and a derivation keyword on the same line', () => {
  assert.equal(
    citesCopyleftDerivation(TRUFFLEHOG, '// derived from some other repo'),
    false,
  )
  assert.equal(
    citesCopyleftDerivation(
      TRUFFLEHOG,
      '// do not read TruffleSecurity/trufflehog implementation',
    ),
    false,
  )
  assert.equal(
    citesCopyleftDerivation(
      TRUFFLEHOG,
      '// Derived from TruffleSecurity/trufflehog detector rules',
    ),
    true,
  )
  assert.equal(
    citesCopyleftDerivation(
      RUST_CACHE,
      '# source: swatinem/rust-cache cache-key logic',
    ),
    true,
  )
})

test('findCopyleftSliceViolations returns [] when no submodule exists or only tests/metadata exist', async t => {
  const repoRoot = makeTempRepo(t)
  setupMainEnv(t, { repoRoot })

  assert.deepEqual(await findCopyleftSliceViolations(repoRoot), [])

  writeRepoFile(repoRoot, 'upstream/rust-cache/LICENSE', 'LGPL-3.0')
  writeRepoFile(
    repoRoot,
    'upstream/rust-cache/tests/basic/Cargo.toml',
    '[package]\n',
  )
  writeRepoFile(
    repoRoot,
    'upstream/rust-cache/.git/HEAD',
    'ref: refs/heads/main\n',
  )
  writeRepoFile(
    repoRoot,
    '.git/modules/upstream/rust-cache/info/sparse-checkout',
    '**/tests/**\n/LICENSE*\n',
  )

  mockState.spawnHandler = async () => ({
    stdout: [
      'src/copyleft-notes.ts',
      'src/missing-file.ts',
      'src/clean.ts',
    ].join('\n'),
  })
  writeRepoFile(
    repoRoot,
    'src/copyleft-notes.ts',
    '// derived from swatinem/rust-cache\n',
  )
  writeRepoFile(repoRoot, 'src/clean.ts', '// independent implementation\n')

  assert.deepEqual(await findCopyleftSliceViolations(repoRoot), [])
})

test('findCopyleftSliceViolations detects sparse, materialized, and derivation violations', async t => {
  const repoRoot = makeTempRepo(t)
  writeRepoFile(repoRoot, 'upstream/rust-cache/src/index.ts', 'export {}\n')
  writeRepoFile(repoRoot, 'upstream/rust-cache/tests/ok.txt', 'ok\n')
  writeRepoFile(
    repoRoot,
    '.git/modules/upstream/rust-cache/info/sparse-checkout',
    'src/**\n**/tests/**\n',
  )
  writeRepoFile(
    repoRoot,
    'src/detector.ts',
    'const note = 1\n// ported from swatinem/rust-cache\n// derived from swatinem/rust-cache\n',
  )

  setupMainEnv(t, {
    repoRoot,
    spawnHandler: async () => ({ stdout: 'src/detector.ts\n' }),
  })

  const findings = await findCopyleftSliceViolations(repoRoot)
  assert.deepEqual(findings, [
    {
      detail: 'src/**',
      kind: 'sparse-pattern',
      upstream: RUST_CACHE,
    },
    {
      detail: 'upstream/rust-cache/src/index.ts',
      kind: 'materialized-file',
      upstream: RUST_CACHE,
    },
    {
      detail: 'src/detector.ts:2',
      kind: 'derivation-citation',
      upstream: RUST_CACHE,
    },
  ])
})

test('findCopyleftSliceViolations handles missing sparse config, git spawn failure, and vanished submodule dir', async t => {
  const repoRoot = makeTempRepo(t)
  const submoduleDir = path.join(repoRoot, 'upstream', 'rust-cache')
  mkdirSync(submoduleDir, { recursive: true })

  let checks = 0
  setupMainEnv(t, {
    repoRoot,
    existsSyncOverride: (target, realExists) => {
      if (target === submoduleDir) {
        checks += 1
        return checks === 1
      }
      return realExists(target)
    },
    spawnHandler: async () => {
      throw new Error('git not found')
    },
  })

  assert.deepEqual(await findCopyleftSliceViolations(repoRoot), [])
  assert.equal(checks, 2)

  // Also cover undefined stdout from spawn.
  checks = 0
  mockState.existsSyncOverride = undefined
  mockState.spawnHandler = async () => ({})
  assert.deepEqual(await findCopyleftSliceViolations(repoRoot), [])
})

test('main handles clean pass, --quiet mode, and failures with or without permissiveAlternative', async t => {
  const repoRoot = makeTempRepo(t)
  setupMainEnv(t, { repoRoot })

  await main()
  assert.equal(process.exitCode, 0)
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message:
        'copyleft-slices-are-tests-only: every copyleft upstream present is a tests-only slice.',
    },
  ])

  mockState.logs.length = 0
  process.argv = ['node', TARGET_SCRIPT_PATH, '--quiet']
  await main()
  assert.equal(process.exitCode, 0)
  assert.deepEqual(mockState.logs, [])

  // Failure with permissiveAlternative present.
  writeRepoFile(repoRoot, 'upstream/rust-cache/src/main.ts', 'console.log(1)\n')
  mockState.logs.length = 0
  process.argv = ['node', TARGET_SCRIPT_PATH]
  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(mockState.logs.every(l => l.level === 'fail'))
  assert.match(mockState.logs[0]!.message, /1 boundary violation\(s\)/u)
  assert.match(
    mockState.logs[1]!.message,
    /\[materialized-file\] upstream\/rust-cache\/src\/main\.ts/u,
  )
  assert.match(mockState.logs[2]!.message, /such as actions\/cache \(MIT\)/u)

  // Failure with permissiveAlternative omitted.
  const noAltUpstream: CopyleftUpstream = {
    owner: 'example',
    purl: 'pkg:github/example/gpl-tool',
    repo: 'gpl-tool',
    spdx: 'GPL-3.0',
    testPathPatterns: ['**/tests/**'],
    verifiedVersion: 'v1.0.0',
  }
  writeRepoFile(repoRoot, 'upstream/gpl-tool/lib.js', 'module.exports = {}\n')
  mockState.upstreams = [noAltUpstream]
  mockState.logs.length = 0
  process.exitCode = undefined

  await main()
  assert.equal(process.exitCode, 1)
  assert.doesNotMatch(mockState.logs[2]!.message, /such as/u)
})
