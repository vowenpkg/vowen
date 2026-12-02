import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface LogEntry {
  level: 'error' | 'info' | 'warn'
  message: string
}

interface EntryCall {
  fn: () => void
  meta: unknown
}

interface MockState {
  entryCalls: EntryCall[]
  logs: LogEntry[]
  repoRoot: string
}

const MOCK_KEY = Symbol.for('vowen.test.bypassPhrasesAreMetadata.mocks')
const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_PATH = path.join(
  SCRIPTS_DIR,
  'check/bypass-phrases-are-metadata.mts',
)

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const mockState: MockState = {
  entryCalls: [],
  logs: [],
  repoRoot: '',
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${scriptUrl('paths.mts')}?bypass-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.bypassPhrasesAreMetadata.mocks')]
          export let REPO_ROOT = state.repoRoot
          export function __syncRepoRoot() {
            REPO_ROOT = state.repoRoot
          }
        `,
      }
    }
    if (url === `${scriptUrl('process/script-output.mts')}?bypass-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.bypassPhrasesAreMetadata.mocks')]
          const logger = {
            info(message) { state.logs.push({ level: 'info', message }) },
            warn(message) { state.logs.push({ level: 'warn', message }) },
            error(message) { state.logs.push({ level: 'error', message }) },
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === `${scriptUrl('process/is-main-module.mts')}?bypass-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === `${scriptUrl('process/main/run.mts')}?bypass-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.bypassPhrasesAreMetadata.mocks')]
          export function runMain(fn, meta) {
            state.entryCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === pathToFileURL(TARGET_PATH).href) {
      if (specifier === '../paths.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('paths.mts')}?bypass-mock=1`,
        }
      }
      if (specifier === '../process/script-output.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('process/script-output.mts')}?bypass-mock=1`,
        }
      }
      if (specifier === '../process/is-main-module.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('process/is-main-module.mts')}?bypass-mock=1`,
        }
      }
      if (specifier === '../process/main/run.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('process/main/run.mts')}?bypass-mock=1`,
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod = await import(pathToFileURL(TARGET_PATH).href)
const mockedPaths = (await import(
  `${scriptUrl('paths.mts')}?bypass-mock=1`
)) as {
  __syncRepoRoot: () => void
}

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
})

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bypass-phrases-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function setRepoRoot(dir: string): void {
  mockState.repoRoot = dir
  mockedPaths.__syncRepoRoot()
}

test('pure helpers extract metadata, strip comments, and classify hook bypasses', () => {
  const sourceWithMeta = `
    // Allow comment-only bypass
    /* Allow block-comment-only bypass */
    export default defineHook({
      bypass: ['first-slug', "second-slug"],
      run() {
        return 'Allow first-slug bypass or Allow cross-ref bypass'
      },
    })
  `
  assert.deepEqual(mod.declaredBypassSlugs(sourceWithMeta), [
    'first-slug',
    'second-slug',
  ])
  assert.equal(
    mod.stripComments('/* block */ const x = 1 // line\nconst y = 2'),
    '  const x = 1  \nconst y = 2',
  )
  assert.deepEqual(mod.referencedBypassSlugs(sourceWithMeta), [
    'first-slug',
    'cross-ref',
  ])

  const declaredAnywhere = new Set(['cross-ref'])
  assert.equal(mod.classifyHookBypass(sourceWithMeta, declaredAnywhere), 'ok')
  assert.equal(
    mod.classifyHookBypass(
      'export default defineHook({ run() {} })',
      new Set(),
    ),
    'ok',
  )
  assert.equal(
    mod.classifyHookBypass(
      "export default defineHook({ run() { return 'Allow undeclared-one bypass' } })",
      new Set(),
    ),
    'fail',
  )
  assert.equal(
    mod.classifyHookBypass(
      "export function run() { return 'Allow legacy-one bypass' }",
      new Set(),
    ),
    'legacy',
  )
})

test('vowenHooksDir prefers authored template hooks over live .claude hooks', t => {
  const dir = makeTempDir(t)
  assert.equal(mod.vowenHooksDir(dir), undefined)

  const liveDir = path.join(dir, '.claude/hooks/vowen')
  mkdirSync(liveDir, { recursive: true })
  assert.equal(mod.vowenHooksDir(dir), liveDir)

  const authoredDir = path.join(
    dir,
    'template/base/universal/.claude/hooks/vowen',
  )
  mkdirSync(authoredDir, { recursive: true })
  assert.equal(mod.vowenHooksDir(dir), authoredDir)
})

test('main handles absent hooks dir, clean/legacy pass, and undeclared failures', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    mockState.logs = []
  })

  // 1. No hooks dir -> info log and return (exercised via runMain callback too)
  const emptyDir = makeTempDir(t)
  setRepoRoot(emptyDir)
  mockState.logs = []
  process.exitCode = undefined
  assert.equal(mockState.entryCalls.length, 1)
  mockState.entryCalls[0]!.fn()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]!.level, 'info')
  assert.match(mockState.logs[0]!.message, /no vowen hooks dir/)

  // 2. Clean + legacy warning + skipped non-dir, dir without index.mts, unreadable index.mts
  const passDir = makeTempDir(t)
  const hooksDir = path.join(passDir, '.claude/hooks/vowen')
  mkdirSync(hooksDir, { recursive: true })
  writeFileSync(path.join(hooksDir, 'index.cjs'), '// loader')
  mkdirSync(path.join(hooksDir, '_shared'), { recursive: true })
  mkdirSync(path.join(hooksDir, 'unreadable/index.mts'), { recursive: true })

  mkdirSync(path.join(hooksDir, 'good-hook'), { recursive: true })
  writeFileSync(
    path.join(hooksDir, 'good-hook/index.mts'),
    "defineHook({ bypass: ['ok-slug'], run: () => 'Allow ok-slug bypass' })",
  )
  mkdirSync(path.join(hooksDir, 'legacy-hook'), { recursive: true })
  writeFileSync(
    path.join(hooksDir, 'legacy-hook/index.mts'),
    "export function legacy() { return 'Allow old-slug bypass' }",
  )

  setRepoRoot(passDir)
  mockState.logs = []
  process.exitCode = undefined
  mod.main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs.length, 2)
  assert.equal(mockState.logs[0]!.level, 'warn')
  assert.match(mockState.logs[0]!.message, /legacy-hook/)
  assert.equal(mockState.logs[1]!.level, 'info')
  assert.match(mockState.logs[1]!.message, /ok — every defineHook/)

  // 3. Failing defineHook referencing undeclared bypass phrase
  mkdirSync(path.join(hooksDir, 'bad-hook'), { recursive: true })
  writeFileSync(
    path.join(hooksDir, 'bad-hook/index.mts'),
    "defineHook({ run: () => 'Allow ghost-slug bypass' })",
  )
  mockState.logs = []
  process.exitCode = undefined
  mod.main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs[1]!.level, 'error')
  assert.match(mockState.logs[1]!.message, /1 hook\(s\) advertise/)
  assert.match(mockState.logs[1]!.message, /bad-hook/)
})
