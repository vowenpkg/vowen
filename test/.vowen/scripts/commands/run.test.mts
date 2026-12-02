import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { CommandMetadata } from '../../../../.vowen/scripts/commands/metadata.mts'
import type { CommandGroup } from '../../../../.vowen/scripts/commands/types.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface RunMockState {
  isMainModule: boolean
  isWin32: boolean
  metadata: CommandMetadata
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
  scopedUpdateCalls: Array<{
    actions?: boolean | undefined
    externalTools: readonly string[]
    packages: readonly string[]
  }>
  scopedUpdateResult: number
  scriptArgs: string[]
  setRepoRoot: (value: string) => void
  spawnCalls: SpawnCall[]
  spawnHandler: (call: SpawnCall) => Promise<{ code: number }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/commands/run.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.commandsRunMocks')

function makeGroup(overrides: Partial<CommandGroup> = {}): CommandGroup {
  return {
    commands: {
      check: 'lint:check',
      fix: 'lint:fix',
      test: 'lint:test',
      update: 'lint:update',
    },
    sources: ['scripts/vowen/lint'],
    packages: ['oxlint'],
    externalTools: ['oxfmt-cli'],
    actions: false,
    ...overrides,
  }
}

function defaultMetadata(): CommandMetadata {
  return {
    groups: {
      lint: makeGroup(),
      lockstep: makeGroup({
        commands: {
          check: 'lockstep:check',
          fix: 'lockstep:fix',
          test: 'lockstep:test',
          update: 'lockstep:update',
        },
        sources: [],
        packages: [],
        externalTools: [],
      }),
    },
    scripts: {},
  }
}

const state: RunMockState = {
  isMainModule: true,
  isWin32: false,
  metadata: defaultMetadata(),
  repoRoot: '/mock-repo',
  runMainCalls: [],
  scopedUpdateCalls: [],
  scopedUpdateResult: 0,
  scriptArgs: [],
  setRepoRoot: value => {
    state.repoRoot = value
  },
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0 }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SPAWN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.commandsRunMocks')]
export function spawn(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  state.spawnCalls.push(call)
  return state.spawnHandler(call)
}
`)

const PLATFORM_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.commandsRunMocks')]
export function isWin32() {
  return state.isWin32
}
`)

const METADATA_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.commandsRunMocks')]
export function readCommandMetadata(root) {
  state.lastMetadataRoot = root
  return state.metadata
}
`)

const SCOPED_UPDATE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.commandsRunMocks')]
export async function runScopedToolUpdate(config) {
  state.scopedUpdateCalls.push(config)
  return state.scopedUpdateResult
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.commandsRunMocks')]
export let REPO_ROOT = state.repoRoot
state.setRepoRoot = value => {
  state.repoRoot = value
  REPO_ROOT = value
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.commandsRunMocks')]
export function getScriptArgs() {
  return [...state.scriptArgs]
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.commandsRunMocks')]
export function isMainModule() {
  return state.isMainModule
}
`)

const RUN_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.commandsRunMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: SPAWN_MOCK_URL }
      }
      if (specifier === '../constants/platform.mts') {
        return { shortCircuit: true, url: PLATFORM_MOCK_URL }
      }
      if (specifier === './metadata.mts') {
        return { shortCircuit: true, url: METADATA_MOCK_URL }
      }
      if (specifier === '../update/scoped.mts') {
        return { shortCircuit: true, url: SCOPED_UPDATE_MOCK_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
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

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const runModule = await import('../../../../.vowen/scripts/commands/run.mts')

function resetState(): void {
  state.isWin32 = false
  state.metadata = defaultMetadata()
  state.setRepoRoot('/mock-repo')
  state.scopedUpdateCalls.length = 0
  state.scopedUpdateResult = 0
  state.scriptArgs = []
  state.spawnCalls.length = 0
  state.spawnHandler = async () => ({ code: 0 })
}

function makeTempRepo(t: test.TestContext): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cmd-run-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('registers entrypoint with runMain when loaded as main module', async () => {
  resetState()
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.deepEqual(entry.meta, {
    describe: 'runs a declared command group operation',
    help: 'Usage: pnpm run <group>:<operation>',
    json: 'result',
  })

  state.scriptArgs = ['lint', 'check']
  assert.equal(await entry.fn(), 0)
  assert.equal(state.spawnCalls.length, 1)
})

test('commandGroupTests discovers matching command mirrors and skips non-matching entries', t => {
  const root = makeTempRepo(t)

  const exactEntry = path.join(root, 'scripts', 'vowen', 'exact.mts')
  const lintFixEntry = path.join(root, 'scripts', 'vowen', 'lint', 'fix.mts')
  const otherEntry = path.join(root, 'scripts', 'vowen', 'other', 'run.mts')
  mkdirSync(path.dirname(exactEntry), { recursive: true })
  mkdirSync(path.dirname(lintFixEntry), { recursive: true })
  mkdirSync(path.dirname(otherEntry), { recursive: true })
  writeFileSync(exactEntry, '#!/usr/bin/env node\nexport const exact = 1\n')
  writeFileSync(lintFixEntry, '#!/usr/bin/env node\nexport const fix = 1\n')
  writeFileSync(otherEntry, '#!/usr/bin/env node\nexport const other = 1\n')

  const exactMirror = path.join(
    root,
    'test',
    'vowen',
    'exact',
    'exact.test.mts',
  )
  const lintMirror = path.join(
    root,
    'test',
    'vowen',
    'lint',
    'lint',
    'fix.test.mts',
  )
  const nonMirrorImporter = path.join(root, 'test', 'other', 'direct.test.mts')
  mkdirSync(path.dirname(exactMirror), { recursive: true })
  mkdirSync(path.dirname(lintMirror), { recursive: true })
  mkdirSync(path.dirname(nonMirrorImporter), { recursive: true })
  writeFileSync(exactMirror, 'export const t = 1\n')
  writeFileSync(lintMirror, 'export const t = 2\n')
  writeFileSync(
    nonMirrorImporter,
    "import '../../scripts/vowen/lint/fix.mts'\n",
  )

  const discovered = runModule.commandGroupTests(root, [
    'scripts/vowen/exact',
    'scripts/vowen/lint',
  ])
  assert.deepEqual(discovered, [
    'test/vowen/exact/exact.test.mts',
    'test/vowen/lint/lint/fix.test.mts',
  ])
})

test('main validates arguments and command groups', async () => {
  resetState()
  state.scriptArgs = ['lint']
  await assert.rejects(
    () => runModule.main(),
    /Expected a command group and operation/,
  )

  state.scriptArgs = ['missing', 'check']
  await assert.rejects(() => runModule.main(), /Unknown command group: missing/)

  state.scriptArgs = ['lint', 'bogus']
  await assert.rejects(
    () => runModule.main(),
    /Unsupported command operation: lint bogus/,
  )
})

test('main handles repository command groups for fix, check, update, and error cases', async () => {
  resetState()
  state.metadata = {
    ...defaultMetadata(),
    groups: {
      ...defaultMetadata().groups,
      custom: makeGroup({
        commands: {
          check: 'custom:check',
          fix: 'custom:fix',
          test: 'custom:test',
          update: 'custom:update',
        },
        sources: [],
      }),
      broken: makeGroup({
        commands: {
          check: '',
          fix: 'broken:fix',
          test: 'broken:test',
          update: 'broken:update',
        },
        sources: [],
      }),
    },
    repository: ['custom', 'broken'],
  }

  state.scriptArgs = ['custom', 'fix', '--flag']
  state.isWin32 = true
  state.spawnHandler = async () => ({ code: 3 })
  assert.equal(await runModule.main(), 3)
  assert.deepEqual(state.spawnCalls, [
    {
      command: 'pnpm',
      args: ['run', 'custom:fix', '--flag'],
      options: {
        cwd: '/mock-repo',
        shell: true,
        stdio: 'inherit',
        throws: false,
      },
    },
  ])

  state.scriptArgs = ['custom', 'bogus']
  await assert.rejects(() => runModule.main(), /Invalid repository operation/)

  state.scriptArgs = ['broken', 'check']
  await assert.rejects(() => runModule.main(), /Missing repository command/)
})

test('main dispatches update, check, and lockstep fix operations', async () => {
  resetState()
  state.scriptArgs = ['lint', 'update', '--extra']
  await assert.rejects(
    () => runModule.main(),
    /Scoped command arguments are not supported for update/,
  )

  state.scriptArgs = ['lint', 'update']
  state.scopedUpdateResult = 5
  assert.equal(await runModule.main(), 5)
  assert.deepEqual(state.scopedUpdateCalls, [
    {
      packages: ['oxlint'],
      externalTools: ['oxfmt-cli'],
      actions: false,
    },
  ])

  state.scriptArgs = ['lint', 'check', '--quiet']
  state.spawnHandler = async () => ({ code: 0 })
  assert.equal(await runModule.main(), 0)
  assert.deepEqual(state.spawnCalls[0], {
    command: 'pnpm',
    args: ['run', 'lint:check', '--quiet'],
    options: {
      cwd: '/mock-repo',
      shell: false,
      stdio: 'inherit',
      throws: false,
    },
  })

  state.spawnCalls.length = 0
  state.scriptArgs = ['lockstep', 'fix']
  assert.equal(await runModule.main(), 0)
  assert.deepEqual(
    state.spawnCalls.map(call => [call.command, call.args]),
    [
      [process.execPath, ['.vowen/scripts/lockstep/emit-schema.mts']],
      [process.execPath, ['.vowen/scripts/lockstep/emit-mirror-globs.mts']],
      [process.execPath, ['.vowen/scripts/lockstep.mts']],
    ],
  )

  state.spawnCalls.length = 0
  let count = 0
  state.spawnHandler = async () => {
    count += 1
    return { code: count === 2 ? 7 : 0 }
  }
  assert.equal(await runModule.main(), 7)
  assert.equal(state.spawnCalls.length, 2)
})

test('main dispatches test operation, validates test files, and rejects extra args', async t => {
  resetState()
  state.scriptArgs = ['lint', 'test', '--watch']
  await assert.rejects(
    () => runModule.main(),
    /Scoped command arguments are not supported for test/,
  )

  const emptyRoot = makeTempRepo(t)
  state.setRepoRoot(emptyRoot)
  state.metadata = {
    groups: {
      empty: makeGroup({
        sources: [],
        tests: undefined,
      }),
    },
    scripts: {},
  }
  state.scriptArgs = ['empty', 'test']
  await assert.rejects(
    () => runModule.main(),
    /No mirrored tests found for empty; add tests for the command entries/,
  )

  const missingFileRoot = makeTempRepo(t)
  state.setRepoRoot(missingFileRoot)
  state.metadata = {
    groups: {
      repo: makeGroup({
        sources: [],
        tests: ['test/repo/missing.test.mts'],
      }),
    },
    repository: ['repo'],
    scripts: {},
  }
  state.scriptArgs = ['repo', 'test']
  await assert.rejects(
    () => runModule.main(),
    /Required command test is missing: test\/repo\/missing\.test\.mts; run vowen:update/,
  )

  const validRoot = makeTempRepo(t)
  state.setRepoRoot(validRoot)
  const srcFile = path.join(validRoot, 'scripts', 'vowen', 'lint', 'fix.mts')
  const testMirror = path.join(
    validRoot,
    'test',
    'vowen',
    'lint',
    'lint',
    'fix.test.mts',
  )
  const extraTest = path.join(validRoot, 'test', 'repo', 'extra.test.mts')
  mkdirSync(path.dirname(srcFile), { recursive: true })
  mkdirSync(path.dirname(testMirror), { recursive: true })
  mkdirSync(path.dirname(extraTest), { recursive: true })
  writeFileSync(srcFile, '#!/usr/bin/env node\nexport const a = 1\n')
  writeFileSync(testMirror, 'export const t = 1\n')
  writeFileSync(extraTest, 'export const t = 2\n')

  state.metadata = {
    groups: {
      lint: makeGroup({
        sources: ['scripts/vowen/lint'],
        tests: [
          'test/vowen/lint/lint/fix.test.mts',
          'test/repo/extra.test.mts',
        ],
      }),
    },
    scripts: {},
  }
  state.scriptArgs = ['lint', 'test']
  state.spawnHandler = async () => ({ code: 0 })
  assert.equal(await runModule.main(), 0)
  assert.deepEqual(state.spawnCalls, [
    {
      command: 'pnpm',
      args: [
        'test',
        'test/vowen/lint/lint/fix.test.mts',
        'test/repo/extra.test.mts',
      ],
      options: {
        cwd: validRoot,
        shell: false,
        stdio: 'inherit',
        throws: false,
      },
    },
  ])
})

test('CLI entrypoint answers --describe --json without running main side effects', t => {
  const cwd = makeTempRepo(t)
  writeFileSync(
    path.join(cwd, 'package.json'),
    JSON.stringify({ version: '1.2.3' }),
  )

  const result = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    {
      cwd,
      encoding: 'utf8',
    },
  )
  assert.equal(result.status, 0)
  const parsed = JSON.parse(result.stdout) as {
    description: string
    name: string
    version: string
  }
  assert.equal(parsed.description, 'runs a declared command group operation')
  assert.equal(parsed.name, 'run.mts')
  assert.equal(parsed.version, '1.2.3')
})
