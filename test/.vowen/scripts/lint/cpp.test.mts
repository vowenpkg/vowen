import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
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
  level: 'fail' | 'info' | 'warn'
  message: string
}

interface CppMockState {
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
  ) => { status: number | null }
  whichResult: string | string[] | null
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/lint/cpp.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.lintCppMocks')

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-lint-cpp-'))

const mockState: CppMockState = {
  logs: [],
  repoRoot: tempRoot,
  runMainCalls: [],
  spawnCalls: [],
  spawnHandler: () => ({ status: 0 }),
  whichResult: '/usr/bin/clang-tidy',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintCppMocks')]
export function scriptStdio(stdio) {
  return stdio
}
export function getScriptLogger() {
  return {
    info(message) {
      state.logs.push({ level: 'info', message: String(message) })
    },
    warn(message) {
      state.logs.push({ level: 'warn', message: String(message) })
    },
    fail(message) {
      state.logs.push({ level: 'fail', message: String(message) })
    },
  }
}
`)

const WHICH_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintCppMocks')]
export function whichSync() {
  return state.whichResult
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintCppMocks')]
export function spawnSync(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args: [...args], options })
  return state.spawnHandler(command, args, options)
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintCppMocks')]
export const REPO_ROOT = state.repoRoot
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() {
  return true
}
`)

const RUN_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintCppMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const parentBase = context.parentURL?.split('?')[0]
    if (parentBase === SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../exe/path/which.mts') {
        return { shortCircuit: true, url: WHICH_MOCK_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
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

const {
  buildClangTidyArgs,
  findCompileCommandsDir,
  main,
  readTranslationUnits,
} = await import('../../../../.vowen/scripts/lint/cpp.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function resetTempRoot(): void {
  mockState.logs.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0 })
  mockState.whichResult = '/usr/bin/clang-tidy'
  process.exitCode = undefined
  rmSync(tempRoot, { force: true, recursive: true })
  mkdirSync(tempRoot, { recursive: true })
}

test.afterEach(() => {
  process.exitCode = undefined
})

test('findCompileCommandsDir discovers root and build-prefixed directories', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cpp-find-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  assert.equal(findCompileCommandsDir(path.join(dir, 'missing')), undefined)

  const repoA = path.join(dir, 'repo-a')
  mkdirSync(repoA, { recursive: true })
  writeFileSync(path.join(repoA, 'build-file'), 'not a dir')
  symlinkSync(
    path.join(repoA, 'dangling-target'),
    path.join(repoA, 'build-broken'),
  )
  mkdirSync(path.join(repoA, 'build-empty'))
  mkdirSync(path.join(repoA, 'BuildRelease'))
  mkdirSync(path.join(repoA, 'build-debug'))
  writeFileSync(path.join(repoA, 'BuildRelease', 'compile_commands.json'), '[]')
  writeFileSync(path.join(repoA, 'build-debug', 'compile_commands.json'), '[]')
  assert.equal(findCompileCommandsDir(repoA), path.join(repoA, 'build-debug'))

  writeFileSync(path.join(repoA, 'compile_commands.json'), '[]')
  assert.equal(findCompileCommandsDir(repoA), repoA)

  const repoNone = path.join(dir, 'repo-none')
  mkdirSync(repoNone, { recursive: true })
  assert.equal(findCompileCommandsDir(repoNone), undefined)
})

test('readTranslationUnits parses compile_commands.json and ignores malformed entries', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cpp-units-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  assert.deepEqual(readTranslationUnits(path.join(dir, 'missing.json')), [])

  const badJson = path.join(dir, 'bad.json')
  writeFileSync(badJson, '{not json')
  assert.deepEqual(readTranslationUnits(badJson), [])

  const objectJson = path.join(dir, 'obj.json')
  writeFileSync(objectJson, JSON.stringify({ file: 'a.cpp' }))
  assert.deepEqual(readTranslationUnits(objectJson), [])

  const mixedJson = path.join(dir, 'compile_commands.json')
  writeFileSync(
    mixedJson,
    JSON.stringify([
      null,
      'str',
      ['nested'],
      { file: '' },
      { file: 123 },
      { directory: '/repo', file: '/repo/src/main.cpp' },
      { directory: '/repo', file: '/repo/src/util.cc' },
    ]),
  )
  assert.deepEqual(readTranslationUnits(mixedJson), [
    '/repo/src/main.cpp',
    '/repo/src/util.cc',
  ])
})

test('buildClangTidyArgs constructs verify and --fix arguments', () => {
  assert.deepEqual(buildClangTidyArgs('src/main.cpp'), [
    'src/main.cpp',
    '-p',
    '.',
  ])
  assert.deepEqual(
    buildClangTidyArgs('src/main.cpp', {
      compileCommandsDir: 'build',
      fix: true,
    }),
    ['src/main.cpp', '-p', 'build', '--fix'],
  )
})

test('cpp main skips loudly when compile_commands.json or clang-tidy is absent or empty', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')

  resetTempRoot()
  mockState.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs[0]!.level, 'warn')
  assert.match(mockState.logs[0]!.message, /no compile_commands\.json found/u)

  resetTempRoot()
  writeFileSync(path.join(tempRoot, 'compile_commands.json'), '[]')
  mockState.whichResult = null
  main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs[0]!.level, 'warn')
  assert.match(mockState.logs[0]!.message, /clang-tidy not on PATH/u)

  resetTempRoot()
  writeFileSync(path.join(tempRoot, 'compile_commands.json'), '[]')
  main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs[0]!.level, 'info')
  assert.match(mockState.logs[0]!.message, /names no translation units/u)
})

test('cpp main runs clang-tidy per unit and handles pass and failure', () => {
  resetTempRoot()
  const units = [
    { file: path.join(tempRoot, 'src', 'a.cpp') },
    { file: path.join(tempRoot, 'src', 'b.cpp') },
  ]
  writeFileSync(
    path.join(tempRoot, 'compile_commands.json'),
    JSON.stringify(units),
  )

  main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.spawnCalls.length, 2)
  assert.deepEqual(mockState.spawnCalls[0], {
    args: [units[0]!.file, '-p', tempRoot],
    command: '/usr/bin/clang-tidy',
    options: { cwd: tempRoot, stdio: 'inherit' },
  })
  assert.deepEqual(mockState.logs.at(-1), {
    level: 'info',
    message: 'lint-cpp: clean.',
  })

  resetTempRoot()
  writeFileSync(
    path.join(tempRoot, 'compile_commands.json'),
    JSON.stringify(units),
  )
  mockState.spawnHandler = (_cmd, args) => ({
    status: args[0] === units[1]!.file ? 1 : 0,
  })
  main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs.at(-1)!.level, 'fail')
  assert.match(mockState.logs.at(-1)!.message, /clang-tidy findings/u)
})

test('cpp main forwards --fix when invoked with --fix flag', () => {
  resetTempRoot()
  const unit = path.join(tempRoot, 'src', 'fixme.cpp')
  writeFileSync(
    path.join(tempRoot, 'compile_commands.json'),
    JSON.stringify([{ file: unit }]),
  )
  const preload = path.join(tempRoot, 'preload.mts')
  const childOut = path.join(tempRoot, 'child-calls.json')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
import { writeFileSync } from 'node:fs'
import process from 'node:process'
const calls = []
const logs = []
const inline = s => 'data:text/javascript,' + encodeURIComponent(s)
const scriptOutUrl = inline(\`
export function scriptStdio(s) { return s }
export function getScriptLogger() {
  return {
    info() {},
    warn() {},
    fail(m) { globalThis.__cppFixLogs.push(String(m)) },
  }
}
\`)
const whichUrl = inline('export function whichSync() { return "/usr/bin/clang-tidy" }')
const childUrl = inline(\`
export function spawnSync(cmd, args, opts) {
  globalThis.__cppFixCalls.push({ cmd, args: [...args], opts })
  return { status: 1 }
}
\`)
const pathsUrl = inline('export const REPO_ROOT = ' + ${JSON.stringify(JSON.stringify(tempRoot))})
globalThis.__cppFixCalls = calls
globalThis.__cppFixLogs = logs
process.on('exit', () => {
  writeFileSync(${JSON.stringify(childOut)}, JSON.stringify({ calls, logs }))
})
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/lint/cpp.mts')) {
      if (specifier === '../process/script-output.mts') return { shortCircuit: true, url: scriptOutUrl }
      if (specifier === '../exe/path/which.mts') return { shortCircuit: true, url: whichUrl }
      if (specifier === '../process/child-process.mts') return { shortCircuit: true, url: childUrl }
      if (specifier === '../paths.mts') return { shortCircuit: true, url: pathsUrl }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )
  const result = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--fix'],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 1, result.stderr)
  const recorded = JSON.parse(readFileSync(childOut, 'utf8')) as {
    calls: Array<{ args: string[]; cmd: string }>
    logs: string[]
  }
  assert.deepEqual(recorded.calls[0]?.args, [unit, '-p', tempRoot, '--fix'])
  assert.match(recorded.logs[0] ?? '', /clang-tidy --fix failed/u)
})
