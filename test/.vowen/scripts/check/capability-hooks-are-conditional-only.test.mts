import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface LogEntry {
  level: 'fail' | 'log'
  message: string
}

interface EntryCall {
  fn: () => Promise<void> | void
  meta: unknown
}

interface MockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  entryCalls: EntryCall[]
  logs: LogEntry[]
  repoRoot: string
}

const MOCK_KEY = Symbol.for(
  'vowen.test.capabilityHooksAreConditionalOnly.mocks',
)
const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_PATH = path.join(
  SCRIPTS_DIR,
  'check/capability-hooks-are-conditional-only.mts',
)

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const mockState: MockState = {
  debugCalls: [],
  entryCalls: [],
  logs: [],
  repoRoot: '',
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${scriptUrl('paths.mts')}?cap-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.capabilityHooksAreConditionalOnly.mocks')]
          export let REPO_ROOT = state.repoRoot
          export function __syncRepoRoot() {
            REPO_ROOT = state.repoRoot
          }
        `,
      }
    }
    if (url === `${scriptUrl('process/script-output.mts')}?cap-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.capabilityHooksAreConditionalOnly.mocks')]
          const logger = {
            log(message) { state.logs.push({ level: 'log', message }) },
            fail(message) { state.logs.push({ level: 'fail', message }) },
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === `${scriptUrl('check/debug.mts')}?cap-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.capabilityHooksAreConditionalOnly.mocks')]
          export function debugNs(namespaces, ...args) {
            state.debugCalls.push({ namespaces, args })
          }
        `,
      }
    }
    if (url === `${scriptUrl('process/is-main-module.mts')}?cap-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === `${scriptUrl('process/main/run.mts')}?cap-mock=1`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.capabilityHooksAreConditionalOnly.mocks')]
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
          url: `${scriptUrl('paths.mts')}?cap-mock=1`,
        }
      }
      if (specifier === '../process/script-output.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('process/script-output.mts')}?cap-mock=1`,
        }
      }
      if (specifier === './debug.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('check/debug.mts')}?cap-mock=1`,
        }
      }
      if (specifier === '../process/is-main-module.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('process/is-main-module.mts')}?cap-mock=1`,
        }
      }
      if (specifier === '../process/main/run.mts') {
        return {
          shortCircuit: true,
          url: `${scriptUrl('process/main/run.mts')}?cap-mock=1`,
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod = await import(pathToFileURL(TARGET_PATH).href)
const mockedPaths = (await import(`${scriptUrl('paths.mts')}?cap-mock=1`)) as {
  __syncRepoRoot: () => void
}

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
})

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'capability-hooks-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function setRepoRoot(dir: string): void {
  mockState.repoRoot = dir
  mockedPaths.__syncRepoRoot()
}

test('findMisplacedCapabilityHooks handles absent dir, non-hook entries, and sorted capability matches', t => {
  const dir = makeTempDir(t)
  const missingDir = path.join(dir, 'absent')
  assert.deepEqual(mod.findMisplacedCapabilityHooks(missingDir), [])

  const hooksDir = path.join(dir, 'hooks')
  mkdirSync(hooksDir, { recursive: true })
  writeFileSync(path.join(hooksDir, 'index.cjs'), '// not a dir')
  mkdirSync(path.join(hooksDir, '_shared'), { recursive: true })
  mkdirSync(path.join(hooksDir, 'plain-hook'), { recursive: true })
  writeFileSync(
    path.join(hooksDir, 'plain-hook/index.mts'),
    '// normal hook without capability marker\nexport default {}\n',
  )
  mkdirSync(path.join(hooksDir, 'z-rust-hook'), { recursive: true })
  writeFileSync(
    path.join(hooksDir, 'z-rust-hook/index.mts'),
    '/**\n * @capability rust\n */\nexport default {}\n',
  )
  mkdirSync(path.join(hooksDir, 'a-swift-hook'), { recursive: true })
  writeFileSync(
    path.join(hooksDir, 'a-swift-hook/index.mts'),
    '// @capability swift\nexport default {}\n',
  )

  assert.deepEqual(mod.findMisplacedCapabilityHooks(hooksDir), [
    { capability: 'swift', hook: 'a-swift-hook' },
    { capability: 'rust', hook: 'z-rust-hook' },
  ])
})

test('main handles missing template dir, clean template dir, --quiet, and misplaced hooks', async t => {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
    mockState.debugCalls = []
    mockState.logs = []
  })

  // 1. Missing template hooks dir (non-quiet via runMain callback, and quiet)
  const memberDir = makeTempDir(t)
  setRepoRoot(memberDir)
  process.argv = ['node', 'script.mts']
  assert.equal(mockState.entryCalls.length, 1)
  await mockState.entryCalls[0]!.fn()
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]!.level, 'log')
  assert.match(mockState.logs[0]!.message, /no template tree here/)

  mockState.logs = []
  process.argv = ['node', 'script.mts', '--quiet']
  await mod.main()
  assert.equal(mockState.logs.length, 0)

  // 2. Template hooks dir present with no capability markers (non-quiet and quiet)
  const templateHooksDir = path.join(
    memberDir,
    'template/base/universal/.claude/hooks/vowen',
  )
  mkdirSync(path.join(templateHooksDir, 'universal-hook'), { recursive: true })
  writeFileSync(
    path.join(templateHooksDir, 'universal-hook/index.mts'),
    '// universal\n',
  )

  mockState.debugCalls = []
  process.argv = ['node', 'script.mts']
  await mod.main()
  assert.equal(mockState.debugCalls.length, 1)
  assert.equal(mockState.debugCalls[0]!.namespaces, 'vowen:check')

  mockState.debugCalls = []
  process.argv = ['node', 'script.mts', '--quiet']
  await mod.main()
  assert.equal(mockState.debugCalls.length, 0)

  // 3. Misplaced capability hook fails loud and sets exitCode = 1
  mkdirSync(path.join(templateHooksDir, 'cargo-guard'), { recursive: true })
  writeFileSync(
    path.join(templateHooksDir, 'cargo-guard/index.mts'),
    '// @capability rust\nexport default {}\n',
  )
  mockState.logs = []
  process.exitCode = undefined
  process.argv = ['node', 'script.mts']
  await mod.main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]!.level, 'fail')
  assert.match(mockState.logs[0]!.message, /1 @capability hook\(s\)/)
  assert.match(
    mockState.logs[0]!.message,
    /cargo-guard — belongs under template\/base\/conditional\/rust\//,
  )
})
