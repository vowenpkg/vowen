import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type { MicroarchPinKind } from '../../../../.vowen/scripts/check/build-microarch-is-portable.mts'

interface LogEntry {
  readonly level: 'error' | 'fail'
  readonly message: string
}

interface DebugEntry {
  readonly args: unknown[]
  readonly namespaces: string
}

interface BuildMicroarchMockState {
  debugCalls: DebugEntry[]
  gitSyncCalls: Array<{ args: readonly string[]; cwd?: string | undefined }>
  gitSyncResult: { status: number | null; stdout: string | null | undefined }
  logs: LogEntry[]
  runMainCalls: Array<{
    fn: () => unknown
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (value: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.buildMicroarchMocks')
const mockState: BuildMicroarchMockState = {
  debugCalls: [],
  gitSyncCalls: [],
  gitSyncResult: { status: 0, stdout: '' },
  logs: [],
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:build-microarch-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:build-microarch-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.buildMicroarchMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:build-microarch-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.buildMicroarchMocks')]
          const logger = {
            fail(message) { state.logs.push({ level: 'fail', message }) },
            error(message) { state.logs.push({ level: 'error', message }) },
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:build-microarch-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.buildMicroarchMocks')]
          export function debugNs(namespaces, ...args) {
            state.debugCalls.push({ namespaces, args })
          }
        `,
      }
    }
    if (url === 'mock:build-microarch-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.buildMicroarchMocks')]
          export function gitSync(args, options) {
            state.gitSyncCalls.push({ args, cwd: options?.cwd })
            return state.gitSyncResult
          }
        `,
      }
    }
    if (url === 'mock:build-microarch-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.buildMicroarchMocks')]
          export let REPO_ROOT = ''
          state.setRepoRoot = value => {
            REPO_ROOT = value
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/build-microarch-is-portable.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:build-microarch-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:build-microarch-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:build-microarch-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:build-microarch-debug' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:build-microarch-git' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:build-microarch-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  collectBuildConfigFiles,
  describe,
  detectPinKind,
  findMicroarchPins,
  isBuildConfigPath,
  isMicroarchException,
  main,
} =
  await import('../../../../.vowen/scripts/check/build-microarch-is-portable.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('entrypoint guard registers main with SCRIPT_META and invokes main', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'build-microarch-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  try {
    process.argv = ['node', 'build-microarch-is-portable.mts']
    process.exitCode = undefined
    mockState.setRepoRoot(dir)
    mockState.gitSyncResult = { status: 0, stdout: '' }
    mockState.debugCalls = []

    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.describe, /microarch/)
    assert.match(entry.meta.help, /--quiet/)
    entry.fn()
    assert.equal(mockState.debugCalls.length, 1)
  } finally {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  }
})

test('isMicroarchException recognizes temporary dated and standing justified markers', () => {
  assert.equal(
    isMicroarchException(
      '# microarch-pin: local-profiling | removable: 2026-12-31',
    ),
    true,
  )
  assert.equal(
    isMicroarchException(
      'RUSTFLAGS="-C target-cpu=native" # microarch-pin: bench | removable: 2026-12-31',
    ),
    true,
  )
  assert.equal(
    isMicroarchException(
      '# microarch-pin: controlled-target - homogeneous cluster',
    ),
    true,
  )
  assert.equal(
    isMicroarchException('# microarch-pin: build-matrix - loader picks ISA'),
    true,
  )

  assert.equal(isMicroarchException('# microarch-pin: bench'), false)
  assert.equal(
    isMicroarchException('# microarch-pin: controlled-target -   '),
    false,
  )
  assert.equal(isMicroarchException('# regular comment'), false)
})

test('detectPinKind identifies Rust and Go microarch pins while ignoring portable options', () => {
  assert.equal(
    detectPinKind('RUSTFLAGS="-C target-cpu=native"'),
    'rust-target-cpu',
  )
  assert.equal(detectPinKind('target-cpu = "native"'), 'rust-target-cpu')
  assert.equal(
    detectPinKind('RUSTFLAGS="-C target-feature=+avx2"'),
    'rust-target-feature',
  )
  assert.equal(
    detectPinKind('target-feature = "+sse4.2,+fma"'),
    'rust-target-feature',
  )
  assert.equal(detectPinKind('GOAMD64=v3 go build'), 'go-goamd64')
  assert.equal(detectPinKind('  GOAMD64: "v4"'), 'go-goamd64')

  assert.equal(
    detectPinKind('RUSTFLAGS="-C target-feature=+crt-static"'),
    undefined,
  )
  assert.equal(detectPinKind('GOAMD64=v1'), undefined)
  assert.equal(detectPinKind('echo hello'), undefined)
})

test('findMicroarchPins detects un-annotated pins and respects inline or preceding-line exceptions', () => {
  const input = [
    'RUSTFLAGS="-C target-cpu=native"',
    'RUSTFLAGS="-C target-cpu=native" # microarch-pin: local-profiling | removable: 2026-12-31',
    '# microarch-pin: controlled-target - dedicated CI runner',
    'GOAMD64=v3',
    '# microarch-pin: bench | removable: 2026-12-31',
    '# blank comment breaks adjacency',
    'RUSTFLAGS="-C target-feature=+avx2"',
  ].join('\r\n')

  assert.deepEqual(findMicroarchPins(input, '.github/workflows/ci.yml'), [
    {
      file: '.github/workflows/ci.yml',
      kind: 'rust-target-cpu',
      line: 1,
      snippet: 'RUSTFLAGS="-C target-cpu=native"',
    },
    {
      file: '.github/workflows/ci.yml',
      kind: 'rust-target-feature',
      line: 7,
      snippet: 'RUSTFLAGS="-C target-feature=+avx2"',
    },
  ])
})

test('isBuildConfigPath matches supported build config paths and excludes docs/source files', () => {
  for (const matched of [
    '.cargo/config.toml',
    'crates/foo/.cargo/config-linux.toml',
    'config.repo.toml',
    'sub/config.repo.toml',
    '.github/workflows/ci.yml',
    '.github/workflows/release.yaml',
    '.mise.toml',
    'mise.toml',
    '.mise/config.toml',
    'mise/config.toml',
    'Justfile',
    'justfile',
    'GNUmakefile',
    'Makefile',
    'makefile',
    '.cargo/build.sh',
    'pkg\\.cargo\\config.toml',
  ]) {
    assert.equal(isBuildConfigPath(matched), true, matched)
  }

  for (const ignored of [
    'README.md',
    '.vowen/scripts/check/build-microarch-is-portable.mts',
    'src/main.rs',
    '.github/workflows/nested/ci.yml',
  ]) {
    assert.equal(isBuildConfigPath(ignored), false, ignored)
  }
})

test('collectBuildConfigFiles filters git ls-files output and handles git failures', () => {
  mockState.gitSyncCalls = []
  mockState.gitSyncResult = { status: 1, stdout: '.cargo/config.toml\n' }
  assert.deepEqual(collectBuildConfigFiles('/tmp/repo'), [])

  mockState.gitSyncResult = { status: 0, stdout: null }
  assert.deepEqual(collectBuildConfigFiles('/tmp/repo'), [])

  mockState.gitSyncResult = {
    status: 0,
    stdout: 'README.md\n.cargo/config.toml\n\nMakefile\n',
  }
  assert.deepEqual(collectBuildConfigFiles('/tmp/repo'), [
    '.cargo/config.toml',
    'Makefile',
  ])
  assert.deepEqual(mockState.gitSyncCalls.at(-1), {
    args: ['ls-files'],
    cwd: '/tmp/repo',
  })
})

test('describe returns guidance for each MicroarchPinKind and a fallback', () => {
  assert.match(describe('go-goamd64'), /GOAMD64/)
  assert.match(describe('rust-target-cpu'), /target-cpu=native/)
  assert.match(describe('rust-target-feature'), /target-feature/)
  assert.equal(describe('other' as MicroarchPinKind), 'microarch pin')
})

test('main handles readable/missing tracked files, quiet mode, and pin failures', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'build-microarch-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevArgv = process.argv
  const prevExitCode = process.exitCode

  try {
    mockState.setRepoRoot(dir)
    mkdirSync(path.join(dir, '.cargo'), { recursive: true })
    writeFileSync(
      path.join(dir, '.cargo', 'config.toml'),
      '[build]\nrustflags = ["-C", "target-feature=+crt-static"]\n',
    )

    // Clean tracked file + deleted tracked file (triggers readFileSync catch -> continue), verbose
    mockState.gitSyncResult = {
      status: 0,
      stdout: '.cargo/config.toml\nMakefile\n',
    }
    process.argv = ['node', 'build-microarch-is-portable.mts']
    process.exitCode = undefined
    mockState.logs = []
    mockState.debugCalls = []
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]!.namespaces, 'vowen:check')

    // Clean, --quiet
    process.argv = ['node', 'build-microarch-is-portable.mts', '--quiet']
    mockState.debugCalls = []
    main()
    assert.equal(mockState.debugCalls.length, 0)

    // Un-annotated pin -> exitCode 1 and failure guidance
    writeFileSync(
      path.join(dir, 'Makefile'),
      'build:\n\tGOAMD64=v3 go build .\n',
    )
    process.argv = ['node', 'build-microarch-is-portable.mts']
    process.exitCode = undefined
    mockState.logs = []
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.logs[0]!.level, 'fail')
    assert.match(mockState.logs[0]!.message, /1 un-annotated microarch pin/)
    assert.ok(
      mockState.logs.some(
        entry => entry.level === 'fail' && entry.message.includes('Makefile:2'),
      ),
    )
    assert.ok(
      mockState.logs.some(
        entry =>
          entry.level === 'error' && entry.message.includes('GOAMD64=v3'),
      ),
    )
  } finally {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  }
})
