import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface MockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errors: string[]
  fails: string[]
  isMain: boolean
  readErrorPaths: Set<string>
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  statErrorPaths: Set<string>
}

const MOCK_KEY = Symbol.for('vowen.test.envKillSwitchesAtCommitMocks')
const TARGET_PATH = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts/check/env-kill-switches-are-absent-at-commit.mts',
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-env-kill-switches-'))

const mockState: MockState = {
  debugCalls: [],
  errors: [],
  fails: [],
  isMain: true,
  readErrorPaths: new Set(),
  repoRoot: tempRoot,
  runMainCalls: [],
  statErrorPaths: new Set(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:env-kill-switches-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.envKillSwitchesAtCommitMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:env-kill-switches-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.envKillSwitchesAtCommitMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:env-kill-switches-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.envKillSwitchesAtCommitMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.errors.push(msg),
              log: msg => state.errors.push(msg),
              warn: msg => state.errors.push(msg),
              error: msg => state.errors.push(msg),
              fail: msg => state.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:env-kill-switches-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.envKillSwitchesAtCommitMocks')]
          export let REPO_ROOT = state.repoRoot
          export function __syncRepoRoot() {
            REPO_ROOT = state.repoRoot
          }
        `,
      }
    }
    if (url === 'mock:env-kill-switches-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.envKillSwitchesAtCommitMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:env-kill-switches-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.envKillSwitchesAtCommitMocks')]
          export function readdirSync(p, ...rest) {
            return realFs.readdirSync(p, ...rest)
          }
          export function statSync(p, ...rest) {
            if (state.statErrorPaths.has(String(p))) {
              throw new Error('ENOENT: stat blocked in test')
            }
            return realFs.statSync(p, ...rest)
          }
          export function readFileSync(p, ...rest) {
            if (state.readErrorPaths.has(String(p))) {
              throw new Error('EACCES: read blocked in test')
            }
            return realFs.readFileSync(p, ...rest)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:env-kill-switches-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:env-kill-switches-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return {
          shortCircuit: true,
          url: 'mock:env-kill-switches-script-output',
        }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:env-kill-switches-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:env-kill-switches-debug' }
      }
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:env-kill-switches-fs' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { collectHookFiles, main, scanHooks, scanText } = await import(TARGET_URL)
const mockedPaths = (await import('mock:env-kill-switches-paths')) as {
  __syncRepoRoot: () => void
}

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function resetMocks(repoRoot = tempRoot): void {
  mockState.debugCalls = []
  mockState.errors = []
  mockState.fails = []
  mockState.readErrorPaths.clear()
  mockState.statErrorPaths.clear()
  mockState.repoRoot = repoRoot
  mockedPaths.__syncRepoRoot()
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'env-kill-switches-case-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', () => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /kill-switches/)
  assert.match(entry.meta.help, /--quiet/)

  entry.fn()
  assert.equal(mockState.fails.length, 0)
})

test('scanText detects all banned kill-switch patterns once per matching line', () => {
  const tokenPrefix = 'VOWEN_'
  const envVarToken = `${tokenPrefix}DEMO_DISABLED`
  const envRead = `const off = process.env['FOO_DISABLED']`
  const disabledField = '  disabledEnvVar: "X",'
  const helperCall = 'if (isHookDisabled()) return'
  const multiMatch = `// disabledEnvVar and ${envVarToken}`

  const text = [
    'const clean = true',
    disabledField,
    helperCall,
    envRead,
    `// ${envVarToken}`,
    multiMatch,
  ].join('\r\n')

  const hits = scanText('.claude/hooks/vowen/demo/index.mts', text)
  assert.equal(hits.length, 5)
  assert.deepEqual(hits[0], {
    file: '.claude/hooks/vowen/demo/index.mts',
    line: 2,
    text: 'disabledEnvVar: "X",',
  })
  assert.equal(hits[1]!.line, 3)
  assert.equal(hits[2]!.line, 4)
  assert.equal(hits[3]!.line, 5)
  assert.equal(hits[4]!.line, 6)
})

test('collectHookFiles recurses, filters scannable files, and handles skipped/error paths', t => {
  resetMocks()
  const missingDir = path.join(tempRoot, 'does-not-exist')
  assert.deepEqual(collectHookFiles(missingDir), [])

  const root = makeTempDir(t)
  const hooksDir = path.join(root, '.claude', 'hooks', 'vowen')
  const hookDir = path.join(hooksDir, 'my-hook')
  const exemptDir = path.join(hooksDir, 'env-kill-switches-are-absent-at-edit')
  const hiddenDir = path.join(hooksDir, '.hidden')
  const nodeModulesDir = path.join(hooksDir, 'node_modules')

  mkdirSync(hookDir, { recursive: true })
  mkdirSync(exemptDir, { recursive: true })
  mkdirSync(hiddenDir, { recursive: true })
  mkdirSync(nodeModulesDir, { recursive: true })

  const indexFile = path.join(hookDir, 'index.mts')
  const readmeFile = path.join(hookDir, 'README.md')
  const testFile = path.join(hookDir, 'index.test.mts')
  const helperFile = path.join(hookDir, 'helper.mts')
  const statErrFile = path.join(hookDir, 'stat-fail.mts')

  writeFileSync(indexFile, 'export {}\n', 'utf8')
  writeFileSync(readmeFile, '# My Hook\n', 'utf8')
  writeFileSync(testFile, 'export {}\n', 'utf8')
  writeFileSync(helperFile, 'export {}\n', 'utf8')
  writeFileSync(statErrFile, 'export {}\n', 'utf8')
  writeFileSync(
    path.join(exemptDir, 'index.mts'),
    'const disabledEnvVar = 1\n',
    'utf8',
  )
  writeFileSync(
    path.join(hiddenDir, 'index.mts'),
    'const disabledEnvVar = 1\n',
    'utf8',
  )
  writeFileSync(
    path.join(nodeModulesDir, 'index.mts'),
    'const disabledEnvVar = 1\n',
    'utf8',
  )

  mockState.statErrorPaths.add(statErrFile)

  const collected = collectHookFiles(hooksDir).toSorted()
  assert.deepEqual(collected, [readmeFile, indexFile, testFile].toSorted())
})

test('scanHooks scans vowen and repo hook trees and skips unreadable files', t => {
  const root = makeTempDir(t)
  resetMocks(root)

  const vowenHook = path.join(root, '.claude', 'hooks', 'vowen', 'guard')
  const repoHook = path.join(root, '.claude', 'hooks', 'repo', 'local')
  mkdirSync(vowenHook, { recursive: true })
  mkdirSync(repoHook, { recursive: true })

  const unreadable = path.join(vowenHook, 'README.md')
  const badRepoFile = path.join(repoHook, 'index.mts')
  const cleanVowenFile = path.join(vowenHook, 'index.mts')

  writeFileSync(unreadable, 'disabledEnvVar\n', 'utf8')
  writeFileSync(cleanVowenFile, 'export const ok = true\n', 'utf8')
  writeFileSync(badRepoFile, 'if (isHookDisabled()) {}\n', 'utf8')

  mockState.readErrorPaths.add(unreadable)

  const hits = scanHooks(root)
  assert.equal(hits.length, 1)
  assert.equal(
    hits[0]!.file,
    path.join('.claude', 'hooks', 'repo', 'local', 'index.mts'),
  )
  assert.equal(hits[0]!.line, 1)
  assert.equal(hits[0]!.text, 'if (isHookDisabled()) {}')
})

test('main handles clean, --quiet, and failing runs with exitCode', t => {
  const origArgv = process.argv
  const origExitCode = process.exitCode
  try {
    const cleanRoot = makeTempDir(t)
    mkdirSync(path.join(cleanRoot, '.claude', 'hooks', 'vowen', 'ok'), {
      recursive: true,
    })
    writeFileSync(
      path.join(cleanRoot, '.claude', 'hooks', 'vowen', 'ok', 'index.mts'),
      'export const ok = 1\n',
      'utf8',
    )

    resetMocks(cleanRoot)
    process.argv = ['node', 'env-kill-switches-are-absent-at-commit.mts']
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]!.ns, 'vowen:check')
    assert.match(
      String(mockState.debugCalls[0]!.args[0]),
      /no env kill-switches/,
    )

    resetMocks(cleanRoot)
    process.argv = [
      'node',
      'env-kill-switches-are-absent-at-commit.mts',
      '--quiet',
    ]
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 0)

    const badRoot = makeTempDir(t)
    mkdirSync(path.join(badRoot, '.claude', 'hooks', 'vowen', 'bad'), {
      recursive: true,
    })
    writeFileSync(
      path.join(badRoot, '.claude', 'hooks', 'vowen', 'bad', 'index.mts'),
      'const disabledEnvVar = "X"\n',
      'utf8',
    )

    resetMocks(badRoot)
    process.argv = ['node', 'env-kill-switches-are-absent-at-commit.mts']
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.debugCalls.length, 0)
    assert.equal(mockState.fails.length, 2)
    assert.match(mockState.fails[0]!, /env kill-switch references/)
    assert.match(mockState.fails[1]!, /index\.mts:1 — const disabledEnvVar/)
    assert.equal(mockState.errors.length, 1)
    assert.match(mockState.errors[0]!, /Allow <X> bypass/)
  } finally {
    process.argv = origArgv
    process.exitCode = origExitCode
  }
})
