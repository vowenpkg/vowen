import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SpawnSyncCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnSyncResultLike {
  status: number | null
  stderr?: string
  stdout?: string
}

interface CppMockState {
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  logs: {
    fail: string[]
    info: string[]
    warn: string[]
  }
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  scriptStdio: (stdio: unknown) => unknown
  setRepoRoot: (value: string) => void
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncHandler: (call: SpawnSyncCall) => SpawnSyncResultLike
  whichSync: (
    binName: string,
    options?: { nothrow?: boolean },
  ) => string | string[] | null
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/fmt/cpp.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.fmt.cpp.mocks')

const state: CppMockState = {
  isMainModule: () => true,
  logs: {
    fail: [],
    info: [],
    warn: [],
  },
  repoRoot: '/tmp/mock-cpp-repo',
  runMainCalls: [],
  scriptStdio: stdio => stdio,
  setRepoRoot: () => {},
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ status: 0, stderr: '', stdout: '' }),
  whichSync: () => '/usr/bin/clang-format',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.cpp.mocks')]
export function getScriptLogger() {
  return {
    info(message) { state.logs.info.push(String(message)) },
    warn(message) { state.logs.warn.push(String(message)) },
    fail(message) { state.logs.fail.push(String(message)) },
  }
}
export function scriptStdio(stdio) {
  return state.scriptStdio(stdio)
}
`)

const WHICH_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.cpp.mocks')]
export function whichSync(binName, options) {
  return state.whichSync(binName, options)
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.cpp.mocks')]
export function spawnSync(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  state.spawnSyncCalls.push(call)
  return state.spawnSyncHandler(call)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.cpp.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.cpp.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fmt.cpp.mocks')]
export let REPO_ROOT = state.repoRoot
state.setRepoRoot = value => {
  state.repoRoot = value
  REPO_ROOT = value
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../exe/path/which.mts') {
        return { shortCircuit: true, url: WHICH_MOCK_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const cppModule = await import('../../../../.vowen/scripts/fmt/cpp.mts')

function resetState(): void {
  state.isMainModule = () => true
  state.logs.fail.length = 0
  state.logs.info.length = 0
  state.logs.warn.length = 0
  state.setRepoRoot('/tmp/mock-cpp-repo')
  state.scriptStdio = stdio => stdio
  state.spawnSyncCalls.length = 0
  state.spawnSyncHandler = () => ({ status: 0, stderr: '', stdout: '' })
  state.whichSync = () => '/usr/bin/clang-format'
}

test('entrypoint guard registers main runner with SCRIPT_META', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /clang-format/)
  assert.match(entry.meta.help, /Usage: node \.vowen\/scripts\/fmt\/cpp\.mts/)

  const emptyDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fmt-cpp-entry-'))
  t.after(() => rmSync(emptyDir, { force: true, recursive: true }))
  state.setRepoRoot(emptyDir)

  entry.fn()
  assert.deepEqual(state.logs.info, [
    'fmt-cpp: no first-party C/C++ source found; nothing to format.',
  ])
})

test('isAgentWorktreePath, buildClangFormatArgs, and findCppSourceFiles work', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fmt-cpp-walk-'))
  t.after(() => {
    try {
      chmodSync(path.join(root, 'unreadable'), 0o755)
    } catch {
      // Ignore if directory was never created or already removed.
    }
    rmSync(root, { force: true, recursive: true })
  })

  mkdirSync(path.join(root, 'src'), { recursive: true })
  mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true })
  mkdirSync(path.join(root, 'lib-bundled'), { recursive: true })
  mkdirSync(path.join(root, 'lib-vendored'), { recursive: true })
  mkdirSync(path.join(root, '.claude', 'worktrees', 'agent-1'), {
    recursive: true,
  })
  mkdirSync(path.join(root, 'unreadable'), { recursive: true })

  writeFileSync(path.join(root, 'src', 'z.hpp'), '')
  writeFileSync(path.join(root, 'src', 'a.c'), '')
  writeFileSync(path.join(root, 'src', 'b.cc'), '')
  writeFileSync(path.join(root, 'src', 'c.cpp'), '')
  writeFileSync(path.join(root, 'src', 'd.cxx'), '')
  writeFileSync(path.join(root, 'src', 'e.h'), '')
  writeFileSync(path.join(root, 'src', 'notes.md'), '')
  writeFileSync(path.join(root, 'node_modules', 'pkg', 'ignored.c'), '')
  writeFileSync(path.join(root, 'lib-bundled', 'ignored.cpp'), '')
  writeFileSync(path.join(root, 'lib-vendored', 'ignored.h'), '')
  writeFileSync(
    path.join(root, '.claude', 'worktrees', 'agent-1', 'ignored.cpp'),
    '',
  )
  writeFileSync(path.join(root, 'unreadable', 'hidden.c'), '')
  symlinkSync(
    path.join(root, 'does-not-exist'),
    path.join(root, 'broken-symlink.cpp'),
  )
  chmodSync(path.join(root, 'unreadable'), 0o000)

  const expected = [
    path.join(root, 'src', 'a.c'),
    path.join(root, 'src', 'b.cc'),
    path.join(root, 'src', 'c.cpp'),
    path.join(root, 'src', 'd.cxx'),
    path.join(root, 'src', 'e.h'),
    path.join(root, 'src', 'z.hpp'),
  ].map(p => p.replaceAll('\\', '/'))

  assert.equal(cppModule.isAgentWorktreePath('.claude/worktrees'), true)
  assert.equal(
    cppModule.isAgentWorktreePath('/repo/sub/.claude/worktrees'),
    true,
  )
  assert.equal(
    cppModule.isAgentWorktreePath('C:\\repo\\.claude\\worktrees'),
    true,
  )
  assert.equal(cppModule.isAgentWorktreePath('/repo/worktrees'), false)
  assert.equal(
    cppModule.isAgentWorktreePath('/repo/.claude/worktrees/session-1'),
    false,
  )

  assert.deepEqual(cppModule.buildClangFormatArgs(['a.c', 'b.hpp']), [
    '--style=file',
    '-i',
    'a.c',
    'b.hpp',
  ])
  assert.deepEqual(cppModule.buildClangFormatArgs(['a.c'], { check: false }), [
    '--style=file',
    '-i',
    'a.c',
  ])
  assert.deepEqual(cppModule.buildClangFormatArgs(['a.c'], { check: true }), [
    '--style=file',
    '-n',
    '--Werror',
    'a.c',
  ])

  assert.ok(cppModule.CPP_SOURCE_EXTENSIONS.has('.cpp'))
  assert.ok(cppModule.SKIP_DIRS.has('node_modules'))

  assert.deepEqual(cppModule.findCppSourceFiles(root), expected)
  assert.deepEqual(
    cppModule.findCppSourceFiles(path.join(root, 'missing-root')),
    [],
  )
})

test('main handles empty trees, missing clang-format, missing .clang-format, and rewrite mode', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fmt-cpp-main-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  // 1. No C/C++ sources found
  resetState()
  state.setRepoRoot(root)
  cppModule.main()
  assert.equal(state.spawnSyncCalls.length, 0)
  assert.match(state.logs.info[0] ?? '', /no first-party C\/C\+\+ source found/)

  // 2. Missing clang-format on PATH (null and non-string return)
  mkdirSync(path.join(root, 'src'), { recursive: true })
  writeFileSync(path.join(root, 'src', 'main.cpp'), 'int main() {}\n')

  resetState()
  state.setRepoRoot(root)
  state.whichSync = () => null
  cppModule.main()
  assert.equal(state.spawnSyncCalls.length, 0)
  assert.match(state.logs.warn[0] ?? '', /clang-format not on PATH/)

  resetState()
  state.setRepoRoot(root)
  state.whichSync = () => ['/usr/bin/clang-format']
  cppModule.main()
  assert.equal(state.spawnSyncCalls.length, 0)
  assert.match(state.logs.warn[0] ?? '', /clang-format not on PATH/)

  // 3. Missing .clang-format at repo root
  resetState()
  state.setRepoRoot(root)
  cppModule.main()
  assert.equal(state.spawnSyncCalls.length, 0)
  assert.match(state.logs.warn[0] ?? '', /no \.clang-format at the repo root/)

  // 4. Success and failure
  writeFileSync(path.join(root, '.clang-format'), 'BasedOnStyle: LLVM\n')

  resetState()
  state.setRepoRoot(root)
  process.exitCode = 0
  cppModule.main()
  assert.equal(process.exitCode, 0)
  assert.equal(state.spawnSyncCalls.length, 1)
  assert.deepEqual(state.spawnSyncCalls[0], {
    args: [
      '--style=file',
      '-i',
      path.join(root, 'src', 'main.cpp').replaceAll('\\', '/'),
    ],
    command: '/usr/bin/clang-format',
    options: { cwd: root, stdio: 'inherit' },
  })
  assert.equal(state.logs.info[0], 'fmt-cpp: clang-format (1 file(s))')
  assert.equal(state.logs.info[1], 'fmt-cpp: clean.')

  resetState()
  state.setRepoRoot(root)
  state.spawnSyncHandler = () => ({ status: 2 })
  process.exitCode = 0
  cppModule.main()
  assert.equal(process.exitCode, 1)
  assert.equal(state.logs.fail[0], 'fmt-cpp: clang-format failed.')
})

test('CLI entrypoint responds to --describe --json, --help, and --check via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fmt-cpp-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  assert.equal(
    (JSON.parse(describeRun.stdout) as { name: string }).name,
    'cpp.mts',
  )

  const helpRun = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: node \.vowen\/scripts\/fmt\/cpp\.mts/)

  mkdirSync(path.join(dir, 'src'), { recursive: true })
  writeFileSync(path.join(dir, 'src', 'main.cpp'), 'int main() {}\n')
  writeFileSync(path.join(dir, '.clang-format'), 'BasedOnStyle: LLVM\n')

  const preload = path.join(dir, 'preload.mjs')
  const mockChild = path.join(dir, 'mock-child.mjs')
  const mockWhich = path.join(dir, 'mock-which.mjs')
  const mockPaths = path.join(dir, 'mock-paths.mjs')
  writeFileSync(
    mockChild,
    `export function spawnSync(command, args) {
  return { status: Number(process.env.MOCK_STATUS ?? '0'), stdout: '', stderr: '' }
}
`,
  )
  writeFileSync(
    mockWhich,
    `export function whichSync() {
  return '/usr/bin/clang-format'
}
`,
  )
  writeFileSync(
    mockPaths,
    `export const REPO_ROOT = ${JSON.stringify(dir)}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ${JSON.stringify(SCRIPT_URL)}) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockChild).href)} }
      }
      if (specifier === '../exe/path/which.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockWhich).href)} }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockPaths).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const checkPass = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--check'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_STATUS: '0' },
      timeout: 15_000,
    },
  )
  assert.equal(checkPass.status, 0, checkPass.stderr)
  assert.match(checkPass.stdout, /clang-format check mode \(1 file\(s\)\)/)

  const checkFail = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--check'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_STATUS: '1' },
      timeout: 15_000,
    },
  )
  assert.equal(checkFail.status, 1)
  assert.match(checkFail.stderr, /fmt-cpp: formatting drift found\./)
})
