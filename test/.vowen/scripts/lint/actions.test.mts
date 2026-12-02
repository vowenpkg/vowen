import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

interface LogCall {
  level: 'error' | 'log'
  message: string
}

interface ActionsMockState {
  args: string[]
  jactionlintBinary: string
  logs: LogCall[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null; stderr?: string; stdout?: string }
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/lint/actions.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.lintActionsMocks')

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-lint-actions-'))
const fakeBinPath = path.join(tempRoot, 'jactionlint-bin')

const mockState: ActionsMockState = {
  args: [],
  jactionlintBinary: fakeBinPath,
  logs: [],
  repoRoot: tempRoot,
  runMainCalls: [],
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintActionsMocks')]
export function getScriptArgs() {
  return [...state.args]
}
export function getScriptLogger() {
  return {
    log(message) {
      state.logs.push({ level: 'log', message: String(message) })
    },
    error(message) {
      state.logs.push({ level: 'error', message: String(message) })
    },
  }
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintActionsMocks')]
export function spawnSync(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args: [...args], options })
  return state.spawnHandler(command, args, options)
}
`)

const JACTIONLINT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintActionsMocks')]
export function managedJactionlintBinary() {
  return state.jactionlintBinary
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintActionsMocks')]
export const REPO_ROOT = state.repoRoot
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() {
  return true
}
`)

const RUN_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintActionsMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === '../setup/security/lib/jactionlint.mts') {
        return { shortCircuit: true, url: JACTIONLINT_MOCK_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: RUN_MAIN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } = await import('../../../../.vowen/scripts/lint/actions.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function resetState(): void {
  mockState.args = []
  mockState.jactionlintBinary = fakeBinPath
  mockState.logs.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0, stderr: '', stdout: '' })
  process.exitCode = undefined
  rmSync(path.join(tempRoot, '.github'), { force: true, recursive: true })
  rmSync(fakeBinPath, { force: true })
}

test.afterEach(() => {
  process.exitCode = undefined
})

function setupWorkflowsAndBinary(): void {
  mkdirSync(path.join(tempRoot, '.github', 'workflows'), { recursive: true })
  writeFileSync(fakeBinPath, '#!/bin/sh\n')
}

test('actions entrypoint registers SCRIPT_META and skips when .github/workflows is absent', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')
  assert.match(mockState.runMainCalls[0]!.meta.help, /--quiet/u)

  resetState()
  mockState.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message: 'No .github/workflows directory found; skipping jactionlint.',
    },
  ])

  resetState()
  mockState.args = ['--quiet']
  main()
  assert.deepEqual(mockState.logs, [])
})

test('actions fails when managed jactionlint binary is missing', () => {
  resetState()
  mkdirSync(path.join(tempRoot, '.github', 'workflows'), { recursive: true })

  main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]!.level, 'error')
  assert.match(mockState.logs[0]!.message, /jactionlint is not installed at/u)
})

test('actions reports git ls-files failures with and without stderr detail', () => {
  resetState()
  setupWorkflowsAndBinary()
  mockState.spawnHandler = () => ({
    status: 2,
    stderr: 'fatal: not a git repository',
    stdout: '',
  })

  main()
  assert.equal(process.exitCode, 2)
  assert.match(mockState.logs[0]!.message, /fatal: not a git repository/u)

  resetState()
  setupWorkflowsAndBinary()
  mockState.spawnHandler = () => ({
    status: null,
    stderr: '',
    stdout: '',
  })

  main()
  assert.equal(process.exitCode, 1)
  assert.match(
    mockState.logs[0]!.message,
    /Could not list GitHub Actions source files/u,
  )
})

test('actions skips when git ls-files finds no GitHub Actions files', () => {
  resetState()
  setupWorkflowsAndBinary()
  mockState.spawnHandler = () => ({
    status: 0,
    stderr: '',
    stdout: '.github/CODEOWNERS\0.github/workflows/README.md\0',
  })

  main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message: 'No GitHub Actions source files found; skipping jactionlint.',
    },
  ])
})

test('actions runs jactionlint on matching files and handles pass and failure modes', () => {
  resetState()
  setupWorkflowsAndBinary()
  const matchedFiles = [
    '.github/workflows/ci.yml',
    '.github/workflows/release.yaml',
    '.github/workflows/actions.lock',
    '.github/actions/build/action.yml',
    '.github/actions/deploy/action.yaml',
    '.github/dependabot.yml',
    '.github/dependabot.yaml',
  ]
  mockState.spawnHandler = () => ({
    status: 0,
    stderr: '',
    stdout: `${[...matchedFiles, '.github/ISSUE_TEMPLATE.md'].join('\0')}\0`,
  })

  main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.spawnCalls.length, 2)
  assert.deepEqual(mockState.spawnCalls[1], {
    args: [
      '--profile=correctness',
      '--shellcheck=',
      '--min-severity=error',
      ...matchedFiles,
    ],
    command: fakeBinPath,
    options: { cwd: tempRoot, stdio: 'inherit' },
  })
  assert.deepEqual(mockState.logs, [
    { level: 'log', message: 'Running jactionlint on GitHub Actions files…' },
    { level: 'log', message: 'jactionlint passed.' },
  ])

  resetState()
  setupWorkflowsAndBinary()
  mockState.args = ['--quiet']
  mockState.spawnHandler = command => {
    if (command === 'git') {
      return {
        status: 0,
        stderr: '',
        stdout: '.github/workflows/ci.yml\0',
      }
    }
    return {
      status: 1,
      stderr: '',
      stdout: 'ci.yml:1:1: invalid syntax',
    }
  }

  main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.spawnCalls[1]!.options['stdio'], 'pipe')
  assert.deepEqual(mockState.logs, [
    { level: 'log', message: 'ci.yml:1:1: invalid syntax' },
  ])

  resetState()
  setupWorkflowsAndBinary()
  mockState.spawnHandler = command => {
    if (command === 'git') {
      return {
        status: 0,
        stderr: '',
        stdout: '.github/workflows/ci.yml\0',
      }
    }
    return { status: 1, stderr: '', stdout: '' }
  }

  main()
  assert.equal(process.exitCode, 1)
  assert.deepEqual(mockState.logs, [
    { level: 'log', message: 'Running jactionlint on GitHub Actions files…' },
  ])
})
