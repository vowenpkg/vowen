import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface DebugCall {
  readonly namespaces: string
  readonly args: unknown[]
}

interface LogCall {
  readonly level: 'fail' | 'error'
  readonly message: string
}

interface MockState {
  debugCalls: DebugCall[]
  logs: LogCall[]
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (value: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.odaiLegsMocks')
const mockState: MockState = {
  debugCalls: [],
  logs: [],
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:odai-legs-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:odai-legs-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.odaiLegsMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:odai-legs-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.odaiLegsMocks')]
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
    if (url === 'mock:odai-legs-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.odaiLegsMocks')]
          export function debugNs(namespaces, ...args) {
            state.debugCalls.push({ namespaces, args })
          }
        `,
      }
    }
    if (url === 'mock:odai-legs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.odaiLegsMocks')]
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
        '/.vowen/scripts/check/odai-legs-are-switched-on.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:odai-legs-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:odai-legs-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:odai-legs-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:odai-legs-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:odai-legs-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, odaiWorkflowsIn, SETUP_ODAI_USES } =
  await import('../../../../.vowen/scripts/check/odai-legs-are-switched-on.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function writeRepoFile(
  repoRoot: string,
  relPath: string,
  content: string,
): void {
  const abs = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

test('entrypoint registers main with SCRIPT_META and invokes main', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'odai-legs-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })

  mockState.setRepoRoot(dir)
  mockState.debugCalls = []
  mockState.logs = []
  process.argv = ['node', 'odai-legs-are-switched-on.mts', '--quiet']

  assert.equal(SETUP_ODAI_USES, './.github/actions/vowen/setup-odai')
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /on-device model/)
  assert.match(entry.meta.help, /odai-legs-are-switched-on\.mts/)

  assert.equal(entry.fn(), 0)
  assert.deepEqual(mockState.debugCalls, [])
  assert.deepEqual(mockState.logs, [])
})

test('odaiWorkflowsIn returns sorted matching yaml files and ignores missing, non-yaml, and unreadable entries', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'odai-legs-scan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.deepEqual(odaiWorkflowsIn(path.join(dir, 'missing')), [])

  const workflowsDir = path.join(dir, '.github', 'workflows')
  mkdirSync(workflowsDir, { recursive: true })
  writeFileSync(path.join(workflowsDir, 'README.md'), SETUP_ODAI_USES)
  writeFileSync(path.join(workflowsDir, 'notes.txt'), SETUP_ODAI_USES)
  writeFileSync(path.join(workflowsDir, 'plain.yml'), 'name: Plain\non: push\n')
  writeFileSync(
    path.join(workflowsDir, 'z-odai.yaml'),
    `steps:\n  - uses: ${SETUP_ODAI_USES}\n`,
  )
  writeFileSync(
    path.join(workflowsDir, 'a-odai.yml'),
    `steps:\n  - uses: ${SETUP_ODAI_USES}\n`,
  )
  // Directory ending in .yml causes readFileSync to throw EISDIR (fail-open).
  mkdirSync(path.join(workflowsDir, 'unreadable.yml'))

  assert.deepEqual(odaiWorkflowsIn(workflowsDir), ['a-odai.yml', 'z-odai.yaml'])
})

test('main returns 0 when no workflow provisions ODAI, logging only without --quiet', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'odai-legs-none-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })

  mockState.setRepoRoot(dir)

  mockState.debugCalls = []
  mockState.logs = []
  process.argv = ['node', 'odai-legs-are-switched-on.mts']
  assert.equal(main(), 0)
  assert.equal(mockState.debugCalls.length, 1)
  assert.equal(mockState.debugCalls[0]!.namespaces, 'vowen:check')
  assert.match(
    String(mockState.debugCalls[0]!.args[0]),
    /no workflow provisions the on-device model/,
  )
  assert.deepEqual(mockState.logs, [])

  mockState.debugCalls = []
  process.argv = ['node', 'odai-legs-are-switched-on.mts', '--quiet']
  assert.equal(main(), 0)
  assert.deepEqual(mockState.debugCalls, [])
})

test('main returns 1 with diagnostic errors when ODAI is provisioned without ai.localAssist opt-in', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'odai-legs-fail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })

  writeRepoFile(
    dir,
    '.github/workflows/ci.yml',
    `steps:\n  - uses: ${SETUP_ODAI_USES}\n`,
  )
  writeRepoFile(
    dir,
    '.github/workflows/nightly.yaml',
    `steps:\n  - uses: ${SETUP_ODAI_USES}\n`,
  )

  mockState.setRepoRoot(dir)
  mockState.debugCalls = []
  mockState.logs = []
  process.argv = ['node', 'odai-legs-are-switched-on.mts']

  assert.equal(main(), 1)
  assert.deepEqual(mockState.debugCalls, [])
  assert.equal(mockState.logs.length, 5)
  assert.equal(mockState.logs[0]!.level, 'fail')
  assert.match(mockState.logs[0]!.message, /never opted in/)
  assert.match(mockState.logs[1]!.message, /2 workflow\(s\)/)
  assert.match(mockState.logs[2]!.message, /vowen\.json/)
  assert.match(mockState.logs[3]!.message, /ci\.yml, nightly\.yaml/)
  assert.match(mockState.logs[4]!.message, /localAssist/)
})

test('main returns 0 when ODAI is provisioned and ai.localAssist is true, respecting --quiet', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'odai-legs-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })

  writeRepoFile(
    dir,
    '.github/workflows/ci.yml',
    `steps:\n  - uses: ${SETUP_ODAI_USES}\n`,
  )
  writeRepoFile(
    dir,
    '.config/repo/vowen.json',
    JSON.stringify({ ai: { localAssist: true } }),
  )

  mockState.setRepoRoot(dir)
  mockState.debugCalls = []
  mockState.logs = []
  process.argv = ['node', 'odai-legs-are-switched-on.mts']

  assert.equal(main(), 0)
  assert.deepEqual(mockState.logs, [])
  assert.equal(mockState.debugCalls.length, 1)
  assert.equal(mockState.debugCalls[0]!.namespaces, 'vowen:check')
  assert.match(
    String(mockState.debugCalls[0]!.args[0]),
    /1 workflow\(s\) provision the on-device model and the repo opted in\./,
  )

  mockState.debugCalls = []
  process.argv = ['node', 'odai-legs-are-switched-on.mts', '--quiet']
  assert.equal(main(), 0)
  assert.deepEqual(mockState.debugCalls, [])
})
