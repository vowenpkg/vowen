import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as OptimizeModule from '../../../../../.vowen/scripts/gen/png/optimize.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'group' | 'groupEnd' | 'info' | 'log' | 'warn'
  message?: string | undefined
}

interface OptimizeMockState {
  capturedMain?: (() => Promise<void>) | undefined
  commandExists?: ((name: string) => boolean) | undefined
  compareImageAppearance?:
    | ((
        reference: string,
        candidate: string,
      ) => Promise<{ alpha: number; pixelDiffs: number; rgb: number }>)
    | undefined
  ensureTool?:
    | ((
        name: string,
      ) => Promise<{ available: boolean; binPath?: string | undefined }>)
    | undefined
  getScriptArgs?: (() => string[]) | undefined
  logs: LogEntry[]
  setRepoRoot?: ((dir: string) => void) | undefined
  spawn?:
    | ((
        command: string,
        args: readonly string[],
        options?: unknown,
      ) => Promise<unknown>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.png.optimize.test.mocks')
const mockState: OptimizeMockState = { logs: [] }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/gen/png/optimize.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const harnessDir = realpathSync(
  mkdtempSync(path.join(os.tmpdir(), 'vowen-png-harness-')),
)
after(() => {
  rmSync(harnessDir, { recursive: true, force: true })
})

function writeMockFile(name: string, content: string): string {
  const filePath = path.join(harnessDir, name)
  writeFileSync(filePath, content)
  return pathToFileURL(filePath).href
}

const MOCK_SPECIFIERS = new Map<string, string>([
  [
    '../../external-tools/manager.mts',
    writeMockFile(
      'manager-mock.mts',
      `const state = globalThis[${JSON.stringify(MOCK_KEY)}] ?? globalThis[Symbol.for('vowen.png.optimize.test.mocks')]
export async function ensureTool(name) {
  return state.ensureTool ? state.ensureTool(name) : { available: false }
}
`,
    ),
  ],
  [
    '../../setup/ecosystems.mts',
    writeMockFile(
      'ecosystems-mock.mts',
      `const state = globalThis[Symbol.for('vowen.png.optimize.test.mocks')]
export function defaultCommandExists(name) {
  return state.commandExists ? state.commandExists(name) : false
}
`,
    ),
  ],
  [
    '../../process/child-process.mts',
    writeMockFile(
      'child-process-mock.mts',
      `export * from ${JSON.stringify(scriptUrl('process/child-process.mts'))}
const state = globalThis[Symbol.for('vowen.png.optimize.test.mocks')]
export async function spawn(command, args, options) {
  if (state.spawn) {
    return state.spawn(command, args, options)
  }
  return { code: 0, signal: null, stdout: '', stderr: '' }
}
`,
    ),
  ],
  [
    '../../paths.mts',
    writeMockFile(
      'paths-mock.mts',
      `import * as real from ${JSON.stringify(scriptUrl('paths.mts'))}
const state = globalThis[Symbol.for('vowen.png.optimize.test.mocks')]
export let REPO_ROOT = real.REPO_ROOT
state.setRepoRoot = value => { REPO_ROOT = value }
`,
    ),
  ],
  [
    '../images/appearance.mts',
    writeMockFile(
      'appearance-mock.mts',
      `import * as real from ${JSON.stringify(scriptUrl('gen/images/appearance.mts'))}
export const IMAGE_SIMILARITY_FLOOR = real.IMAGE_SIMILARITY_FLOOR
export const PIXEL_DIFFERENCE_THRESHOLD = real.PIXEL_DIFFERENCE_THRESHOLD
export const imageSimilarityPasses = real.imageSimilarityPasses
const state = globalThis[Symbol.for('vowen.png.optimize.test.mocks')]
export async function compareImageAppearance(reference, candidate) {
  return state.compareImageAppearance
    ? state.compareImageAppearance(reference, candidate)
    : real.compareImageAppearance(reference, candidate)
}
`,
    ),
  ],
  [
    '../../process/script-output.mts',
    writeMockFile(
      'script-output-mock.mts',
      `import * as real from ${JSON.stringify(scriptUrl('process/script-output.mts'))}
export const scriptStdio = real.scriptStdio
export const writeScriptStderr = real.writeScriptStderr
export const writeScriptStdout = real.writeScriptStdout
const state = globalThis[Symbol.for('vowen.png.optimize.test.mocks')]
const loggerProxy = {
  info(message) { state.logs.push({ level: 'info', message }) },
  log(message) { state.logs.push({ level: 'log', message }) },
  warn(message) { state.logs.push({ level: 'warn', message }) },
  error(message) { state.logs.push({ level: 'error', message }) },
  fail(message) { state.logs.push({ level: 'fail', message }) },
  group() { state.logs.push({ level: 'group' }) },
  groupEnd() { state.logs.push({ level: 'groupEnd' }) },
}
export function getScriptLogger() {
  return loggerProxy
}
export function getScriptArgs(options) {
  return state.getScriptArgs ? state.getScriptArgs() : real.getScriptArgs(options)
}
`,
    ),
  ],
  [
    '../../process/main/run.mts',
    writeMockFile(
      'run-main-mock.mts',
      `import * as real from ${JSON.stringify(scriptUrl('process/main/run.mts'))}
export * from ${JSON.stringify(scriptUrl('process/main/run.mts'))}
const state = globalThis[Symbol.for('vowen.png.optimize.test.mocks')]
export function runMain(fn, meta) {
  state.capturedMain = fn
  return real.runMain(fn, meta)
}
`,
    ),
  ],
])

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === SCRIPT_URL) {
      const mockUrl = MOCK_SPECIFIERS.get(specifier)
      if (mockUrl) {
        return { shortCircuit: true, url: mockUrl }
      }
    }
    return nextResolve(specifier, ctx)
  },
})

const savedArgv = [...process.argv]
const savedExitCode = process.exitCode
let optimizeMod: typeof OptimizeModule
{
  const stdoutMock = mock.method(process.stdout, 'write', () => true)
  process.argv = [process.execPath, SCRIPT_PATH, '--describe']
  try {
    optimizeMod = await import(SCRIPT_URL)
    await new Promise(resolve => setImmediate(resolve))
  } finally {
    process.argv = savedArgv
    process.exitCode = savedExitCode
    stdoutMock.mock.restore()
  }
}

const { getAvailableTools, optimizeDirectory, optimizePng } = optimizeMod
type Tool = OptimizeModule.Tool

function makeTempDir(t: test.TestContext): string {
  const directory = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-png-test-')),
  )
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function resetMocks(t: test.TestContext): void {
  const prevExitCode = process.exitCode
  t.after(() => {
    mockState.commandExists = undefined
    mockState.compareImageAppearance = undefined
    mockState.ensureTool = undefined
    mockState.getScriptArgs = undefined
    mockState.spawn = undefined
    mockState.logs.length = 0
    process.exitCode = prevExitCode
  })
  mockState.commandExists = undefined
  mockState.compareImageAppearance = undefined
  mockState.ensureTool = undefined
  mockState.getScriptArgs = undefined
  mockState.spawn = undefined
  mockState.logs.length = 0
  process.exitCode = undefined
}

function optimizer(candidate: Buffer): Tool {
  return {
    name: 'fixture',
    check: async () => 'fixture',
    optimize: async (_bin, file) => {
      writeFileSync(file, candidate)
      return true
    },
  }
}

test('optimizePng replaces the source only after visual comparison passes', async t => {
  const directory = makeTempDir(t)
  const file = path.join(directory, 'image.png')
  const original = Buffer.from('original image bytes')
  const optimized = Buffer.from('smaller candidate')
  writeFileSync(file, original)
  const result = await optimizePng(
    file,
    {},
    {
      getAvailableTools: async () => [
        { tool: optimizer(optimized), binPath: 'fixture' },
      ],
      compare: async (reference, candidate) => {
        assert.equal(reference, file)
        assert.match(candidate, /\.vowen-png-/u)
        return { rgb: 1, alpha: 1, pixelDiffs: 0 }
      },
    },
  )
  assert.deepEqual(result, { success: true, tool: 'fixture' })
  assert.deepEqual(readFileSync(file), optimized)
})

test('optimizePng rejects degraded output and preserves the source', async t => {
  const directory = makeTempDir(t)
  const file = path.join(directory, 'image.png')
  const original = Buffer.from('original image bytes')
  writeFileSync(file, original)
  const result = await optimizePng(
    file,
    {},
    {
      getAvailableTools: async () => [
        {
          tool: optimizer(Buffer.from('changed image bytes')),
          binPath: 'fixture',
        },
      ],
      compare: async () => ({ rgb: 0.8, alpha: 1, pixelDiffs: 0 }),
    },
  )
  assert.equal(result.success, false)
  assert.match(result.reason ?? '', /Visual check failed/u)
  assert.deepEqual(readFileSync(file), original)
})

test('getAvailableTools probes ensureTool and commandExists fallbacks for all tiers', async t => {
  resetMocks(t)

  // Tier 1: no tools available anywhere.
  assert.deepEqual(await getAvailableTools(), [])

  // Tier 2: ensureTool resolves oxipng and pngquant; commandExists resolves optipng.
  mockState.ensureTool = async name => ({
    available: true,
    binPath: `/mock/bin/${name}`,
  })
  mockState.commandExists = name => name === 'optipng'
  const fromEnsure = await getAvailableTools()
  assert.deepEqual(
    fromEnsure.map(entry => [entry.tool.name, entry.binPath]),
    [
      ['oxipng', '/mock/bin/oxipng'],
      ['pngquant', '/mock/bin/pngquant'],
      ['optipng', 'optipng'],
    ],
  )

  // Tier 3: ensureTool unavailable, PATH commandExists fallback hits oxipng and pngquant.
  mockState.ensureTool = async () => ({ available: false })
  mockState.commandExists = name => name === 'oxipng' || name === 'pngquant'
  const fromPath = await getAvailableTools()
  assert.deepEqual(
    fromPath.map(entry => [entry.tool.name, entry.binPath]),
    [
      ['oxipng', 'oxipng'],
      ['pngquant', 'pngquant'],
    ],
  )
})

test('built-in tool optimize handlers pass expected flags and catch spawn failures', async t => {
  resetMocks(t)
  const dir = makeTempDir(t)
  const file = path.join(dir, 'sample.png')
  writeFileSync(file, 'png-bytes')

  mockState.ensureTool = async name => ({
    available: true,
    binPath: `/bin/${name}`,
  })
  mockState.commandExists = name => name === 'optipng'

  const tools = await getAvailableTools()
  const oxipng = tools.find(entry => entry.tool.name === 'oxipng')!
  const pngquant = tools.find(entry => entry.tool.name === 'pngquant')!
  const optipng = tools.find(entry => entry.tool.name === 'optipng')!

  const calls: Array<{ command: string; args: readonly string[] }> = []
  mockState.spawn = async (command, args) => {
    calls.push({ command, args })
    return { code: 0, signal: null, stdout: '', stderr: '' }
  }

  assert.equal(
    await oxipng.tool.optimize(oxipng.binPath, file, { strip: true }),
    true,
  )
  assert.equal(
    await oxipng.tool.optimize(oxipng.binPath, file, { strip: false }),
    true,
  )
  assert.equal(await pngquant.tool.optimize(pngquant.binPath, file, {}), true)
  assert.equal(
    await pngquant.tool.optimize(pngquant.binPath, file, {
      quality: 75,
      strip: false,
    }),
    true,
  )
  assert.equal(
    await optipng.tool.optimize(optipng.binPath, file, { strip: true }),
    true,
  )
  assert.equal(
    await optipng.tool.optimize(optipng.binPath, file, { strip: false }),
    true,
  )

  assert.deepEqual(calls, [
    { command: '/bin/oxipng', args: ['-o', '4', '--strip', 'all', file] },
    { command: '/bin/oxipng', args: ['-o', '4', '--strip', 'safe', file] },
    {
      command: '/bin/pngquant',
      args: [
        '--force',
        '--ext',
        '.png',
        '--quality',
        '80-100',
        '--strip',
        file,
      ],
    },
    {
      command: '/bin/pngquant',
      args: ['--force', '--ext', '.png', '--quality', '75-100', file],
    },
    { command: 'optipng', args: ['-o2', '-strip', 'all', file] },
    { command: 'optipng', args: ['-o2', file] },
  ])

  // Rejecting spawn returns false across all three tools.
  mockState.spawn = async () => {
    throw new Error('spawn failed')
  }
  assert.equal(await oxipng.tool.optimize(oxipng.binPath, file, {}), false)
  assert.equal(await pngquant.tool.optimize(pngquant.binPath, file, {}), false)
  assert.equal(await optipng.tool.optimize(optipng.binPath, file, {}), false)
})

test('optimizePng handles no tools, lossy preference, fallback, and tool failure', async t => {
  resetMocks(t)
  const dir = makeTempDir(t)
  const file = path.join(dir, 'icon.png')
  writeFileSync(file, 'original-png-data')

  // No tools available via real getAvailableTools.
  assert.deepEqual(await optimizePng(file), {
    success: false,
    tool: undefined,
  })

  // Lossy preference picks pngquant when both oxipng and pngquant exist.
  mockState.ensureTool = async name => ({ available: true, binPath: name })
  mockState.compareImageAppearance = async () => ({
    rgb: 1,
    alpha: 1,
    pixelDiffs: 0,
  })
  const invoked: string[] = []
  mockState.spawn = async (command, args) => {
    invoked.push(command)
    writeFileSync(args.at(-1)!, 'smaller')
    return { code: 0, signal: null, stdout: '', stderr: '' }
  }
  assert.deepEqual(await optimizePng(file, { lossy: true }), {
    success: true,
    tool: 'pngquant',
  })
  assert.deepEqual(invoked, ['pngquant'])
  assert.equal(readFileSync(file, 'utf8'), 'smaller')

  // Lossy preference falls back to tools[0] when pngquant is absent.
  mockState.ensureTool = async name =>
    name === 'oxipng'
      ? { available: true, binPath: 'oxipng' }
      : { available: false }
  invoked.length = 0
  assert.deepEqual(await optimizePng(file, { lossy: true }), {
    success: true,
    tool: 'oxipng',
  })
  assert.deepEqual(invoked, ['oxipng'])

  // Optimizer returns false when spawn rejects.
  mockState.spawn = async () => {
    throw new Error('boom')
  }
  assert.deepEqual(await optimizePng(file), {
    success: false,
    tool: 'oxipng',
  })
})

test('optimizeDirectory handles empty toolset and counts successes vs failures', async t => {
  resetMocks(t)
  const dir = makeTempDir(t)
  mkdirSync(path.join(dir, 'nested'), { recursive: true })
  const first = path.join(dir, 'a.png')
  const second = path.join(dir, 'nested', 'b.png')
  writeFileSync(first, 'first-png')
  writeFileSync(second, 'second-png')
  writeFileSync(path.join(dir, 'ignore.txt'), 'not a png')

  assert.deepEqual(await optimizeDirectory(dir), {
    processed: 0,
    failed: 0,
    tool: undefined,
  })

  mockState.ensureTool = async name =>
    name === 'oxipng'
      ? { available: true, binPath: 'oxipng' }
      : { available: false }
  mockState.compareImageAppearance = async () => ({
    rgb: 1,
    alpha: 1,
    pixelDiffs: 0,
  })
  let count = 0
  mockState.spawn = async (_command, args) => {
    count += 1
    if (count === 2) {
      throw new Error('second file failed')
    }
    writeFileSync(args.at(-1)!, 'ok')
    return { code: 0, signal: null, stdout: '', stderr: '' }
  }

  assert.deepEqual(await optimizeDirectory(dir, { strip: true }), {
    processed: 1,
    failed: 1,
    tool: 'oxipng',
  })
})

test('main handles --check, --dir, and single-file flows across success and error cases', async t => {
  resetMocks(t)
  const root = makeTempDir(t)
  mockState.setRepoRoot!(root)

  const run = async (args: string[]) => {
    mockState.logs.length = 0
    process.exitCode = undefined
    mockState.getScriptArgs = () => args
    await mockState.capturedMain!()
  }

  // --check with no tools logs install instructions and sets exitCode = 1.
  await run(['--check'])
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'error' &&
        entry.message === 'No PNG optimization tools found.',
    ),
  )
  assert.ok(mockState.logs.some(entry => entry.level === 'group'))
  assert.ok(mockState.logs.some(entry => entry.level === 'groupEnd'))

  // --dir without a path.
  await run(['--dir'])
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry => entry.message === '--dir requires a directory path',
    ),
  )

  // --dir with missing directory.
  await run(['--dir', 'missing-dir'])
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry => entry.message === 'Directory not found: missing-dir',
    ),
  )

  // --dir with existing directory but no tools.
  const assetsDir = path.join(root, 'assets')
  mkdirSync(assetsDir, { recursive: true })
  const imgA = path.join(assetsDir, 'a.png')
  const imgB = path.join(assetsDir, 'b.png')
  writeFileSync(imgA, '0123456789')
  writeFileSync(imgB, '0123456789')

  await run(['--dir', 'assets'])
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry => entry.message === 'No PNG optimization tools available',
    ),
  )

  // Missing positional file arg.
  await run(['--lossy'])
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(entry =>
      entry.message?.includes('Usage: png/optimize.mts'),
    ),
  )

  // Missing file path.
  await run(['missing.png'])
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry => entry.message === 'File not found: missing.png',
    ),
  )

  // Existing file with no tools.
  const singleFile = path.join(root, 'hero.png')
  writeFileSync(singleFile, '01234567890123456789')
  await run(['hero.png'])
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry => entry.message === 'No PNG optimization tools available',
    ),
  )

  // Enable oxipng and pngquant for --check and optimization runs.
  mockState.ensureTool = async name => ({ available: true, binPath: name })
  await run(['--check'])
  assert.equal(process.exitCode, undefined)
  assert.ok(
    mockState.logs.some(
      entry => entry.message === 'Available tools: oxipng, pngquant',
    ),
  )

  // --dir with partial failure reports ", 1 failed".
  mockState.compareImageAppearance = async () => ({
    rgb: 1,
    alpha: 1,
    pixelDiffs: 0,
  })
  let dirCall = 0
  mockState.spawn = async (_cmd, args) => {
    dirCall += 1
    if (dirCall === 2) {
      throw new Error('fail second')
    }
    writeFileSync(args.at(-1)!, '1234')
    return { code: 0, signal: null, stdout: '', stderr: '' }
  }
  await run(['--dir', 'assets', '--lossy', '--strip'])
  assert.equal(process.exitCode, undefined)
  assert.ok(
    mockState.logs.some(
      entry => entry.message === 'Optimized 1 files with pngquant, 1 failed',
    ),
  )

  // --dir with all passing omits failed suffix.
  mockState.spawn = async (_cmd, args) => {
    writeFileSync(args.at(-1)!, '1234')
    return { code: 0, signal: null, stdout: '', stderr: '' }
  }
  await run(['--dir', 'assets'])
  assert.ok(
    mockState.logs.some(
      entry => entry.message === 'Optimized 2 files with oxipng',
    ),
  )

  // Single file failure without reason (tool.optimize failed).
  mockState.spawn = async () => {
    throw new Error('optimize error')
  }
  await run(['hero.png'])
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      entry => entry.message === 'Optimization failed with oxipng',
    ),
  )

  // Single file failure with reason (visual check failed).
  mockState.spawn = async (_cmd, args) => {
    writeFileSync(args.at(-1)!, 'changed')
    return { code: 0, signal: null, stdout: '', stderr: '' }
  }
  mockState.compareImageAppearance = async () => ({
    rgb: 0.5,
    alpha: 1,
    pixelDiffs: 12,
  })
  await run(['hero.png'])
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(entry =>
      entry.message?.includes('Visual check failed'),
    ),
  )

  // Single file success logs before/after sizes and percentage saved.
  mockState.compareImageAppearance = async () => ({
    rgb: 1,
    alpha: 1,
    pixelDiffs: 0,
  })
  await run(['hero.png', '--lossy', '--strip'])
  assert.equal(process.exitCode, undefined)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'info' &&
        entry.message?.includes(
          'hero.png: 20 → 7 bytes (65.0% saved) via pngquant',
        ),
    ),
  )
})

test('CLI entrypoint executes in isolated child process via registerHooks', t => {
  const dir = makeTempDir(t)
  const preload = path.join(dir, 'preload.mjs')
  const pathsMock = path.join(dir, 'paths-mock.mjs')
  writeFileSync(pathsMock, `export const REPO_ROOT = ${JSON.stringify(dir)}\n`)
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/gen/png/optimize.mts') && specifier === '../../paths.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
  )

  const res = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, 'nonexistent.png'],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 1)
  assert.match(res.stderr, /File not found: nonexistent\.png/u)
})
