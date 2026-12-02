import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface SpawnOutcome {
  code: number
  signal: NodeJS.Signals | null
  stdout?: string
  stderr?: string
}

interface ProfileMockState {
  gitSyncCalls: Array<{
    args: readonly string[]
    options: Record<string, unknown>
  }>
  gitSyncHandler: (
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null; stdout: string; stderr: string }
  logs: Array<{ level: 'error' | 'log'; message: string }>
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<SpawnOutcome>
  teardownInstalls: number
}

const MOCK_KEY = Symbol.for('vowen.test.testProfileMocks')
const VALID_OID = '0123456789abcdef0123456789abcdef01234567'

const mockState: ProfileMockState = {
  gitSyncCalls: [],
  gitSyncHandler: () => ({
    status: 0,
    stdout: `# branch.oid ${VALID_OID}\n`,
    stderr: '',
  }),
  logs: [],
  runMainCalls: [],
  scriptArgs: ['--command', '["node","ok.mjs"]', '--timing-only'],
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, signal: null }),
  teardownInstalls: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:profile-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.testProfileMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
          export function scriptStdio(stdio) {
            return stdio
          }
          export function getScriptLogger() {
            return {
              log(message) { state.logs.push({ level: 'log', message }) },
              error(message) { state.logs.push({ level: 'error', message }) },
            }
          }
        `,
      }
    }
    if (url === 'mock:profile-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.testProfileMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:profile-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.testProfileMocks')]
          export function gitSync(args, options = {}) {
            state.gitSyncCalls.push({ args, options })
            return state.gitSyncHandler(args, options)
          }
        `,
      }
    }
    if (url === 'mock:profile-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:profile-lifecycle') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.testProfileMocks')]
          export function installChildTeardown() {
            state.teardownInstalls += 1
          }
        `,
      }
    }
    if (url === 'mock:profile-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.testProfileMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/test/profile.mts')) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:profile-script-output' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:profile-child-process' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:profile-git' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:profile-is-main' }
      }
      if (specifier === '../process/lifecycle.mts') {
        return { shortCircuit: true, url: 'mock:profile-lifecycle' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:profile-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, parseTestProfileArgs, runTestProfile } =
  await import('../../../../.vowen/scripts/test/profile.mts')

const savedExecArgv = [...process.execArgv]
test.beforeEach(() => {
  process.execArgv.length = 0
})
test.afterEach(() => {
  process.execArgv.splice(0, process.execArgv.length, ...savedExecArgv)
})

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(): void {
  mockState.gitSyncCalls.length = 0
  mockState.gitSyncHandler = () => ({
    status: 0,
    stdout: `# branch.oid ${VALID_OID}\n`,
    stderr: '',
  })
  mockState.logs.length = 0
  mockState.scriptArgs = ['--command', '["node","ok.mjs"]', '--timing-only']
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({ code: 0, signal: null })
  mockState.teardownInstalls = 0
}

function makeTempDir(
  t: test.TestContext,
  prefix = 'vowen-profile-test-',
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeSampleCpuProfile(
  filePath: string,
  options: {
    hotspotCount?: number
    negativeDelta?: boolean
    vitestWorkerUrl?: boolean
  } = {},
): void {
  const hotspotCount = options.hotspotCount ?? 2
  const nodes: Array<{
    id: number
    callFrame: { functionName: string; url: string; lineNumber: number }
  }> = []
  const samples: number[] = []
  const timeDeltas: number[] = []
  for (let index = 0; index < hotspotCount; index += 1) {
    const id = index + 1
    const url =
      index === 0 && options.vitestWorkerUrl
        ? '/repo/node_modules/vitest/dist/worker.js'
        : `/repo/src/mod-${index}.mts`
    nodes.push({
      id,
      callFrame: {
        functionName: `fn${index}`,
        url,
        lineNumber: index + 10,
      },
    })
    samples.push(id)
    timeDeltas.push(1000)
  }
  if (options.negativeDelta && hotspotCount >= 2) {
    samples.push(1)
    timeDeltas.push(-500)
  }
  const totalDelta = timeDeltas.reduce((sum, delta) => sum + delta, 0)
  writeFileSync(
    filePath,
    JSON.stringify({
      nodes,
      samples,
      timeDeltas,
      startTime: 1000,
      endTime: 1000 + totalDelta + 500,
    }),
  )
}

function extractCpuProfDir(env: Record<string, unknown>): string {
  const nodeOptions = String(env['NODE_OPTIONS'] ?? '')
  const match = /--cpu-prof-dir=("[^"]+"|\S+)/u.exec(nodeOptions)
  assert.ok(match, `expected --cpu-prof-dir in NODE_OPTIONS: ${nodeOptions}`)
  const raw = match[1]!
  return raw.startsWith('"') ? (JSON.parse(raw) as string) : raw
}

test('parseTestProfileArgs parses valid arguments and rejects invalid inputs', () => {
  const defaults = parseTestProfileArgs(
    ['--command', '["node","a.mjs"]'],
    '/tmp/work',
  )
  assert.deepEqual(defaults, {
    command: ['node', 'a.mjs'],
    cwd: '/tmp/work',
    outputDir: undefined,
    measure: false,
    runs: 1,
    timingOnly: false,
    vitestWorkers: false,
  })

  const full = parseTestProfileArgs(
    [
      '--command',
      '["pnpm","test"]',
      '--cwd',
      'packages/app',
      '--output-dir',
      'reports',
      '--measure',
      '--runs',
      '3',
      '--vitest-workers',
    ],
    '/tmp/work',
  )
  assert.deepEqual(full, {
    command: ['pnpm', 'test'],
    cwd: '/tmp/work/packages/app',
    outputDir: '/tmp/work/reports',
    measure: true,
    runs: 3,
    timingOnly: false,
    vitestWorkers: true,
  })

  const badCases: string[][] = [
    [],
    ['--command', 'not-json'],
    ['--command', '[]'],
    ['--command', '[123]'],
    ['--command', '["node\\u0000"]'],
    ['--command', '["   "]'],
    ['--command', '["node"]', '--runs', '0'],
    ['--command', '["node"]', '--runs', '9007199254740992'],
    ['--command', '["node"]', '--timing-only', '--vitest-workers'],
  ]
  for (const argv of badCases) {
    assert.throws(
      () => parseTestProfileArgs(argv, '/tmp/work'),
      /Invalid test profiling request\./,
    )
  }
})

test('runTestProfile validates conflicting CPU profile flags and unsupported Node profiling flags', async t => {
  resetMocks()
  const outDir = makeTempDir(t)

  await withEnv({ NODE_OPTIONS: undefined }, async () => {
    await assert.rejects(
      () =>
        runTestProfile({
          command: ['node', '--cpu-prof', 'a.mjs'],
          cwd: outDir,
          outputDir: outDir,
          runs: 1,
          timingOnly: false,
          vitestWorkers: false,
        }),
      /existing CPU profiling flags conflict/,
    )

    const originalFlags = process.allowedNodeEnvironmentFlags
    Object.defineProperty(process, 'allowedNodeEnvironmentFlags', {
      configurable: true,
      value: {
        has: (flag: string) => flag !== '--cpu-prof',
      },
    })
    try {
      await assert.rejects(
        () =>
          runTestProfile({
            command: ['node', 'a.mjs'],
            cwd: outDir,
            outputDir: outDir,
            runs: 1,
            timingOnly: false,
            vitestWorkers: false,
          }),
        /cannot profile through NODE_OPTIONS/,
      )
    } finally {
      Object.defineProperty(process, 'allowedNodeEnvironmentFlags', {
        configurable: true,
        value: originalFlags,
      })
    }
  })
})

test('runTestProfile runs timing-only mode, honors default outputDir, and tracks git source state', async t => {
  resetMocks()
  const workDir = makeTempDir(t)

  mockState.gitSyncHandler = () => {
    if (mockState.gitSyncCalls.length === 1) {
      return {
        status: 0,
        stdout: `# branch.oid ${VALID_OID}\n1 .M N... 100644 100644 100644 a b file.ts\n`,
        stderr: '',
      }
    }
    return { status: 1, stdout: '', stderr: 'not a git repo' }
  }

  const report = await withEnv({ NODE_OPTIONS: '--inspect' }, () =>
    runTestProfile({
      command: ['echo', 'hi'],
      cwd: workDir,
      measure: true,
      runs: 1,
      timingOnly: true,
      vitestWorkers: false,
    }),
  )
  t.after(() => rmSync(report.directory, { recursive: true, force: true }))

  assert.equal(report.mode, 'timing')
  assert.equal(report.profilingEnabled, true)
  assert.equal(report.exitCode, 0)
  assert.equal(report.worktreeDirty, true)
  assert.deepEqual(report.sourceStateBefore, {
    revision: VALID_OID,
    digest: undefined,
    complete: false,
  })
  assert.deepEqual(report.sourceStateAfter, {
    revision: undefined,
    digest: undefined,
    complete: false,
  })
  assert.equal(mockState.spawnCalls.length, 1)
  const spawnCall = mockState.spawnCalls[0]!
  assert.equal(spawnCall.command, 'echo')
  assert.deepEqual(spawnCall.args, ['hi'])
  assert.equal(spawnCall.options['VOWEN_TEST_MEASURE'], undefined)
  const childEnv = spawnCall.options['env'] as Record<string, unknown>
  assert.equal(childEnv['VOWEN_TEST_MEASURE'], '1')
  assert.equal(childEnv['NODE_OPTIONS'], '--inspect')
  assert.deepEqual(report.runs[0]!.profilingNodeOptions, [])

  const written = JSON.parse(readFileSync(report.reportPath, 'utf8')) as {
    version: number
  }
  assert.equal(written.version, 2)
})

test('runTestProfile handles git throwing, initial oid, signals, spawn throw, and early exit stop', async t => {
  resetMocks()
  const outDir = makeTempDir(t)

  mockState.gitSyncHandler = () => {
    if (mockState.gitSyncCalls.length === 1) {
      return { status: 0, stdout: '# branch.oid (initial)\n', stderr: '' }
    }
    throw new Error('git unavailable')
  }

  mockState.spawnHandler = async () => ({
    code: 0,
    signal: 'SIGTERM',
  })

  const sigReport = await withEnv({ NODE_OPTIONS: undefined }, () =>
    runTestProfile({
      command: ['node', 'test.mjs'],
      cwd: outDir,
      outputDir: outDir,
      runs: 2,
      timingOnly: true,
      vitestWorkers: false,
    }),
  )
  assert.equal(sigReport.runs.length, 1)
  assert.equal(sigReport.runs[0]!.childExitCode, undefined)
  assert.equal(sigReport.runs[0]!.childSignal, 'SIGTERM')
  assert.equal(
    sigReport.runs[0]!.exitCode,
    128 + (os.constants.signals.SIGTERM ?? 1),
  )
  assert.equal(sigReport.runs[0]!.executedCommand[0], process.execPath)
  assert.equal(sigReport.sourceStateBefore.complete, false)
  assert.equal(sigReport.sourceStateAfter.revision, undefined)

  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: 'SIGUNKNOWN_TEST' as NodeJS.Signals,
  })
  const unknownSigReport = await withEnv({ NODE_OPTIONS: undefined }, () =>
    runTestProfile({
      command: ['node', 'test.mjs'],
      cwd: outDir,
      outputDir: outDir,
      runs: 1,
      timingOnly: true,
      vitestWorkers: false,
    }),
  )
  assert.equal(unknownSigReport.runs[0]!.exitCode, 129)

  resetMocks()
  mockState.spawnHandler = async () => {
    throw new Error('spawn failed')
  }
  const throwReport = await withEnv({ NODE_OPTIONS: undefined }, () =>
    runTestProfile({
      command: ['node', 'test.mjs'],
      cwd: outDir,
      outputDir: outDir,
      runs: 1,
      timingOnly: false,
      vitestWorkers: false,
    }),
  )
  assert.equal(throwReport.exitCode, 1)
  assert.match(throwReport.runs[0]!.diagnostics[0]!, /spawn failed/)
  assert.match(throwReport.runs[0]!.diagnostics[1]!, /No valid CPU profiles/)
})

test('runTestProfile collects CPU profiles, vitest worker preload, invalid profile diagnostics, and missing worker diagnostics', async t => {
  resetMocks()
  const outDir = makeTempDir(t)

  mockState.spawnHandler = async (_cmd, _args, options) => {
    const profDir = extractCpuProfDir(options['env'] as Record<string, unknown>)
    writeSampleCpuProfile(
      path.join(profDir, 'CPU.20260101.000000.100.1.0001.cpuprofile'),
      { hotspotCount: 6, negativeDelta: true, vitestWorkerUrl: true },
    )
    return { code: 0, signal: null }
  }

  const goodReport = await withEnv(
    { NODE_OPTIONS: '--max-old-space-size=512' },
    () =>
      runTestProfile({
        command: ['node', 'test.mjs'],
        cwd: outDir,
        outputDir: outDir,
        runs: 2,
        timingOnly: false,
        vitestWorkers: true,
      }),
  )

  assert.equal(goodReport.exitCode, 0)
  assert.equal(goodReport.runs.length, 2)
  assert.equal(goodReport.sourceStateBefore.complete, true)
  assert.equal(goodReport.sourceStateBefore.digest, VALID_OID)
  assert.equal(goodReport.runs[0]!.profiles.length, 1)
  assert.equal(goodReport.runs[0]!.workerProfiles, 1)
  assert.equal(goodReport.runs[0]!.vitestWorkerProfiles, 1)
  assert.ok(goodReport.runs[0]!.profilingPreload)
  assert.match(
    String(
      (mockState.spawnCalls[0]!.options['env'] as Record<string, unknown>)[
        'NODE_OPTIONS'
      ],
    ),
    /--max-old-space-size=512 --cpu-prof /,
  )

  resetMocks()
  mockState.spawnHandler = async (_cmd, _args, options) => {
    const profDir = extractCpuProfDir(options['env'] as Record<string, unknown>)
    writeFileSync(path.join(profDir, 'bad.cpuprofile'), '{not-valid-json')
    writeSampleCpuProfile(
      path.join(profDir, 'CPU.20260101.000000.100.0.0002.cpuprofile'),
      { hotspotCount: 1, negativeDelta: false, vitestWorkerUrl: false },
    )
    return { code: 0, signal: null }
  }

  const diagReport = await withEnv({ NODE_OPTIONS: undefined }, () =>
    runTestProfile({
      command: ['node', 'test.mjs'],
      cwd: outDir,
      outputDir: outDir,
      runs: 1,
      timingOnly: false,
      vitestWorkers: true,
    }),
  )
  assert.equal(diagReport.exitCode, 1)
  assert.equal(diagReport.runs[0]!.profiles.length, 1)
  assert.equal(diagReport.runs[0]!.vitestWorkerProfiles, 0)
  assert.equal(diagReport.runs[0]!.diagnostics.length, 2)
  assert.match(
    diagReport.runs[0]!.diagnostics[1]!,
    /No Vitest worker profile evidence/,
  )

  resetMocks()
  mockState.spawnHandler = async () => ({ code: 2, signal: null })
  const failChildReport = await withEnv({ NODE_OPTIONS: undefined }, () =>
    runTestProfile({
      command: ['node', 'test.mjs'],
      cwd: outDir,
      outputDir: outDir,
      runs: 1,
      timingOnly: false,
      vitestWorkers: false,
    }),
  )
  assert.equal(failChildReport.exitCode, 2)
  assert.match(
    failChildReport.runs[0]!.diagnostics[0]!,
    /No valid CPU profiles/,
  )
})

test('main logs report details, hotspots, negative-delta warning, and diagnostics, and entrypoint registers runMain', async t => {
  resetMocks()
  const outDir = makeTempDir(t)

  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help, /Usage: pnpm run test:profile/)

  mockState.scriptArgs = [
    '--command',
    '["node","spec.mjs"]',
    '--cwd',
    outDir,
    '--output-dir',
    outDir,
    '--vitest-workers',
  ]
  mockState.spawnHandler = async (_cmd, _args, options) => {
    const profDir = extractCpuProfDir(options['env'] as Record<string, unknown>)
    writeSampleCpuProfile(
      path.join(profDir, 'CPU.20260101.000000.100.1.0001.cpuprofile'),
      { hotspotCount: 6, negativeDelta: true, vitestWorkerUrl: false },
    )
    return { code: 0, signal: null }
  }

  const exitCode = await withEnv({ NODE_OPTIONS: undefined }, () => entry.fn())
  assert.equal(exitCode, 1)
  assert.equal(mockState.teardownInstalls, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('Test performance report:'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' &&
        l.message.includes('Reordered') &&
        l.message.includes('negative time deltas'),
    ),
  )
  assert.equal(
    mockState.logs.filter(
      l => l.level === 'log' && l.message.includes('ms sampled:'),
    ).length,
    5,
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'error' &&
        l.message.includes('No Vitest worker profile evidence'),
    ),
  )

  resetMocks()
  mockState.scriptArgs = [
    '--command',
    '["node","clean.mjs"]',
    '--cwd',
    outDir,
    '--output-dir',
    outDir,
  ]
  mockState.spawnHandler = async (_cmd, _args, options) => {
    const profDir = extractCpuProfDir(options['env'] as Record<string, unknown>)
    writeSampleCpuProfile(
      path.join(profDir, 'CPU.20260101.000000.100.0.0001.cpuprofile'),
      { hotspotCount: 1, negativeDelta: false, vitestWorkerUrl: false },
    )
    return { code: 0, signal: null }
  }
  const cleanCode = await withEnv({ NODE_OPTIONS: undefined }, () => main())
  assert.equal(cleanCode, 0)
  assert.equal(
    mockState.logs.some(l => l.message.includes('Reordered')),
    false,
  )
})
