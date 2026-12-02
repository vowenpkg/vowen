import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface BlockCommentsMockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errors: string[]
  fails: string[]
  gitSyncResult: { status: number | null; stdout: string | null | undefined }
  groupDepth: number
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.blockCommentsClosedOnceMocks')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-block-comments-'))

const mockState: BlockCommentsMockState = {
  debugCalls: [],
  errors: [],
  fails: [],
  gitSyncResult: { status: 0, stdout: '' },
  groupDepth: 0,
  isMain: true,
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:block-comments-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.blockCommentsClosedOnceMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:block-comments-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.blockCommentsClosedOnceMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:block-comments-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.blockCommentsClosedOnceMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.errors.push(msg),
              log: msg => state.errors.push(msg),
              warn: msg => state.errors.push(msg),
              error: msg => state.errors.push(msg),
              fail: msg => state.fails.push(msg),
              group: () => { state.groupDepth += 1 },
              groupEnd: () => { state.groupDepth -= 1 },
            }
          }
        `,
      }
    }
    if (url === 'mock:block-comments-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.blockCommentsClosedOnceMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:block-comments-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.blockCommentsClosedOnceMocks')]
          export function gitSync() { return state.gitSyncResult }
        `,
      }
    }
    if (url === 'mock:block-comments-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.blockCommentsClosedOnceMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/block-comments-are-closed-once.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:block-comments-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:block-comments-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:block-comments-script-output' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:block-comments-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:block-comments-git-exec' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:block-comments-debug' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  BLOCK_COMMENT_CLOSE,
  BLOCK_COMMENT_OPEN,
  SCANNED_EXTENSIONS,
  earlyCloseReason,
  findEarlyClosedBlockComments,
  findEarlyClosedBlockCommentsInTree,
  isBlockCommentScannedFile,
  main,
  trackedBlockCommentFiles,
} =
  await import('../../../../.vowen/scripts/check/block-comments-are-closed-once.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.debugCalls = []
  mockState.errors = []
  mockState.fails = []
  mockState.gitSyncResult = { status: 0, stdout: '' }
  mockState.groupDepth = 0
  rmSync(path.join(tempRoot, 'src'), { recursive: true, force: true })
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', () => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /block comment/)
  assert.match(entry.meta.help, /--quiet/)

  entry.fn()
  assert.equal(mockState.fails.length, 0)
})

test('isBlockCommentScannedFile filters by JS/TS extension and never-gated paths', () => {
  assert.equal(SCANNED_EXTENSIONS.has('.mts'), true)
  assert.equal(isBlockCommentScannedFile('src/index.mts'), true)
  assert.equal(isBlockCommentScannedFile('src\\nested\\app.tsx'), true)
  assert.equal(isBlockCommentScannedFile('README.md'), false)
  assert.equal(isBlockCommentScannedFile('src/lib.rs'), false)
  assert.equal(
    isBlockCommentScannedFile('scripts/repo/bootstrap/seed.mts'),
    false,
  )
})

test('earlyCloseReason handles docblock bodies, one-line comments, re-opened tails, and normal lines', () => {
  const open = BLOCK_COMMENT_OPEN
  const close = BLOCK_COMMENT_CLOSE

  assert.equal(earlyCloseReason('* normal docblock line'), undefined)
  assert.equal(earlyCloseReason(`${close}`), undefined)
  assert.match(
    earlyCloseReason(`* packages/${close}src/**`) ?? '',
    /docblock body line/,
  )

  assert.equal(earlyCloseReason('const x = 1'), undefined)
  assert.equal(earlyCloseReason(`${open} unclosed start`), undefined)
  assert.equal(earlyCloseReason(`${open} single line ${close}`), undefined)
  assert.equal(earlyCloseReason(`${open}/`), undefined)
  assert.equal(
    earlyCloseReason(`${open} first ${close} code ${open} second ${close}`),
    undefined,
  )
  assert.match(
    earlyCloseReason(`${open} packages/${close}src/index.ts ${close}`) ?? '',
    /one-line block comment/,
  )
})

test('findEarlyClosedBlockComments reports 1-based lines across LF and CRLF', () => {
  const open = BLOCK_COMMENT_OPEN
  const close = BLOCK_COMMENT_CLOSE
  const text = [
    open,
    ` * glob packages/${close}src`,
    ` ${close}`,
    `${open} a ${close} b ${close}`,
  ].join('\r\n')
  const findings = findEarlyClosedBlockComments('src/a.mts', text)
  assert.equal(findings.length, 2)
  assert.equal(findings[0]!.file, 'src/a.mts')
  assert.equal(findings[0]!.line, 2)
  assert.equal(findings[1]!.line, 4)
})

test('trackedBlockCommentFiles handles git failures, null stdout, and filters tracked paths', () => {
  resetMocks()
  mockState.gitSyncResult = { status: 1, stdout: 'src/a.mts\n' }
  assert.deepEqual(trackedBlockCommentFiles(tempRoot), [])

  mockState.gitSyncResult = { status: 0, stdout: null }
  assert.deepEqual(trackedBlockCommentFiles(tempRoot), [])

  mockState.gitSyncResult = {
    status: 0,
    stdout:
      '\n  src/a.mts  \nREADME.md\nscripts/repo/bootstrap/out.mts\nsrc/b.ts\n',
  }
  assert.deepEqual(trackedBlockCommentFiles(tempRoot), [
    'src/a.mts',
    'src/b.ts',
  ])
})

test('findEarlyClosedBlockCommentsInTree skips unreadable files and aggregates findings', () => {
  resetMocks()
  const srcDir = path.join(tempRoot, 'src')
  mkdirSync(srcDir, { recursive: true })
  writeFileSync(
    path.join(srcDir, 'clean.mts'),
    `${BLOCK_COMMENT_OPEN} ok ${BLOCK_COMMENT_CLOSE}\n`,
    'utf8',
  )
  writeFileSync(
    path.join(srcDir, 'bad.mts'),
    ` * bad ${BLOCK_COMMENT_CLOSE} tail\n`,
    'utf8',
  )
  mockState.gitSyncResult = {
    status: 0,
    stdout: 'src/missing.mts\nsrc/clean.mts\nsrc/bad.mts\n',
  }

  const findings = findEarlyClosedBlockCommentsInTree(tempRoot)
  assert.equal(findings.length, 1)
  assert.equal(findings[0]!.file, 'src/bad.mts')
  assert.equal(findings[0]!.line, 1)
})

test('main handles clean, --quiet, and failing runs with exitCode', () => {
  const origArgv = process.argv
  const origExitCode = process.exitCode
  try {
    resetMocks()
    mockState.gitSyncResult = { status: 0, stdout: '' }
    process.argv = ['node', 'block-comments-are-closed-once.mts']
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]!.ns, 'vowen:check')

    resetMocks()
    process.argv = ['node', 'block-comments-are-closed-once.mts', '--quiet']
    main()
    assert.equal(mockState.debugCalls.length, 0)

    resetMocks()
    const srcDir = path.join(tempRoot, 'src')
    mkdirSync(srcDir, { recursive: true })
    writeFileSync(
      path.join(srcDir, 'bad.mts'),
      `${BLOCK_COMMENT_OPEN} a ${BLOCK_COMMENT_CLOSE} b ${BLOCK_COMMENT_CLOSE}\n`,
      'utf8',
    )
    mockState.gitSyncResult = { status: 0, stdout: 'src/bad.mts\n' }
    process.argv = ['node', 'block-comments-are-closed-once.mts']
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.groupDepth, 0)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /1 block comment\(s\) close early/)
    assert.ok(mockState.errors.some(line => line.includes('src/bad.mts:1')))
  } finally {
    process.argv = origArgv
    process.exitCode = origExitCode
  }
})
