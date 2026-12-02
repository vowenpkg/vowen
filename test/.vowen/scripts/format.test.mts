import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SpawnSyncCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnSyncResultLike {
  error?: unknown
  status: number | null
  stderr?: string
  stdout?: string
}

interface FormatMockState {
  buildOxfmtArgs: (options?: {
    check?: boolean | undefined
    files?: readonly string[] | undefined
  }) => string[]
  buildOxfmtPayloadArgs: (options?: {
    check?: boolean | undefined
  }) => string[] | undefined
  filterFormatIgnored: (files: readonly string[]) => string[]
  getModifiedFiles: () => string[]
  getScriptArgs: () => string[]
  getStagedFiles: () => string[]
  isAgent: () => boolean
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  isWin32: () => boolean
  pickConfig: (basename: string) => string
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncHandler: (call: SpawnSyncCall) => SpawnSyncResultLike
  stdoutWrites: string[]
}

const FORMAT_SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/format.mts', import.meta.url),
)
const FORMAT_SCRIPT_URL = pathToFileURL(FORMAT_SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.format.mocks')

const state: FormatMockState = {
  buildOxfmtArgs: options => [
    '-c',
    '.config/vowen/oxfmtrc.json',
    '--ignore-path',
    '.config/.prettierignore',
    options?.check ? '--check' : '--write',
    ...(options?.files?.length ? options.files : ['.']),
  ],
  buildOxfmtPayloadArgs: options => [
    '-c',
    '.config/vowen/oxfmtrc.json',
    '--ignore-path',
    '/tmp/payload.prettierignore',
    options?.check ? '--check' : '--write',
    'template/base/universal',
  ],
  filterFormatIgnored: files => [...files],
  getModifiedFiles: () => [],
  getScriptArgs: () => [],
  getStagedFiles: () => [],
  isAgent: () => false,
  isMainModule: () => true,
  isWin32: () => false,
  pickConfig: basename => `.config/vowen/${basename}`,
  runMainCalls: [],
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({ status: 0, stderr: '', stdout: '' }),
  stdoutWrites: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.format.mocks')]
export function getScriptArgs() {
  return state.getScriptArgs()
}
export function writeScriptStdout(chunk) {
  state.stdoutWrites.push(String(chunk))
  return true
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.format.mocks')]
export function spawnSync(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  state.spawnSyncCalls.push(call)
  return state.spawnSyncHandler(call)
}
`)

const AGENTS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.format.mocks')]
export function isAgent() {
  return state.isAgent()
}
`)

const FORMAT_SCOPE_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.format.mocks')]
export function buildOxfmtArgs(options) {
  return state.buildOxfmtArgs(options)
}
export function buildOxfmtPayloadArgs(options) {
  return state.buildOxfmtPayloadArgs(options)
}
export function filterFormatIgnored(files) {
  return state.filterFormatIgnored(files)
}
export function getModifiedFiles() {
  return state.getModifiedFiles()
}
export function getStagedFiles() {
  return state.getStagedFiles()
}
export function pickConfig(basename) {
  return state.pickConfig(basename)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.format.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.format.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const PLATFORM_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.format.mocks')]
export function isWin32() {
  return state.isWin32()
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === FORMAT_SCRIPT_URL) {
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === './env/agents.mts') {
        return { shortCircuit: true, url: AGENTS_MOCK_URL }
      }
      if (specifier === './lint/format-scope.mts') {
        return { shortCircuit: true, url: FORMAT_SCOPE_MOCK_URL }
      }
      if (specifier === './process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === './process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
      if (specifier === './constants/platform.mts') {
        return { shortCircuit: true, url: PLATFORM_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const formatModule = await import('../../../.vowen/scripts/format.mts')

function resetState(): void {
  state.buildOxfmtArgs = options => [
    '-c',
    '.config/vowen/oxfmtrc.json',
    '--ignore-path',
    '.config/.prettierignore',
    options?.check ? '--check' : '--write',
    ...(options?.files?.length ? options.files : ['.']),
  ]
  state.buildOxfmtPayloadArgs = options => [
    '-c',
    '.config/vowen/oxfmtrc.json',
    '--ignore-path',
    '/tmp/payload.prettierignore',
    options?.check ? '--check' : '--write',
    'template/base/universal',
  ]
  state.filterFormatIgnored = files => [...files]
  state.getModifiedFiles = () => []
  state.getScriptArgs = () => []
  state.getStagedFiles = () => []
  state.isAgent = () => false
  state.isWin32 = () => false
  state.pickConfig = basename => `.config/vowen/${basename}`
  state.spawnSyncCalls.length = 0
  state.spawnSyncHandler = () => ({ status: 0, stderr: '', stdout: '' })
  state.stdoutWrites.length = 0
}

function stubProcessStdin(t: test.TestContext, chunks: unknown[]): void {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'stdin')
  const stream = Readable.from(chunks)
  Object.defineProperty(process, 'stdin', {
    configurable: true,
    value: stream,
  })
  t.after(() => {
    if (descriptor) {
      Object.defineProperty(process, 'stdin', descriptor)
    }
  })
}

function captureStderr(t: test.TestContext): string[] {
  const chunks: string[] = []
  t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      chunks.push(String(chunk))
      return true
    },
  )
  return chunks
}

test('entrypoint guard registers main runner with SCRIPT_META', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /format the working tree/)
  assert.match(entry.meta.help, /Usage: node \.vowen\/scripts\/format\.mts/)

  state.getScriptArgs = () => ['--staged']
  state.getStagedFiles = () => []
  await entry.fn()
  assert.equal(state.spawnSyncCalls.length, 0)
})

test('readFormatterInput handles unbounded streams, exact lengths, zero length, and invalid bounds', async () => {
  assert.equal(
    await formatModule.readFormatterInput(Readable.from(['abc']), undefined),
    'abc',
  )
  assert.equal(
    await formatModule.readFormatterInput(Readable.from(['unused']), 0),
    '',
  )

  for (const bad of [-1, 1.5, Number.NaN, 64 * 1024 * 1024 + 1]) {
    await assert.rejects(
      () => formatModule.readFormatterInput(Readable.from([]), bad),
      /byte length must be within 0\.\.67108864/,
    )
  }

  const mixedStream = Readable.from([Buffer.from('hel'), 'lo!'])
  assert.equal(await formatModule.readFormatterInput(mixedStream, 6), 'hello!')

  await assert.rejects(
    () => formatModule.readFormatterInput(Readable.from(['toolong']), 4),
    /exceeded its declared byte length/,
  )

  await assert.rejects(
    () => formatModule.readFormatterInput(Readable.from(['ab']), 5),
    /ended at 2 of 5 bytes/,
  )
})

test('resolveFormatPlan handles stdin, staged, modified, explicit, skip, and whole-tree modes', t => {
  t.after(resetState)

  assert.deepEqual(
    formatModule.resolveFormatPlan(['--stdin-filepath=src/file.mts']),
    {
      args: [
        '-c',
        '.config/vowen/oxfmtrc.json',
        '--stdin-filepath=src/file.mts',
      ],
      kind: 'stdin',
    },
  )

  const injectedStaged = formatModule.resolveFormatPlan(
    ['--staged', '--check'],
    {
      filterFormatIgnored: files => files.filter(file => !file.endsWith('.md')),
      getModifiedFiles: () => ['ignored.ts'],
      getStagedFiles: () => ['a.mts', 'README.md'],
    },
  )
  assert.equal(injectedStaged.kind, 'run')
  if (injectedStaged.kind === 'run') {
    assert.equal(injectedStaged.check, true)
    assert.deepEqual(injectedStaged.files, ['a.mts'])
    assert.equal(injectedStaged.wholeTree, false)
  }

  const injectedModified = formatModule.resolveFormatPlan(['--modified'], {
    filterFormatIgnored: files => [...files],
    getModifiedFiles: () => ['b.mts'],
    getStagedFiles: () => ['ignored.mts'],
  })
  assert.equal(injectedModified.kind, 'run')
  if (injectedModified.kind === 'run') {
    assert.equal(injectedModified.check, false)
    assert.deepEqual(injectedModified.files, ['b.mts'])
    assert.equal(injectedModified.wholeTree, false)
  }

  assert.deepEqual(
    formatModule.resolveFormatPlan(['--staged'], {
      filterFormatIgnored: () => [],
      getStagedFiles: () => ['ignored.md'],
    }),
    { kind: 'skip' },
  )

  assert.deepEqual(
    formatModule.resolveFormatPlan(['ignored.md'], {
      filterFormatIgnored: () => [],
    }),
    { kind: 'skip' },
  )

  state.getStagedFiles = () => ['default-staged.mts']
  state.getModifiedFiles = () => ['default-modified.mts']
  const defaultStaged = formatModule.resolveFormatPlan(['--staged'])
  assert.equal(defaultStaged.kind, 'run')
  if (defaultStaged.kind === 'run') {
    assert.deepEqual(defaultStaged.files, ['default-staged.mts'])
  }

  const defaultModified = formatModule.resolveFormatPlan(['--modified'])
  assert.equal(defaultModified.kind, 'run')
  if (defaultModified.kind === 'run') {
    assert.deepEqual(defaultModified.files, ['default-modified.mts'])
  }

  const explicitPlan = formatModule.resolveFormatPlan(['src/a.mts'])
  assert.equal(explicitPlan.kind, 'run')
  if (explicitPlan.kind === 'run') {
    assert.equal(explicitPlan.wholeTree, false)
    assert.deepEqual(explicitPlan.files, ['src/a.mts'])
  }

  const wholeTreePlan = formatModule.resolveFormatPlan(['--check'])
  assert.equal(wholeTreePlan.kind, 'run')
  if (wholeTreePlan.kind === 'run') {
    assert.equal(wholeTreePlan.check, true)
    assert.equal(wholeTreePlan.wholeTree, true)
    assert.deepEqual(wholeTreePlan.files, [])
  }
})

test('main handles skip and stdin convergence, error reporting, and non-convergence', async t => {
  const prevExitCode = process.exitCode
  const stderrChunks = captureStderr(t)
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  state.getScriptArgs = () => ['ignored.md']
  state.filterFormatIgnored = () => []
  await formatModule.main()
  assert.equal(state.spawnSyncCalls.length, 0)

  resetState()
  state.getScriptArgs = () => ['--stdin-filepath=src/x.mts']
  stubProcessStdin(t, ['const x = 1;\n'])
  state.spawnSyncHandler = () => ({ status: 0, stdout: 'const x = 1;\n' })
  await formatModule.main()
  assert.equal(process.exitCode, 0)
  assert.deepEqual(state.stdoutWrites, ['const x = 1;\n'])
  assert.equal(state.spawnSyncCalls[0]?.options['maxBuffer'], 2 * 1024 * 1024)

  resetState()
  const hugePayload = 'a'.repeat(33 * 1024 * 1024)
  state.getScriptArgs = () => [
    '--stdin-filepath=src/huge.mts',
    `--stdin-byte-length=${hugePayload.length}`,
  ]
  stubProcessStdin(t, [hugePayload])
  let passCount = 0
  state.spawnSyncHandler = () => {
    passCount += 1
    return {
      status: 0,
      stdout: passCount === 1 ? `${hugePayload};` : `${hugePayload};`,
    }
  }
  await formatModule.main()
  assert.equal(process.exitCode, 0)
  assert.equal(passCount, 2)
  assert.equal(state.spawnSyncCalls[0]?.options['maxBuffer'], 64 * 1024 * 1024)
  assert.deepEqual(state.stdoutWrites, [`${hugePayload};`])

  resetState()
  stderrChunks.length = 0
  state.getScriptArgs = () => ['--stdin-filepath=src/err.mts']
  stubProcessStdin(t, ['bad'])
  state.spawnSyncHandler = () => ({
    error: new Error('spawn failed'),
    status: 2,
    stdout: '',
  })
  await formatModule.main()
  assert.equal(process.exitCode, 2)
  assert.match(
    stderrChunks.join(''),
    /oxfmt stdin subprocess failed: spawn failed/,
  )

  resetState()
  stderrChunks.length = 0
  state.getScriptArgs = () => ['--stdin-filepath=src/err2.mts']
  stubProcessStdin(t, ['bad'])
  state.spawnSyncHandler = () => ({
    error: 'non-object-error',
    status: null,
    stdout: '',
  })
  await formatModule.main()
  assert.equal(process.exitCode, 1)
  assert.match(
    stderrChunks.join(''),
    /oxfmt stdin subprocess failed: non-object-error/,
  )

  resetState()
  stderrChunks.length = 0
  state.getScriptArgs = () => ['--stdin-filepath=src/loop.mts']
  stubProcessStdin(t, ['seed'])
  let loopPass = 0
  state.spawnSyncHandler = () => {
    loopPass += 1
    return { status: 0, stdout: `pass-${loopPass}` }
  }
  await formatModule.main()
  assert.equal(process.exitCode, 1)
  assert.equal(loopPass, 5)
  assert.match(
    stderrChunks.join(''),
    /oxfmt stdin did not converge after 5 passes/,
  )
})

test('main handles check mode across agent quiet/verbose, wholeTree payload, and write convergence', async t => {
  const prevExitCode = process.exitCode
  const prevArgv = process.argv
  const stderrChunks = captureStderr(t)
  t.after(() => {
    process.exitCode = prevExitCode
    process.argv = prevArgv
    resetState()
  })

  // Agent quiet mode with stderr, stdout on failure, error, and null status
  state.isAgent = () => true
  process.argv = [process.execPath, FORMAT_SCRIPT_PATH, '--check', 'src/a.mts']
  state.getScriptArgs = () => ['--check', 'src/a.mts']
  state.spawnSyncHandler = () => ({
    error: new Error('agent-err'),
    status: null,
    stderr: 'bad-stderr\n',
    stdout: 'bad-stdout\n',
  })
  await formatModule.main()
  assert.equal(process.exitCode, 1)
  assert.equal(state.spawnSyncCalls[0]?.options['stdio'], 'pipe')
  assert.deepEqual(state.stdoutWrites, ['bad-stdout\n'])
  assert.match(stderrChunks.join(''), /bad-stderr/)
  assert.match(stderrChunks.join(''), /agent-err/)

  // Agent with --verbose uses inherit stdio
  resetState()
  state.isAgent = () => true
  process.argv = [
    process.execPath,
    FORMAT_SCRIPT_PATH,
    '--check',
    '--verbose',
    'src/a.mts',
  ]
  state.getScriptArgs = () => ['--check', '--verbose', 'src/a.mts']
  await formatModule.main()
  assert.equal(process.exitCode, 0)
  assert.equal(state.spawnSyncCalls[0]?.options['stdio'], 'inherit')

  // Whole-tree --check: primary 0, payload fails with 4
  resetState()
  state.getScriptArgs = () => ['--check']
  state.spawnSyncHandler = call => ({
    status: call.args.includes('template/base/universal') ? 4 : 0,
  })
  await formatModule.main()
  assert.equal(process.exitCode, 4)

  // Whole-tree --check: primary fails with 3
  resetState()
  state.getScriptArgs = () => ['--check']
  state.spawnSyncHandler = call => ({
    status: call.args.includes('template/base/universal') ? 0 : 3,
  })
  await formatModule.main()
  assert.equal(process.exitCode, 3)

  // Whole-tree --check without payload args (undefined)
  resetState()
  state.getScriptArgs = () => ['--check']
  state.buildOxfmtPayloadArgs = () => undefined
  await formatModule.main()
  assert.equal(process.exitCode, 0)
  assert.equal(state.spawnSyncCalls.length, 1)

  // Write mode (explicit scope): converges on 2nd pass
  resetState()
  state.getScriptArgs = () => ['src/a.mts']
  let checkAttempts = 0
  state.spawnSyncHandler = call => {
    if (call.args.includes('--check')) {
      checkAttempts += 1
      return { status: checkAttempts === 1 ? 1 : 0 }
    }
    return { status: 0 }
  }
  await formatModule.main()
  assert.equal(process.exitCode, 0)
  assert.equal(checkAttempts, 2)

  // Write mode (explicit scope): write fails immediately
  resetState()
  state.getScriptArgs = () => ['src/a.mts']
  state.spawnSyncHandler = () => ({ status: 5 })
  await formatModule.main()
  assert.equal(process.exitCode, 5)
  assert.equal(state.spawnSyncCalls.length, 1)

  // Write mode (wholeTree): primary fails immediately
  resetState()
  state.getScriptArgs = () => []
  state.spawnSyncHandler = () => ({ status: 6 })
  await formatModule.main()
  assert.equal(process.exitCode, 6)
  assert.equal(state.spawnSyncCalls.length, 1)

  // Write mode (wholeTree): primary passes, no payload args
  resetState()
  state.getScriptArgs = () => []
  state.buildOxfmtPayloadArgs = () => undefined
  await formatModule.main()
  assert.equal(process.exitCode, 0)
  assert.equal(state.spawnSyncCalls.length, 2)

  // Write mode (wholeTree): primary passes, payload fails to converge after 5 passes
  resetState()
  stderrChunks.length = 0
  state.getScriptArgs = () => []
  state.spawnSyncHandler = call => {
    if (call.args.includes('template/base/universal')) {
      return { status: call.args.includes('--check') ? null : 0 }
    }
    return { status: 0 }
  }
  await formatModule.main()
  assert.equal(process.exitCode, 1)
  assert.match(
    stderrChunks.join(''),
    /oxfmt --write did not converge after 5 passes/,
  )
})

test('CLI entrypoint responds to --describe --json, --help, and stdin via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-format-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = nodeSpawnSync(
    process.execPath,
    [FORMAT_SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  assert.equal(
    (JSON.parse(describeRun.stdout) as { name: string }).name,
    'format.mts',
  )

  const helpRun = nodeSpawnSync(
    process.execPath,
    [FORMAT_SCRIPT_PATH, '--help'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /--stdin-filepath=<name>/)

  const mockChild = path.join(dir, 'mock-child.mjs')
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    mockChild,
    `export function spawnSync(command, args, options) {
  return { status: 0, stdout: options?.input ?? '', stderr: '' }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === ${JSON.stringify(FORMAT_SCRIPT_URL)} &&
      specifier === './process/child-process.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockChild).href)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const stdinRun = nodeSpawnSync(
    process.execPath,
    ['--import', preload, FORMAT_SCRIPT_PATH, '--stdin-filepath=demo.mts'],
    {
      cwd: dir,
      encoding: 'utf8',
      input: 'export const ok = true\n',
      timeout: 15_000,
    },
  )
  assert.equal(stdinRun.status, 0, stdinRun.stderr)
  assert.equal(stdinRun.stdout, 'export const ok = true\n')
})
