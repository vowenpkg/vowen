import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, afterEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface BareDashMockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  isMain: boolean
  loggerCalls: Array<{ level: string; message: string }>
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
  spawnStdout: string | undefined
  throwReadPaths: Set<string>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/pnpm-run-flags-have-no-bare-dash.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const REAL_REPO_ROOT = path.resolve(import.meta.dirname, '../../../../')
const MOCK_SYMBOL = Symbol.for('vowen.test.pnpmRunFlagsHaveNoBareDash.mocks')

const initialTmpRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-bare-dash-init-'),
)

const state: BareDashMockState = {
  debugCalls: [],
  isMain: true,
  loggerCalls: [],
  repoRoot: initialTmpRoot,
  runMainCalls: [],
  spawnStdout: '',
  throwReadPaths: new Set(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const FS_MOCK_URL = inlineModule(`
import * as realFs from 'node:fs'
import path from 'node:path'
const state = globalThis[Symbol.for('vowen.test.pnpmRunFlagsHaveNoBareDash.mocks')]
const realRoot = ${JSON.stringify(REAL_REPO_ROOT)}
function remap(targetPath) {
  const abs = path.resolve(String(targetPath))
  if (abs === realRoot || abs.startsWith(realRoot + path.sep)) {
    const rel = abs.slice(realRoot.length).replace(/^[/\\\\]/, '')
    return path.join(state.repoRoot, rel)
  }
  return abs
}
export function existsSync(targetPath) {
  return realFs.existsSync(remap(targetPath))
}
export function readFileSync(targetPath, encoding) {
  const mapped = remap(targetPath)
  if (state.throwReadPaths.has(mapped)) {
    throw new Error('EACCES: read blocked')
  }
  return realFs.readFileSync(mapped, encoding)
}
`)

const SPAWN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.pnpmRunFlagsHaveNoBareDash.mocks')]
export async function spawn() {
  return { stdout: state.spawnStdout }
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.pnpmRunFlagsHaveNoBareDash.mocks')]
export function getScriptLogger() {
  return {
    info(message) { state.loggerCalls.push({ level: 'info', message: String(message) }) },
    log(message) { state.loggerCalls.push({ level: 'log', message: String(message) }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message: String(message) }) },
    error(message) { state.loggerCalls.push({ level: 'error', message: String(message) }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message: String(message) }) },
  }
}
`)

const DEBUG_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.pnpmRunFlagsHaveNoBareDash.mocks')]
export function debugNs(namespaces, ...args) {
  state.debugCalls.push({ namespaces, args })
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.pnpmRunFlagsHaveNoBareDash.mocks')]
export function isMainModule() {
  return state.isMain
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.pnpmRunFlagsHaveNoBareDash.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: FS_MOCK_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: SPAWN_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: DEBUG_MOCK_URL }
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
  rmSync(initialTmpRoot, { force: true, recursive: true })
})

const mod =
  await import('../../../../.vowen/scripts/check/pnpm-run-flags-have-no-bare-dash.mts')

const originalExitCode = process.exitCode

afterEach(() => {
  state.debugCalls = []
  state.loggerCalls = []
  state.repoRoot = initialTmpRoot
  state.spawnStdout = ''
  state.throwReadPaths.clear()
  process.exitCode = originalExitCode
})

function createTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-bare-dash-repo-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('findBareDashRuns detects bare double-dash flags and excuses JS comments', () => {
  assert.deepEqual(
    mod.findBareDashRuns('docs/run.md', 'pnpm run test --yes\n'),
    [],
  )

  const mdHits = mod.findBareDashRuns(
    'docs/run.md',
    [
      'clean line',
      '  pnpm run npm:approve -- --yes  ',
      'pnpm check -- --all',
    ].join('\r\n'),
  )
  assert.deepEqual(mdHits, [
    {
      file: 'docs/run.md',
      line: 2,
      text: 'pnpm run npm:approve -- --yes',
    },
    {
      file: 'docs/run.md',
      line: 3,
      text: 'pnpm check -- --all',
    },
  ])

  const tsHits = mod.findBareDashRuns(
    'scripts/run.mts',
    [
      '// pnpm run npm:approve -- --yes',
      '/* pnpm check -- --all */',
      'const cmd = "pnpm run npm:approve -- --yes"',
    ].join('\n'),
  )
  assert.deepEqual(tsHits, [
    {
      file: 'scripts/run.mts',
      line: 3,
      text: 'const cmd = "pnpm run npm:approve -- --yes"',
    },
  ])
})

test('main skips test paths, missing files, and unreadable files, and logs debugNs when clean', async t => {
  const repo = createTempRepo(t)
  state.repoRoot = repo

  // undefined stdout fallback
  state.spawnStdout = undefined
  process.exitCode = 0
  await mod.main()
  assert.equal(process.exitCode, 0)
  assert.equal(state.debugCalls.length, 1)
  assert.equal(state.debugCalls[0]!.namespaces, 'vowen:check')

  state.debugCalls = []
  mkdirSync(path.join(repo, 'test'), { recursive: true })
  mkdirSync(path.join(repo, 'scripts'), { recursive: true })
  writeFileSync(
    path.join(repo, 'test', 'fixture.mts'),
    'const bad = "pnpm run foo -- --bar"\n',
  )
  writeFileSync(
    path.join(repo, 'scripts', 'clean.mts'),
    '// pnpm run foo -- --bar\nexport const ok = true\n',
  )
  const unreadable = path.join(repo, 'scripts', 'unreadable.md')
  writeFileSync(unreadable, 'pnpm run foo -- --bar\n')
  state.throwReadPaths.add(unreadable)

  state.spawnStdout = [
    'test/fixture.mts',
    'scripts/missing.md',
    'scripts/unreadable.md',
    'scripts/clean.mts',
  ].join('\0')
  process.exitCode = 0
  await mod.main()
  assert.equal(process.exitCode, 0)
  assert.equal(state.loggerCalls.length, 0)
  assert.equal(state.debugCalls.length, 1)
})

test('main reports violations and sets exitCode = 1 when bare dash runs are found', async t => {
  const repo = createTempRepo(t)
  state.repoRoot = repo
  mkdirSync(path.join(repo, 'docs'), { recursive: true })
  writeFileSync(
    path.join(repo, 'docs', 'guide.md'),
    'Run `pnpm run npm:approve -- --yes`\n',
  )

  state.spawnStdout = 'docs/guide.md\0'
  process.exitCode = 0
  await mod.main()
  assert.equal(process.exitCode, 1)
  assert.equal(state.loggerCalls.filter(c => c.level === 'fail').length, 1)
  assert.ok(
    state.loggerCalls.some(
      c =>
        c.level === 'log' &&
        c.message.includes(
          'docs/guide.md:1: Run `pnpm run npm:approve -- --yes`',
        ),
    ),
  )
})

test('entrypoint registers runMain and CLI responds to --describe', async t => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /bare dash-dash/)
  assert.match(entry.meta.help, /pnpm-run-flags-have-no-bare-dash\.mts/)

  const repo = createTempRepo(t)
  state.repoRoot = repo
  state.spawnStdout = ''
  process.exitCode = 0
  await entry.fn()
  assert.equal(process.exitCode, 0)

  const cliResult = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(cliResult.status, 0, cliResult.stderr)
  assert.match(cliResult.stdout, /bare dash-dash/)
})
