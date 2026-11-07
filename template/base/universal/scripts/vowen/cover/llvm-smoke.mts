import { isWin32 } from '@fleet/lib-stable/constants/platform'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { defaultLaneCommandRunner } from './native-lanes.mts'
import { ensureLlvmCoverageTools } from './llvm-toolchain.mts'
import type { LlvmCoverageTools } from './llvm-toolchain.mts'
import { exportLlvmCoverage } from './llvm-report.mts'
import { createLlvmCoverageManifest } from './llvm-manifest.mts'
import { parseLcov } from './runner.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import type { LaneCommandResult } from './lane-contract.mts'

function requireSmokeCommand(result: LaneCommandResult, phase: string): void {
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(
      `LLVM smoke ${phase} failed: ${result.stderr || result.stdout}. Verify the host SDK and pinned toolchain before adopting coverage.`,
    )
  }
}

async function configureLlvmSmoke(config: {
  tools: LlvmCoverageTools
  scratch: string
  profile: string
  sources: readonly string[]
}): Promise<string> {
  const { tools, scratch, profile, sources } = config
  const relativeModule = 'scripts/vowen/cover/llvm-coverage.cmake'
  const producerModule = path.join(
    REPO_ROOT,
    'template/base/conditional/cpp',
    relativeModule,
  )
  const module = existsSync(producerModule)
    ? producerModule
    : path.join(REPO_ROOT, relativeModule)
  if (!existsSync(module)) {
    throw new Error(
      `LLVM coverage CMake module is missing at ${module}. Hydrate the conditional C++ coverage tooling before running this smoke test.`,
    )
  }
  const objective = process.platform === 'darwin'
  writeFileSync(
    path.join(scratch, 'CMakeLists.txt'),
    [
      'cmake_minimum_required(VERSION 3.20)',
      `project(keel_llvm_smoke LANGUAGES C CXX${objective ? ' OBJCXX' : ''})`,
      `include([==[${normalizePath(module)}]==])`,
      `add_executable(coverage-fixture ${sources.map(source => path.basename(source)).join(' ')})`,
      'keel_enable_llvm_coverage(coverage-fixture)',
      '',
    ].join('\n'),
  )
  const buildDirectory = path.join(scratch, 'build')
  const args = [
    '-S',
    scratch,
    '-B',
    buildDirectory,
    '-G',
    'Ninja',
    '-DCMAKE_BUILD_TYPE=Debug',
    `-DCMAKE_C_COMPILER=${tools.clang}`,
    `-DCMAKE_CXX_COMPILER=${tools.clangxx}`,
    `-DKEEL_LLVM_COVERAGE_VERSION=${tools.version}`,
    `-DKEEL_LLVM_COVERAGE_PROFILE=${profile}`,
  ]
  if (objective) {
    const sdk = await defaultLaneCommandRunner(
      'xcrun',
      ['--sdk', 'macosx', '--show-sdk-path'],
      { cwd: scratch, timeoutMs: 10_000 },
    )
    requireSmokeCommand(sdk, 'SDK discovery')
    const sdkPath = sdk.stdout.trim()
    if (!path.isAbsolute(sdkPath) || !existsSync(sdkPath)) {
      throw new Error(
        'LLVM smoke SDK discovery returned no existing absolute SDK path. Select an installed macOS SDK before configuring CMake.',
      )
    }
    args.push(
      `-DCMAKE_OBJCXX_COMPILER=${tools.clangxx}`,
      `-DCMAKE_OSX_SYSROOT=${sdkPath}`,
    )
  }
  const configured = await defaultLaneCommandRunner('cmake', args, {
    cwd: scratch,
    timeoutMs: 120_000,
  })
  requireSmokeCommand(configured, 'CMake configuration')
  const built = await defaultLaneCommandRunner(
    'cmake',
    [
      '--build',
      buildDirectory,
      '--target',
      'coverage-fixture',
      '--config',
      'Debug',
    ],
    { cwd: scratch, timeoutMs: 120_000 },
  )
  requireSmokeCommand(built, 'CMake build')
  return path.join(
    buildDirectory,
    isWin32() ? 'coverage-fixture.exe' : 'coverage-fixture',
  )
}

export async function runLlvmCoverageSmoke(): Promise<void> {
  const tools = await ensureLlvmCoverageTools(REPO_ROOT)
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'keel-llvm-smoke-'))
  try {
    const source = path.join(scratch, 'coverage-fixture.cc')
    const cSource = path.join(scratch, 'coverage-c.c')
    const objcSource = path.join(scratch, 'coverage-objc.mm')
    const profileDirectory = path.join(scratch, 'profiles')
    mkdirSync(profileDirectory)
    const profile = path.join(profileDirectory, '%m-%p.profraw')
    const objective = process.platform === 'darwin'
    writeFileSync(cSource, 'int coverage_c(void) { return 1; }\n')
    writeFileSync(
      source,
      `extern "C" int coverage_c(void);\n${objective ? 'int coverage_objc();\n' : ''}int main() { return coverage_c() ${objective ? '+ coverage_objc() - 2' : '- 1'}; }\n`,
    )
    const sources = [cSource, source]
    if (objective) {
      writeFileSync(objcSource, 'int coverage_objc() { return 1; }\n')
      sources.push(objcSource)
    }
    const executable = await configureLlvmSmoke({
      tools,
      scratch,
      profile,
      sources,
    })
    const manifest = createLlvmCoverageManifest({
      toolchainVersion: tools.version,
      profileDirectory,
      objects: [executable],
      sources,
    })
    const executed = await defaultLaneCommandRunner(executable, [], {
      cwd: scratch,
      env: { ...process.env, LLVM_PROFILE_FILE: profile },
      timeoutMs: 10_000,
    })
    if (executed.exitCode !== 0 || executed.timedOut) {
      throw new Error(
        `LLVM smoke execution failed: ${executed.stderr || executed.stdout}. Verify the host runtime before adopting coverage.`,
      )
    }
    const reports = await exportLlvmCoverage({
      tools,
      manifest,
      repoRoot: scratch,
      profiles: readdirSync(profileDirectory)
        .filter(file => file.endsWith('.profraw'))
        .map(file => path.join(profileDirectory, file)),
      objects: [executable],
      mergedProfile: path.join(scratch, 'merged.profdata'),
      roots: [{ root: '.', requiredSources: sources }],
    })
    const files = parseLcov(reports.get('.') ?? '', scratch)
    if (
      files.length !== sources.length ||
      files.some(file => file.linesHit !== 1 || file.linesTotal !== 1)
    ) {
      throw new Error(
        'LLVM smoke coverage did not record its executed line. Inspect instrumentation before adopting coverage.',
      )
    }
    getScriptLogger().success(
      `LLVM ${tools.version} smoke passed: compile, execute, profile merge, and coverage export`,
    )
  } finally {
    safeDeleteSync(scratch, { recursive: true })
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'provisions pinned LLVM and verifies an instrumented native coverage fixture',
  help: 'Usage: pnpm run cover:llvm-smoke',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  void runMain(runLlvmCoverageSmoke, SCRIPT_META)
}
