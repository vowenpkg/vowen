import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, afterEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface FixRustMockState {
  infoLogs: string[]
  failLogs: string[]
  isMain: boolean
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  statuses: Array<number | null>
  stdioValues: unknown[]
}

const MOCK_KEY = Symbol.for('vowen.test.fix.rust')
const state: FixRustMockState = {
  infoLogs: [],
  failLogs: [],
  isMain: true,
  runMainCalls: [],
  spawnCalls: [],
  statuses: [0, 0],
  stdioValues: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const RUST_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/fix/rust.mts', import.meta.url),
)
const RUST_URL = pathToFileURL(RUST_PATH).href
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const MAIN_RUN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const MOCK_BY_TARGET = new Map<string, { mockUrl: string; source: string }>([
  [
    CHILD_PROCESS_URL,
    {
      mockUrl: 'mock:fix-rust-child-process',
      source: `
const state = globalThis[Symbol.for('vowen.test.fix.rust')]
export function spawnSync(command, args, options) {
  const index = state.spawnCalls.length
  state.spawnCalls.push({ command, args, options })
  return {
    status: index < state.statuses.length ? state.statuses[index] : 0,
  }
}
`,
    },
  ],
  [
    SCRIPT_OUTPUT_URL,
    {
      mockUrl: 'mock:fix-rust-script-output',
      source: `
const state = globalThis[Symbol.for('vowen.test.fix.rust')]
export function getScriptLogger() {
  return {
    info(message) {
      state.infoLogs.push(message)
    },
    fail(message) {
      state.failLogs.push(message)
    },
  }
}
export function scriptStdio(stdio) {
  state.stdioValues.push(stdio)
  return stdio
}
`,
    },
  ],
  [
    IS_MAIN_URL,
    {
      mockUrl: 'mock:fix-rust-is-main',
      source: `
const state = globalThis[Symbol.for('vowen.test.fix.rust')]
export function isMainModule() {
  return state.isMain
}
`,
    },
  ],
  [
    MAIN_RUN_URL,
    {
      mockUrl: 'mock:fix-rust-run-main',
      source: `
const state = globalThis[Symbol.for('vowen.test.fix.rust')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`,
    },
  ],
])

const MOCK_BY_URL = new Map(
  [...MOCK_BY_TARGET.values()].map(entry => [entry.mockUrl, entry.source]),
)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUST_URL) {
      const resolved = nextResolve(specifier, context)
      const entry = MOCK_BY_TARGET.get(resolved.url)
      if (entry) {
        return { ...resolved, shortCircuit: true, url: entry.mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = MOCK_BY_URL.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const rustModule = await import('../../../../.vowen/scripts/fix/rust.mts')

afterEach(() => {
  state.infoLogs = []
  state.failLogs = []
  state.spawnCalls = []
  state.statuses = [0, 0]
  state.stdioValues = []
})

test('planFixRustSteps orders lint-rust --fix before fmt-rust', () => {
  assert.deepEqual(rustModule.planFixRustSteps(), [
    {
      args: ['.vowen/scripts/lint/rust.mts', '--fix'],
      label: 'lint-rust --fix',
    },
    {
      args: ['.vowen/scripts/fmt/rust.mts'],
      label: 'fmt-rust',
    },
  ])
})

test('entrypoint registers main with runMain when loaded as main module', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /Rust auto-fix pair/)
  assert.match(String(entry.meta.help), /node \.vowen\/scripts\/fix\/rust\.mts/)

  process.exitCode = 0
  entry.fn()
  assert.equal(state.spawnCalls.length, 2)
  assert.equal(process.exitCode, 0)
})

test('main runs both steps and reports clean when both succeed', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  process.exitCode = 0

  rustModule.main()

  assert.equal(state.spawnCalls.length, 2)
  assert.equal(state.spawnCalls[0]?.command, process.execPath)
  assert.deepEqual(state.spawnCalls[0]?.args, [
    '.vowen/scripts/lint/rust.mts',
    '--fix',
  ])
  assert.deepEqual(state.spawnCalls[1]?.args, ['.vowen/scripts/fmt/rust.mts'])
  assert.deepEqual(state.stdioValues, ['inherit', 'inherit'])
  assert.equal(state.failLogs.length, 0)
  assert.equal(state.infoLogs.at(-1), 'fix-rust: clean.')
  assert.equal(process.exitCode, 0)
})

test('main still runs fmt-rust when lint-rust --fix fails and exits 1', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  process.exitCode = 0
  state.statuses = [2, 0]

  rustModule.main()

  assert.equal(state.spawnCalls.length, 2)
  assert.equal(state.failLogs.length, 1)
  assert.match(state.failLogs[0]!, /lint-rust --fix or fmt-rust failed/)
  assert.equal(process.exitCode, 1)
  assert.ok(!state.infoLogs.includes('fix-rust: clean.'))
})

test('main sets exitCode 1 when fmt-rust fails or exits via signal', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  process.exitCode = 0
  state.statuses = [0, null]

  rustModule.main()

  assert.equal(state.spawnCalls.length, 2)
  assert.equal(state.failLogs.length, 1)
  assert.equal(process.exitCode, 1)
})

test('CLI entrypoint responds to --describe --json and --help', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fix-rust-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = nodeSpawnSync(
    process.execPath,
    [RUST_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(manifest.name, 'rust.mts')

  const helpRun = nodeSpawnSync(process.execPath, [RUST_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: node \.vowen\/scripts\/fix\/rust\.mts/)
})
