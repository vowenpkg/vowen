import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PARTIAL_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/git/submodule/partial.mts',
      import.meta.url,
    ),
  ),
).href
const MOCK_KEY = Symbol.for('vowen.test.git.submodule.partial.mocks')

interface PartialMockState {
  checkGitVersionCalls: Array<[number, number, number]>
  cmdAddCalls: unknown[]
  cmdCloneCalls: unknown[]
  cmdRestoreSparseCalls: unknown[]
  cmdSaveSparseCalls: unknown[]
  errorLogs: string[]
  logs: string[]
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
}

const mockState: PartialMockState = {
  checkGitVersionCalls: [],
  cmdAddCalls: [],
  cmdCloneCalls: [],
  cmdRestoreSparseCalls: [],
  cmdSaveSparseCalls: [],
  errorLogs: [],
  logs: [],
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const IS_MAIN_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
export function isMainModule() {
  return true
}
`)}`

const RUN_MAIN_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.submodule.partial.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)}`

const SCRIPT_OUTPUT_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.submodule.partial.mocks')]
export function getScriptArgs() {
  return state.scriptArgs
}
`)}`

const INTERNAL_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.submodule.partial.mocks')]
export const logger = {
  log(msg) {
    state.logs.push(String(msg))
  },
  error(msg) {
    state.errorLogs.push(String(msg))
  },
}
export async function checkGitVersion(min) {
  state.checkGitVersionCalls.push(min)
}
`)}`

const COMMANDS_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.submodule.partial.mocks')]
export async function cmdAdd(opts) {
  state.cmdAddCalls.push(opts)
}
export async function cmdClone(opts) {
  state.cmdCloneCalls.push(opts)
}
export async function cmdRestoreSparse(opts) {
  state.cmdRestoreSparseCalls.push(opts)
}
export async function cmdSaveSparse(opts) {
  state.cmdSaveSparseCalls.push(opts)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === PARTIAL_URL) {
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: RUN_MAIN_MOCK_URL }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './partial/internal.mts') {
        return { shortCircuit: true, url: INTERNAL_MOCK_URL }
      }
      if (specifier === './partial/commands.mts') {
        return { shortCircuit: true, url: COMMANDS_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const { parseAddArgs, parseArgs } =
  await import('../../../../../.vowen/scripts/git/submodule/partial.mts')
const { ScriptExit } =
  await import('../../../../../.vowen/scripts/process/script-result.mts')

const initialRunMainCalls = [...mockState.runMainCalls]

beforeEach(() => {
  mockState.checkGitVersionCalls.length = 0
  mockState.cmdAddCalls.length = 0
  mockState.cmdCloneCalls.length = 0
  mockState.cmdRestoreSparseCalls.length = 0
  mockState.cmdSaveSparseCalls.length = 0
  mockState.errorLogs.length = 0
  mockState.logs.length = 0
  mockState.scriptArgs = []
})

test('module entrypoint registers main with runMain and script metadata', () => {
  assert.equal(initialRunMainCalls.length, 1)
  const entry = initialRunMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /partial submodules/i)
  assert.match(entry.meta.help, /git-partial-submodule/)
})

test('parseArgs handles flags, commands, empty argv, and unknown commands', () => {
  assert.deepEqual(parseArgs([]), {
    command: 'help',
    opts: { dryRun: false, verbose: false },
    rest: [],
  })

  assert.deepEqual(parseArgs(['-n', '-v', 'clone', 'vendor/a']), {
    command: 'clone',
    opts: { dryRun: true, verbose: true },
    rest: ['vendor/a'],
  })

  assert.deepEqual(
    parseArgs(['--dry-run', '--verbose', 'save-sparse', 'vendor/b']),
    {
      command: 'save-sparse',
      opts: { dryRun: true, verbose: true },
      rest: ['vendor/b'],
    },
  )

  assert.deepEqual(parseArgs(['restore-sparse', 'vendor/c']), {
    command: 'restore-sparse',
    opts: { dryRun: false, verbose: false },
    rest: ['vendor/c'],
  })

  assert.deepEqual(parseArgs(['add', 'https://example.com/r.git', 'sub/r']), {
    command: 'add',
    opts: { dryRun: false, verbose: false },
    rest: ['https://example.com/r.git', 'sub/r'],
  })

  assert.deepEqual(parseArgs(['bogus', 'extra']), {
    command: 'help',
    opts: { dryRun: false, verbose: false },
    rest: [],
  })
  assert.deepEqual(mockState.errorLogs, ['Unknown command: bogus'])
})

test('parseAddArgs parses flags and aborts when positional count is not 2', () => {
  const opts = parseAddArgs({ dryRun: true, verbose: false }, [
    '--branch',
    'main',
    '--name',
    'custom',
    '--sparse',
    'https://example.com/repo.git',
    'vendor/repo',
  ])
  assert.deepEqual(opts, {
    dryRun: true,
    verbose: false,
    branch: 'main',
    name: 'custom',
    path: 'vendor/repo',
    repository: 'https://example.com/repo.git',
    sparse: true,
  })

  const shortFlagOpts = parseAddArgs({ dryRun: false, verbose: true }, [
    '-b',
    'dev',
    'https://example.com/a.git',
    'vendor/a',
  ])
  assert.equal(shortFlagOpts.branch, 'dev')
  assert.equal(shortFlagOpts.sparse, false)

  assert.throws(
    () => parseAddArgs({ dryRun: false, verbose: false }, ['only-one']),
    error => error instanceof ScriptExit && error.exitCode === 1,
  )
  assert.match(
    mockState.errorLogs[0]!,
    /add requires <repository> <path>; got 1 positional args/,
  )
})

test('main dispatches help, dry-run, add, clone, save-sparse, and restore-sparse', async () => {
  const run = initialRunMainCalls[0]!.fn

  mockState.scriptArgs = []
  await run()
  assert.deepEqual(mockState.checkGitVersionCalls, [[2, 27, 0]])
  assert.equal(mockState.logs.length, 1)
  assert.match(mockState.logs[0]!, /Usage:/)

  mockState.logs.length = 0
  mockState.scriptArgs = [
    '--dry-run',
    'add',
    '--branch',
    'main',
    'https://example.com/x.git',
    'vendor/x',
  ]
  await run()
  assert.deepEqual(mockState.logs, ['DRY RUN:'])
  assert.deepEqual(mockState.cmdAddCalls, [
    {
      dryRun: true,
      verbose: false,
      branch: 'main',
      name: undefined,
      path: 'vendor/x',
      repository: 'https://example.com/x.git',
      sparse: false,
    },
  ])

  mockState.logs.length = 0
  mockState.scriptArgs = ['clone', 'vendor/a']
  await run()
  assert.deepEqual(mockState.cmdCloneCalls, [
    { dryRun: false, verbose: false, paths: ['vendor/a'] },
  ])

  mockState.scriptArgs = ['save-sparse', 'vendor/b']
  await run()
  assert.deepEqual(mockState.cmdSaveSparseCalls, [
    { dryRun: false, verbose: false, paths: ['vendor/b'] },
  ])

  mockState.scriptArgs = ['-v', 'restore-sparse', 'vendor/c']
  await run()
  assert.deepEqual(mockState.cmdRestoreSparseCalls, [
    { dryRun: false, verbose: true, paths: ['vendor/c'] },
  ])
})
