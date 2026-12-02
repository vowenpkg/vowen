import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { sharedTypescriptBinTscPath } from '../../../.vowen/scripts/paths/util.mts'

interface SpawnCall {
  args: string[]
  command: string
  options: Record<string, unknown>
}

interface TypeMockState {
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: {
      describe: string
      heavyJob?: string
      help: string
      json: string
    }
  }>
  runPreparedTypeCheck: (config: {
    check: () => Promise<number>
    repoDir: string
  }) => Promise<number>
  spawn: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => Promise<{ code: number }>
  tsconfigCheckPath: string
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/type.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.type.mocks')

const state: TypeMockState = {
  isMainModule: () => true,
  repoRoot: '/tmp/mock-vowen-repo',
  runMainCalls: [],
  runPreparedTypeCheck: async config => await config.check(),
  spawn: async () => ({ code: 0 }),
  tsconfigCheckPath: '/tmp/mock-vowen-repo/.config/vowen/tsconfig.check.json',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.type.mocks')]
export async function spawn(command, args, options) {
  return await state.spawn(command, args, options)
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.type.mocks')]
export const REPO_ROOT = state.repoRoot
export const TSCONFIG_CHECK_PATH = state.tsconfigCheckPath
`)

const PREPARE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.type.mocks')]
export async function runPreparedTypeCheck(config) {
  return await state.runPreparedTypeCheck(config)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.type.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.type.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === './paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === './types/prepare.mts') {
        return { shortCircuit: true, url: PREPARE_MOCK_URL }
      }
      if (specifier === './process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === './process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const typeModule = await import('../../../.vowen/scripts/type.mts')

test('entrypoint guard registers runTypeCheck with SCRIPT_META', async () => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.fn, typeModule.runTypeCheck)
  assert.deepEqual(entry.meta, {
    describe: 'checks vowen TypeScript with shared host admission',
    heavyJob: 'type',
    help: 'Usage: pnpm run type',
    json: 'result',
  })

  state.spawn = async () => ({ code: 0 })
  assert.equal(await entry.fn(), 0)
})

test('runTypeCheck spawns tsc under runPreparedTypeCheck and propagates exit codes', async () => {
  const spawnCalls: SpawnCall[] = []
  const preparedRepoDirs: string[] = []

  state.runPreparedTypeCheck = async config => {
    preparedRepoDirs.push(config.repoDir)
    return await config.check()
  }
  state.spawn = async (command, args, options) => {
    spawnCalls.push({ args, command, options })
    return { code: 0 }
  }

  const okCode = await typeModule.runTypeCheck()
  assert.equal(okCode, 0)
  assert.deepEqual(preparedRepoDirs, [state.repoRoot])
  assert.deepEqual(spawnCalls, [
    {
      args: ['--noEmit', '-p', state.tsconfigCheckPath],
      command: sharedTypescriptBinTscPath('node_modules'),
      options: { cwd: state.repoRoot, stdio: 'inherit', throws: false },
    },
  ])

  state.spawn = async () => ({ code: 2 })
  const failCode = await typeModule.runTypeCheck()
  assert.equal(failCode, 2)
})

test('CLI entrypoint responds to --describe --json and --help', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-type-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(parsed.name, 'type.mts')
  assert.equal(
    parsed.description,
    'checks vowen TypeScript with shared host admission',
  )

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run type/)
})
