import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type {
  LaneCommandResult,
  LaneCommandRunner,
} from '../../../../.vowen/scripts/cover/lane-contract.mts'
import type { LlvmCoverageTools } from '../../../../.vowen/scripts/cover/llvm-toolchain.mts'

interface SmokeMockState {
  exportHandler: (config: {
    roots: ReadonlyArray<{ root: string; requiredSources: readonly string[] }>
  }) => Promise<Map<string, string>>
  isMain: boolean
  platform: NodeJS.Platform
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: Record<string, unknown>
  }>
  runnerCalls: Array<{
    cmd: string
    args: string[]
    cwd: string
    env: NodeJS.ProcessEnv | undefined
  }>
  runnerHandler: LaneCommandRunner
  successLogs: string[]
  tools: LlvmCoverageTools
}

const MOCK_KEY = Symbol.for('vowen.test.llvmSmokeMocks')
const SMOKE_BASE_DIR = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-llvm-smoke-repo-'),
)
const SMOKE_REPO_ROOT = path.join(SMOKE_BASE_DIR, 'repo')
const SMOKE_SDK_DIR = path.join(SMOKE_BASE_DIR, 'MacOSX.sdk')
mkdirSync(SMOKE_REPO_ROOT, { recursive: true })
mkdirSync(SMOKE_SDK_DIR, { recursive: true })

const mockState: SmokeMockState = {
  exportHandler: async () => new Map(),
  isMain: true,
  platform: 'darwin',
  repoRoot: SMOKE_REPO_ROOT,
  runMainCalls: [],
  runnerCalls: [],
  runnerHandler: async (): Promise<LaneCommandResult> => ({
    exitCode: 0,
    stdout: '',
    stderr: '',
  }),
  successLogs: [],
  tools: {
    clang: '/llvm/bin/clang',
    clangxx: '/llvm/bin/clang++',
    llvmCov: '/llvm/bin/llvm-cov',
    llvmProfdata: '/llvm/bin/llvm-profdata',
    version: '19.1.7',
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:smoke-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import realProcess from 'node:process'
          const state = globalThis[Symbol.for('vowen.test.llvmSmokeMocks')]
          export default new Proxy(realProcess, {
            get(target, prop) {
              if (prop === 'platform') return state.platform
              const value = Reflect.get(target, prop)
              return typeof value === 'function' ? value.bind(target) : value
            },
          })
        `,
      }
    }
    if (url === 'mock:smoke-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.llvmSmokeMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:smoke-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.llvmSmokeMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:smoke-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.llvmSmokeMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:smoke-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.llvmSmokeMocks')]
          export function getScriptLogger() {
            return {
              success(msg) { state.successLogs.push(msg) },
            }
          }
        `,
      }
    }
    if (url === 'mock:smoke-toolchain') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.llvmSmokeMocks')]
          export async function ensureLlvmCoverageTools() { return state.tools }
        `,
      }
    }
    if (url === 'mock:smoke-native-lanes') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.llvmSmokeMocks')]
          export async function defaultLaneCommandRunner(cmd, args, cfg) {
            state.runnerCalls.push({ cmd, args, cwd: cfg.cwd, env: cfg.env })
            return state.runnerHandler(cmd, args, cfg)
          }
        `,
      }
    }
    if (url === 'mock:smoke-report') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.llvmSmokeMocks')]
          export async function exportLlvmCoverage(cfg) { return state.exportHandler(cfg) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/llvm-smoke.mts')) {
      const map: Record<string, string> = {
        'node:process': 'mock:smoke-process',
        '../paths.mts': 'mock:smoke-paths',
        '../process/is-main-module.mts': 'mock:smoke-is-main',
        '../process/main/run.mts': 'mock:smoke-run-main',
        '../process/script-output.mts': 'mock:smoke-script-output',
        './llvm-toolchain.mts': 'mock:smoke-toolchain',
        './native-lanes.mts': 'mock:smoke-native-lanes',
        './llvm-report.mts': 'mock:smoke-report',
      }
      const mapped = map[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { runLlvmCoverageSmoke } =
  await import('../../../../.vowen/scripts/cover/llvm-smoke.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(SMOKE_BASE_DIR, { recursive: true, force: true })
})

function setupSmokeRepo(
  t: test.TestContext,
  options: {
    moduleLocation?: 'producer' | 'consumer' | 'none'
    platform?: NodeJS.Platform
  } = {},
) {
  const relCmake = '.vowen/scripts/cover/llvm-coverage.cmake'
  const producerPath = path.join(
    SMOKE_REPO_ROOT,
    'template/base/conditional/cpp',
    relCmake,
  )
  const consumerPath = path.join(SMOKE_REPO_ROOT, relCmake)
  rmSync(producerPath, { force: true })
  rmSync(consumerPath, { force: true })
  t.after(() => {
    rmSync(producerPath, { force: true })
    rmSync(consumerPath, { force: true })
  })

  if (options.moduleLocation === 'producer') {
    mkdirSync(path.dirname(producerPath), { recursive: true })
    writeFileSync(producerPath, '# stub cmake\n', 'utf8')
  } else if (options.moduleLocation === 'consumer') {
    mkdirSync(path.dirname(consumerPath), { recursive: true })
    writeFileSync(consumerPath, '# stub cmake\n', 'utf8')
  }

  mockState.platform = options.platform ?? 'darwin'
  mockState.runnerCalls.length = 0
  mockState.successLogs.length = 0
  return { repoRoot: SMOKE_REPO_ROOT, sdkDir: SMOKE_SDK_DIR }
}

function lcovForSources(
  sources: readonly string[],
  hit = 1,
  total = 1,
): string {
  return sources
    .map(src => `TN:\nSF:${src}\nLF:${total}\nLH:${hit}\nend_of_record\n`)
    .join('')
}

test('entrypoint registers runLlvmCoverageSmoke with runMain when isMainModule is true', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]?.fn, runLlvmCoverageSmoke)
  assert.equal(mockState.runMainCalls[0]?.meta['json'], 'result')
})

test('runLlvmCoverageSmoke fails when llvm-coverage.cmake is missing', async t => {
  setupSmokeRepo(t, { moduleLocation: 'none' })
  await assert.rejects(() => runLlvmCoverageSmoke(), {
    message: /LLVM coverage CMake module is missing/,
  })
})

test('runLlvmCoverageSmoke passes on darwin using producer module and cleans scratch', async t => {
  const { sdkDir } = setupSmokeRepo(t, {
    moduleLocation: 'producer',
    platform: 'darwin',
  })
  let capturedScratch = ''
  let capturedCmakeText = ''

  mockState.runnerHandler = async (cmd, args, cfg) => {
    capturedScratch = cfg.cwd
    if (cmd === 'xcrun') {
      return { exitCode: 0, stdout: `${sdkDir}\n`, stderr: '' }
    }
    if (cmd === 'cmake' && args[0] === '-S') {
      capturedCmakeText = readFileSync(
        path.join(cfg.cwd, 'CMakeLists.txt'),
        'utf8',
      )
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    if (cmd === 'cmake' && args[0] === '--build') {
      const exe = path.join(cfg.cwd, 'build', 'coverage-fixture')
      mkdirSync(path.dirname(exe), { recursive: true })
      writeFileSync(exe, 'binary', 'utf8')
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    // Executed fixture binary
    writeFileSync(
      path.join(cfg.cwd, 'profiles', 'run.profraw'),
      'profraw-bytes',
      'utf8',
    )
    return { exitCode: 0, stdout: '', stderr: '' }
  }

  mockState.exportHandler = async cfg => {
    const sources = cfg.roots[0]!.requiredSources
    assert.equal(sources.length, 3)
    return new Map([['.', lcovForSources(sources)]])
  }

  await runLlvmCoverageSmoke()

  assert.match(capturedCmakeText, /OBJCXX/)
  assert.match(capturedCmakeText, /coverage-objc\.mm/)
  assert.equal(existsSync(capturedScratch), false)
  assert.deepEqual(mockState.successLogs, [
    'LLVM 19.1.7 smoke passed: compile, execute, profile merge, and coverage export',
  ])
})

test('runLlvmCoverageSmoke handles linux and win32 platforms using consumer module', async t => {
  for (const platform of ['linux', 'win32'] as const) {
    setupSmokeRepo(t, { moduleLocation: 'consumer', platform })
    let seenExe = ''

    mockState.runnerHandler = async (cmd, args, cfg) => {
      if (cmd === 'cmake' && args[0] === '--build') {
        const exeName =
          platform === 'win32' ? 'coverage-fixture.exe' : 'coverage-fixture'
        const exe = path.join(cfg.cwd, 'build', exeName)
        mkdirSync(path.dirname(exe), { recursive: true })
        writeFileSync(exe, 'binary', 'utf8')
        return { exitCode: 0, stdout: '', stderr: '' }
      }
      if (cmd !== 'cmake') {
        seenExe = cmd
        writeFileSync(
          path.join(cfg.cwd, 'profiles', 'run.profraw'),
          'profraw-bytes',
          'utf8',
        )
      }
      return { exitCode: 0, stdout: '', stderr: '' }
    }

    mockState.exportHandler = async cfg => {
      const sources = cfg.roots[0]!.requiredSources
      assert.equal(sources.length, 2)
      return new Map([['.', lcovForSources(sources)]])
    }

    await runLlvmCoverageSmoke()
    assert.equal(
      path.basename(seenExe),
      platform === 'win32' ? 'coverage-fixture.exe' : 'coverage-fixture',
    )
  }
})

test('runLlvmCoverageSmoke reports SDK, CMake, execution, and coverage verification errors', async t => {
  const { sdkDir } = setupSmokeRepo(t, {
    moduleLocation: 'consumer',
    platform: 'darwin',
  })

  // 1. xcrun fails with stdout only
  mockState.runnerHandler = async () => ({
    exitCode: 1,
    stdout: 'xcrun failed stdout',
    stderr: '',
  })
  await assert.rejects(() => runLlvmCoverageSmoke(), {
    message: /LLVM smoke SDK discovery failed: xcrun failed stdout/,
  })

  // 2. xcrun returns non-existent SDK path
  mockState.runnerHandler = async () => ({
    exitCode: 0,
    stdout: '/nonexistent/sdk/path',
    stderr: '',
  })
  await assert.rejects(() => runLlvmCoverageSmoke(), {
    message: /SDK discovery returned no existing absolute SDK path/,
  })

  // 3. CMake configure times out
  mockState.runnerHandler = async cmd =>
    cmd === 'xcrun'
      ? { exitCode: 0, stdout: sdkDir, stderr: '' }
      : { exitCode: 0, timedOut: true, stdout: '', stderr: 'cmake timeout' }
  await assert.rejects(() => runLlvmCoverageSmoke(), {
    message: /LLVM smoke CMake configuration failed: cmake timeout/,
  })

  // 4. CMake build fails
  mockState.runnerHandler = async (cmd, args) => {
    if (cmd === 'xcrun') {
      return { exitCode: 0, stdout: sdkDir, stderr: '' }
    }
    if (cmd === 'cmake' && args[0] === '-S') {
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    return { exitCode: 2, stdout: '', stderr: 'build err' }
  }
  await assert.rejects(() => runLlvmCoverageSmoke(), {
    message: /LLVM smoke CMake build failed: build err/,
  })

  // 5. Execution fails
  mockState.runnerHandler = async (cmd, args, cfg) => {
    if (cmd === 'xcrun') {
      return { exitCode: 0, stdout: sdkDir, stderr: '' }
    }
    if (cmd === 'cmake' && args[0] === '-S') {
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    if (cmd === 'cmake' && args[0] === '--build') {
      const exe = path.join(cfg.cwd, 'build', 'coverage-fixture')
      mkdirSync(path.dirname(exe), { recursive: true })
      writeFileSync(exe, 'binary', 'utf8')
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    return { exitCode: 1, stdout: 'exec out', stderr: '' }
  }
  await assert.rejects(() => runLlvmCoverageSmoke(), {
    message: /LLVM smoke execution failed: exec out/,
  })

  // 6. Exported LCOV missing root or uncovered lines
  mockState.runnerHandler = async (cmd, args, cfg) => {
    if (cmd === 'xcrun') {
      return { exitCode: 0, stdout: sdkDir, stderr: '' }
    }
    if (cmd === 'cmake' && args[0] === '-S') {
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    if (cmd === 'cmake' && args[0] === '--build') {
      const exe = path.join(cfg.cwd, 'build', 'coverage-fixture')
      mkdirSync(path.dirname(exe), { recursive: true })
      writeFileSync(exe, 'binary', 'utf8')
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    writeFileSync(
      path.join(cfg.cwd, 'profiles', 'run.profraw'),
      'profraw',
      'utf8',
    )
    return { exitCode: 0, stdout: '', stderr: '' }
  }
  mockState.exportHandler = async () => new Map()
  await assert.rejects(() => runLlvmCoverageSmoke(), {
    message: /LLVM smoke coverage did not record its executed line/,
  })

  mockState.exportHandler = async cfg =>
    new Map([['.', lcovForSources(cfg.roots[0]!.requiredSources, 0, 1)]])
  await assert.rejects(() => runLlvmCoverageSmoke(), {
    message: /LLVM smoke coverage did not record its executed line/,
  })
})
