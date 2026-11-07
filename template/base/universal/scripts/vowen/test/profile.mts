import { getScriptArgs, scriptStdio } from '../process/script-output.mts'
import { hasRuntimeProfiling } from './runtime/profiling.mts'
import {
  closeSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { performance } from 'node:perf_hooks'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import {
  getEnvValue,
  safeProcessEnv,
} from '@fleet/lib-stable/env/rewire'
import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { getScriptLogger } from '../process/script-output.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { gitSync } from '../git/exec.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { installChildTeardown } from '../process/lifecycle.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import {
  readTestCpuProfile,
  summarizeTestProfileTiming,
} from './profile-report.mts'
import type { TestCpuProfile, TestProfileTiming } from './profile-report.mts'
import { TEST_PROFILE_PRELOAD_URL } from './profile-preload.mts'

const logger = getScriptLogger()

export interface TestProfileOptions {
  command: string[]
  cwd: string
  outputDir?: string | undefined
  measure?: boolean | undefined
  runs: number
  timingOnly: boolean
  vitestWorkers: boolean
}

export interface TestProfileRun {
  directory: string
  logPath: string
  executedCommand: string[]
  profilingArguments: string[]
  profilingNodeOptions: string[]
  profilingPreload: string | undefined
  elapsedMs: number
  childExitCode: number | undefined
  childSignal: NodeJS.Signals | undefined
  exitCode: number
  profiles: TestCpuProfile[]
  workerProfiles: number
  vitestWorkerProfiles: number
  diagnostics: string[]
}

export interface TestProfileReport {
  version: 2
  diagnostic: true
  gateEvidence: false
  timingScope: 'command-wall-time'
  profilingEnabled: boolean
  cwd: string
  revision: string | undefined
  worktreeDirty: boolean | undefined
  sourceStateBefore: TestProfileSourceState
  sourceStateAfter: TestProfileSourceState
  requestedCommand: string[]
  requestedRuns: number
  mode: 'profile' | 'timing'
  runtime: {
    executable: string
    node: string
    v8: string
    platform: string
    arch: string
  }
  directory: string
  reportPath: string
  runs: TestProfileRun[]
  timing: TestProfileTiming
  exitCode: number
}

export interface TestProfileSourceState {
  revision: string | undefined
  digest: string | undefined
  complete: boolean
}

function testProfileSourceState(state: {
  revision: string | undefined
  worktreeDirty: boolean | undefined
}): TestProfileSourceState {
  const complete = Boolean(state.revision && state.worktreeDirty === false)
  return {
    revision: state.revision,
    digest: complete ? state.revision : undefined,
    complete,
  }
}

function profileInputError(saw: string): Error {
  return new Error(
    'Invalid test profiling request.\n' +
      `Where: scripts/vowen/test/profile.mts. Saw: ${saw}.\n` +
      'Fix: pass --command as a nonempty JSON string array, a positive --runs value, and use --vitest-workers only when profiling Vitest.',
  )
}

export function parseTestProfileArgs(
  argv: string[],
  defaultCwd: string,
): TestProfileOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      command: { type: 'string' },
      cwd: { type: 'string' },
      'output-dir': { type: 'string' },
      measure: { type: 'boolean', default: false },
      runs: { type: 'string', default: '1' },
      'timing-only': { type: 'boolean', default: false },
      'vitest-workers': { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  })
  let command: unknown
  try {
    command = JSON.parse(values.command ?? '')
  } catch {
    throw profileInputError('missing or malformed --command JSON')
  }
  const runs = Number(values.runs)
  if (
    !Array.isArray(command) ||
    command.length === 0 ||
    command.some(arg => typeof arg !== 'string' || arg.includes('\0')) ||
    !command[0]?.trim() ||
    !/^[1-9]\d*$/u.test(values.runs!) ||
    !Number.isSafeInteger(runs) ||
    (values['timing-only'] && values['vitest-workers'])
  ) {
    throw profileInputError(
      'invalid argv, run count, or timing-only worker flags',
    )
  }
  return {
    command,
    cwd: normalizePath(path.resolve(defaultCwd, values.cwd ?? '.')),
    outputDir: values['output-dir']
      ? normalizePath(path.resolve(defaultCwd, values['output-dir']))
      : undefined,
    measure: values.measure,
    runs,
    timingOnly: values['timing-only'],
    vitestWorkers: values['vitest-workers'],
  }
}

function testProfileGitState(cwd: string): {
  revision: string | undefined
  worktreeDirty: boolean | undefined
} {
  try {
    const result = gitSync(['status', '--porcelain=v2', '--branch'], { cwd })
    if (result.status === 0) {
      const lines = String(result.stdout).split(/\r?\n/)
      const oid = lines
        .find(line => line.startsWith('# branch.oid '))
        ?.slice(13)
      return {
        revision: oid && /^[a-f\d]{40,64}$/u.test(oid) ? oid : undefined,
        worktreeDirty: lines.some(
          line => line.length > 0 && !line.startsWith('#'),
        ),
      }
    }
  } catch {}
  return { revision: undefined, worktreeDirty: undefined }
}

async function executeTestProfileRun(
  options: TestProfileOptions,
  directory: string,
  inheritedEnv: NodeJS.ProcessEnv,
): Promise<TestProfileRun> {
  const profilingPreload = options.vitestWorkers
    ? path.join(directory, 'profile-preload.mts')
    : undefined
  if (profilingPreload) {
    copyFileSync(new URL(TEST_PROFILE_PRELOAD_URL), profilingPreload)
  }
  const profilingNodeOptions = options.timingOnly
    ? []
    : ['--cpu-prof', `--cpu-prof-dir=${JSON.stringify(directory)}`]
  if (profilingPreload) {
    const preloadUrl = pathToFileURL(profilingPreload)
    preloadUrl.searchParams.set('profileWorkers', 'true')
    profilingNodeOptions.push(`--import=${JSON.stringify(preloadUrl.href)}`)
  }
  const executedCommand = [...options.command]
  if (executedCommand[0] === 'node') {
    executedCommand[0] = process.execPath
  }
  const env = { ...inheritedEnv }
  if (profilingNodeOptions.length > 0) {
    env['NODE_OPTIONS'] = [env['NODE_OPTIONS'], ...profilingNodeOptions]
      .filter(Boolean)
      .join(' ')
  }
  const result: TestProfileRun = {
    directory,
    logPath: path.join(directory, 'run.log'),
    executedCommand,
    profilingArguments: [],
    profilingNodeOptions,
    profilingPreload,
    elapsedMs: 0,
    childExitCode: undefined,
    childSignal: undefined,
    exitCode: 1,
    profiles: [],
    workerProfiles: 0,
    vitestWorkerProfiles: 0,
    diagnostics: [],
  }
  const logFd = openSync(result.logPath, 'wx')
  const start = performance.now()
  try {
    const child = await spawn(executedCommand[0]!, executedCommand.slice(1), {
      cwd: options.cwd,
      env,
      stdio: scriptStdio(['inherit', logFd, logFd]),
      throws: false,
    })
    result.childExitCode = child.signal ? undefined : child.code
    result.childSignal = child.signal ?? undefined
    result.exitCode = child.signal
      ? 128 + (os.constants.signals[child.signal] ?? 1)
      : child.code
  } catch (error) {
    result.diagnostics.push(errorMessage(error))
  } finally {
    closeSync(logFd)
  }
  result.elapsedMs = performance.now() - start
  collectTestProfileOutput(result, options)
  return result
}

function collectTestProfileOutput(
  result: TestProfileRun,
  options: TestProfileOptions,
): void {
  if (!options.timingOnly) {
    const files = readdirSync(result.directory)
      .filter(file => file.endsWith('.cpuprofile'))
      .toSorted()
    for (let index = 0, { length } = files; index < length; index += 1) {
      const file = files[index]!
      try {
        result.profiles.push(
          readTestCpuProfile(path.join(result.directory, file)),
        )
      } catch (error) {
        result.diagnostics.push(errorMessage(error))
      }
    }
    result.workerProfiles = result.profiles.filter(
      profile => profile.workerEvidence,
    ).length
    result.vitestWorkerProfiles = result.profiles.filter(
      profile => profile.vitestWorkerEvidence,
    ).length
    if (result.profiles.length === 0) {
      result.diagnostics.push(
        'No valid CPU profiles were captured. Check Node profiling support and whether the command forwards NODE_OPTIONS.',
      )
    }
    if (options.vitestWorkers && result.vitestWorkerProfiles === 0) {
      result.diagnostics.push(
        'No Vitest worker profile evidence was captured. Check inherited NODE_OPTIONS, profiler preload execution, and every selected Vitest project.',
      )
    }
    if (result.diagnostics.length > 0 && result.exitCode === 0) {
      result.exitCode = 1
    }
  }
}

export async function runTestProfile(
  options: TestProfileOptions,
): Promise<TestProfileReport> {
  const inheritedEnv = {
    ...safeProcessEnv(),
    KEEL_TEST_MEASURE: options.measure ? '1' : undefined,
    NODE_OPTIONS: getEnvValue('NODE_OPTIONS'),
  }
  const profilingInputs = [
    ...options.command,
    ...process.execArgv,
    inheritedEnv['NODE_OPTIONS'] ?? '',
  ]
  const profilingEnabled =
    !options.timingOnly || hasRuntimeProfiling(profilingInputs)
  if (profilingInputs.some(arg => arg.includes('--cpu-prof'))) {
    throw profileInputError(
      'existing CPU profiling flags conflict with owned profile output or timing-only measurement',
    )
  }
  if (
    !options.timingOnly &&
    (!process.allowedNodeEnvironmentFlags.has('--cpu-prof') ||
      !process.allowedNodeEnvironmentFlags.has('--cpu-prof-dir'))
  ) {
    throw profileInputError(
      'the installed Node version cannot profile through NODE_OPTIONS',
    )
  }
  const gitState = testProfileGitState(options.cwd)
  const outputParent = options.outputDir ?? os.tmpdir()
  mkdirSync(outputParent, { recursive: true })
  const directory = normalizePath(
    mkdtempSync(path.join(outputParent, 'test-profile-')),
  )
  const report: TestProfileReport = {
    version: 2,
    diagnostic: true,
    gateEvidence: false,
    timingScope: 'command-wall-time',
    profilingEnabled,
    cwd: options.cwd,
    ...gitState,
    sourceStateBefore: testProfileSourceState(gitState),
    sourceStateAfter: {
      revision: undefined,
      digest: undefined,
      complete: false,
    },
    requestedCommand: [...options.command],
    requestedRuns: options.runs,
    mode: options.timingOnly ? 'timing' : 'profile',
    runtime: {
      executable: process.execPath,
      node: process.version,
      v8: process.versions.v8,
      platform: process.platform,
      arch: process.arch,
    },
    directory,
    reportPath: path.join(directory, 'report.json'),
    runs: [],
    timing: { minMs: 0, medianMs: 0, maxMs: 0, standardDeviationSamples: 0 },
    exitCode: 0,
  }
  for (let index = 0; index < options.runs; index += 1) {
    const runDirectory = path.join(directory, `run-${index + 1}`)
    mkdirSync(runDirectory)
    const result = await executeTestProfileRun(
      options,
      runDirectory,
      inheritedEnv,
    )
    report.runs.push(result)
    report.exitCode = result.exitCode
    if (result.exitCode !== 0) {
      break
    }
  }
  report.sourceStateAfter = testProfileSourceState(
    testProfileGitState(options.cwd),
  )
  report.timing = summarizeTestProfileTiming(report.runs, {
    profilingEnabled,
  })
  writeFileSync(
    report.reportPath,
    stringifyWithFormatting({ ...report }, getDefaultFormatting()),
  )
  return report
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'profile an existing Node test command and report diagnostic timing and sampled hotspots',
  help: `Usage: pnpm run test:profile --command='["node","scripts/vowen/test.mts","--lane","fast"]' [options]
  --command <JSON>       executable and arguments as a JSON string array
  --cwd <directory>      command working directory (default: caller directory)
  --output-dir <parent>  create a private report directory here (default: os.tmpdir())
  --measure              lift the lane deadline to the hard cap for a complete measured run
  --runs <count>         sequential runs, stopping at the first failure (default: 1)
  --timing-only          run the unchanged command without CPU profiling
  --vitest-workers      preload CPU flags into Vitest worker startup options
No bare -- separator is needed. Lane, coverage, isolation, and deadlines belong to the supplied command.
Reports are diagnostic and never establish a passing budget gate.`,
  json: 'result',
}

export async function main(): Promise<number> {
  const options = parseTestProfileArgs(getScriptArgs(), process.cwd())
  installChildTeardown()
  const report = await runTestProfile(options)
  logger.log(`Test performance report: ${report.reportPath}`)
  for (const [index, run] of report.runs.entries()) {
    logger.log(
      `Run ${index + 1}: ${run.elapsedMs.toFixed(1)}ms diagnostic elapsed, exit ${run.exitCode}, ${run.profiles.length} profiles, ${run.workerProfiles} workers, ${run.vitestWorkerProfiles} with Vitest worker evidence.`,
    )
    logger.log(`  Test output: ${run.logPath}`)
    for (const profile of run.profiles) {
      logger.log(`  ${path.basename(profile.file)}`)
      if (profile.negativeDeltaCount > 0) {
        logger.log(
          `    Reordered ${profile.reorderedSampleCount} samples with ${profile.negativeDeltaCount} negative time deltas. Raw profiles are unchanged.`,
        )
      }
      const hotspots = profile.hotspots.slice(0, 5)
      for (
        let hotspotIndex = 0, { length } = hotspots;
        hotspotIndex < length;
        hotspotIndex += 1
      ) {
        const hotspot = hotspots[hotspotIndex]!
        logger.log(
          `    ${hotspot.sampledMs.toFixed(1)}ms sampled: ${hotspot.functionName} ${hotspot.url}:${hotspot.line}`,
        )
      }
    }
    for (const diagnostic of run.diagnostics) {
      logger.error(diagnostic)
    }
  }
  return report.exitCode
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
