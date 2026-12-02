import assert from 'node:assert/strict'
import {
  closeSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface GitResult {
  status: number | null
  stdout?: string | undefined
}

interface MockState {
  debugCalls: Array<[string, string]>
  failMessages: string[]
  gitCalls: Array<{
    args: string[]
    options: Record<string, unknown> | undefined
  }>
  gitHandler?:
    | ((
        args: string[],
        options: Record<string, unknown> | undefined,
      ) => GitResult)
    | undefined
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot?: ((next: string) => void) | undefined
}

const MOCK_KEY = Symbol.for(
  'vowen.tracked-files-are-within-size-cap.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/tracked-files-are-within-size-cap.mts'),
).href

const initialRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-sizecap-init-'))
const originalExitCode = process.exitCode
const mockState: MockState = {
  debugCalls: [],
  failMessages: [],
  gitCalls: [],
  logMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sizecap-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.tracked-files-are-within-size-cap.test.mocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = next => { REPO_ROOT = next }
        `,
      }
    }
    if (url === 'mock:sizecap-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.tracked-files-are-within-size-cap.test.mocks')]
          export function gitSync(args, options) {
            state.gitCalls.push({ args, options })
            if (state.gitHandler) {
              return state.gitHandler(args, options)
            }
            return { status: 1, stdout: '' }
          }
        `,
      }
    }
    if (url === 'mock:sizecap-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.tracked-files-are-within-size-cap.test.mocks')]
          export function debugNs(ns, msg) {
            state.debugCalls.push([ns, msg])
          }
        `,
      }
    }
    if (url === 'mock:sizecap-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.tracked-files-are-within-size-cap.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.failMessages.push(msg),
              fail: msg => state.failMessages.push(msg),
              log: msg => state.logMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:sizecap-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:sizecap-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.tracked-files-are-within-size-cap.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:sizecap-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:sizecap-git' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:sizecap-debug' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:sizecap-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:sizecap-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:sizecap-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  filterGitIgnored,
  formatBytes,
  isAllowedLargeFile,
  isScannableDirectory,
  loadSizeCapExceptions,
  oversizeViolation,
  scanDirectory,
  validateFileSizes,
} =
  await import('../../../../.vowen/scripts/check/tracked-files-are-within-size-cap.mts')

const TWO_MIB = 2 * 1024 * 1024

function createSparseFile(filePath: string, size: number) {
  mkdirSync(path.dirname(filePath), { recursive: true })
  const fd = openSync(filePath, 'w')
  try {
    ftruncateSync(fd, size)
  } finally {
    closeSync(fd)
  }
}

function writeExceptions(rootDir: string, content: string) {
  const configPath = path.join(rootDir, '.config/repo/size-cap-exceptions.json')
  mkdirSync(path.dirname(configPath), { recursive: true })
  writeFileSync(configPath, content, 'utf8')
}

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.failMessages.length = 0
  mockState.gitCalls.length = 0
  mockState.gitHandler = undefined
  mockState.logMessages.length = 0
  mockState.setRepoRoot?.(initialRepo)
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('tracked-files-are-within-size-cap', () => {
  it('registers the entrypoint with SCRIPT_META', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('classifies allowed large files, scannable directories, and formats bytes', () => {
    assert.equal(
      isAllowedLargeFile('.claude/hooks/vowen/_dist/vowen-pack.generated.cjs'),
      true,
    )
    assert.equal(
      isAllowedLargeFile(
        'template\\base\\universal\\.claude\\hooks\\vowen\\_dist\\vowen-pack.snapshot.generated.cjs',
      ),
      true,
    )
    assert.equal(isAllowedLargeFile('src/large.bin'), false)

    assert.equal(isScannableDirectory('node_modules'), false)
    assert.equal(isScannableDirectory('.git'), false)
    assert.equal(isScannableDirectory('.hidden'), false)
    assert.equal(isScannableDirectory('.claude'), true)
    assert.equal(isScannableDirectory('.config'), true)
    assert.equal(isScannableDirectory('.github'), true)
    assert.equal(isScannableDirectory('src'), true)

    assert.equal(formatBytes(0), '0 B')
    assert.equal(formatBytes(512), '512.00 B')
    assert.equal(formatBytes(2048), '2.00 KB')
    assert.equal(formatBytes(TWO_MIB), '2.00 MB')
    assert.equal(formatBytes(3 * 1024 ** 3), '3.00 GB')
    assert.equal(formatBytes(2 * 1024 ** 4), '2.00 B')
  })

  it('loads and validates .config/repo/size-cap-exceptions.json', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sizecap-exc-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(await loadSizeCapExceptions(dir), new Set())

    writeExceptions(dir, '{ invalid json')
    await assert.rejects(() => loadSizeCapExceptions(dir), /not valid JSON/)

    writeExceptions(dir, JSON.stringify({ allow: 'nope' }))
    await assert.rejects(
      () => loadSizeCapExceptions(dir),
      /saw no "allow" array/,
    )

    writeExceptions(
      dir,
      JSON.stringify({ allow: [{ path: 'data/*.bin', reason: 'glob' }] }),
    )
    await assert.rejects(() => loadSizeCapExceptions(dir), /no globs/)

    writeExceptions(
      dir,
      JSON.stringify({ allow: [{ path: 'data/big.bin', reason: '   ' }] }),
    )
    await assert.rejects(
      () => loadSizeCapExceptions(dir),
      /missing a non-empty "reason"/,
    )

    writeExceptions(
      dir,
      JSON.stringify({
        allow: [{ path: 'data/big.bin', reason: 'bench corpus' }],
      }),
    )
    assert.deepEqual(
      await loadSizeCapExceptions(dir),
      new Set(['data/big.bin']),
    )
  })

  it('detects oversize violations while skipping missing, small, or allowed files', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sizecap-file-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(
      await oversizeViolation(path.join(dir, 'missing.bin'), dir),
      undefined,
    )

    const exact = path.join(dir, 'exact.bin')
    createSparseFile(exact, TWO_MIB)
    assert.equal(await oversizeViolation(exact, dir), undefined)

    const allowed = path.join(
      dir,
      '.claude/hooks/vowen/_dist/vowen-pack.generated.cjs',
    )
    createSparseFile(allowed, TWO_MIB + 100)
    assert.equal(await oversizeViolation(allowed, dir), undefined)

    const over = path.join(dir, 'assets/blob.bin')
    createSparseFile(over, TWO_MIB + 1)
    assert.deepEqual(await oversizeViolation(over, dir), {
      file: path.join('assets', 'blob.bin'),
      formattedSize: '2.00 MB',
      size: TWO_MIB + 1,
    })
  })

  it('scans directories while skipping unreadable dirs, submodules, excluded dirs, and symlinks', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sizecap-scan-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(await scanDirectory(path.join(dir, 'unreadable'), dir), [])

    mkdirSync(path.join(dir, '.git'))
    mkdirSync(path.join(dir, 'submodule/.git'), { recursive: true })
    createSparseFile(path.join(dir, 'submodule/big.bin'), TWO_MIB + 10)
    createSparseFile(path.join(dir, 'node_modules/big.bin'), TWO_MIB + 10)
    createSparseFile(path.join(dir, '.hidden/big.bin'), TWO_MIB + 10)
    createSparseFile(path.join(dir, 'src/over.bin'), TWO_MIB + 10)
    writeFileSync(path.join(dir, 'src/small.txt'), 'ok', 'utf8')
    symlinkSync(path.join(dir, 'src/over.bin'), path.join(dir, 'src/link.bin'))

    const found = await scanDirectory(dir, dir)
    assert.equal(found.length, 1)
    assert.equal(found[0]?.file, path.join('src', 'over.bin'))
  })

  it('filters git-ignored violations and fails open when git errors', () => {
    assert.deepEqual(filterGitIgnored([], initialRepo), [])
    assert.equal(mockState.gitCalls.length, 0)

    const sample = [
      { file: 'ignored.bin', formattedSize: '2.01 MB', size: TWO_MIB + 10 },
      { file: 'tracked.bin', formattedSize: '2.02 MB', size: TWO_MIB + 20 },
    ]

    mockState.gitHandler = () => ({ status: 128, stdout: '' })
    assert.deepEqual(filterGitIgnored(sample, initialRepo), sample)

    mockState.gitHandler = () => ({ status: 0, stdout: 'ignored.bin\0' })
    assert.deepEqual(filterGitIgnored(sample, initialRepo), [sample[1]!])

    mockState.gitHandler = () => ({ status: 1, stdout: undefined })
    assert.deepEqual(filterGitIgnored(sample, initialRepo), sample)
  })

  it('validates file sizes with exceptions, gitignore, sorting, and runs main', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sizecap-main-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mockState.setRepoRoot?.(dir)

    await mockState.runMainCalls[0]!.fn()
    assert.notEqual(process.exitCode, 1)
    assert.deepEqual(mockState.debugCalls, [
      ['vowen:check', 'All files are within the size cap'],
    ])

    writeExceptions(
      dir,
      JSON.stringify({
        allow: [{ path: 'corpus/exempt.bin', reason: 'test fixture' }],
      }),
    )
    createSparseFile(path.join(dir, 'corpus/exempt.bin'), TWO_MIB + 500)
    createSparseFile(path.join(dir, 'build-ignored.bin'), TWO_MIB + 400)
    createSparseFile(path.join(dir, 'a-small-over.bin'), TWO_MIB + 100)
    createSparseFile(path.join(dir, 'z-large-over.bin'), TWO_MIB + 300)

    mockState.gitHandler = () => ({ status: 0, stdout: 'build-ignored.bin\0' })
    const sorted = await validateFileSizes(dir)
    assert.deepEqual(
      sorted.map(v => v.file),
      ['z-large-over.bin', 'a-small-over.bin'],
    )

    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)
    assert.match(mockState.failMessages[0]!, /File size cap exceeded/)
    assert.ok(mockState.logMessages.some(m => m.includes('z-large-over.bin')))
    assert.ok(mockState.logMessages.some(m => m.includes('a-small-over.bin')))
  })
})
