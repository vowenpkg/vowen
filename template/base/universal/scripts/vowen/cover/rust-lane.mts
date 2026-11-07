/*
 * Instrumented Rust coverage: prepare binaries with `cargo test` --no-run under the
 * cargo-llvm-cov environment, execute them against repository speed budgets,
 * then export profiles. Unit targets are fast; integration targets are slow.
 * Missing tools, empty test executors, and missing per-root coverage fail.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import {
  describeLaneMeasuredNothing,
  lineCoverageForRoot,
  lineCoverageFromLcov,
  readRepoCapabilities,
} from './lane-contract.mts'
import { jsonLines, NativePhases, parseCoverageEnv } from './native-phases.mts'
import { expandLanePaths } from './lane-paths.mts'
import { parseLcov } from './runner.mts'
import type { CoverageLane, LaneResult } from './lane-contract.mts'
import { errorMessage } from '@fleet/lib-stable/errors/message'

// Derived structurally from the pinned contract rather than re-declared here,
// so this lane can never drift from the shape ./lane-contract.mts defines.
type RustLaneRepoConfig = Parameters<CoverageLane['appliesTo']>[0]
type RustLaneContext = Parameters<CoverageLane['run']>[0]

/**
 * The child env for a `cargo llvm-cov` spawn, with rustup's shim directory
 * ahead of everything else on PATH.
 *
 * `rust-toolchain.toml` only takes effect through the rustup SHIMS. A native
 * package manager that installs its own `rustc` earlier on PATH silently wins,
 * so the repo compiles under whatever that toolchain is while `cargo llvm-cov`
 * resolves `llvm-profdata` from the rustup toolchain it believes is active.
 * The two then disagree about the raw profile format and the merge fails with
 * `no profile can be merged`, which surfaces as the lane collecting nothing —
 * a message that points at the repo and not at the PATH.
 *
 * Measured on one machine: a Homebrew rust 1.95.0 (LLVM 22, raw profile v10)
 * shadowed the shim while the pinned nightly's `llvm-profdata` (LLVM 23)
 * demanded v11. Every profraw was rejected. Prepending the shim dir made the
 * same command emit a 51 KB lcov.
 *
 * Prepending rather than detecting-and-failing, per `code-first-then-ai`: the
 * deterministic fix costs one env entry and needs nothing from the operator.
 * When rustup is not installed the directory simply does not exist and the
 * PATH is returned untouched, so a CI image carrying only a system toolchain
 * is unaffected.
 */
export function rustupFirstEnv(
  baseEnv: NodeJS.ProcessEnv,
  homeDir: string = os.homedir(),
): NodeJS.ProcessEnv {
  const shimDir = path.join(homeDir, '.cargo', 'bin')
  if (!existsSync(shimDir)) {
    return baseEnv
  }
  // Windows spells it `Path`; read whichever key this env actually carries so
  // the prepend lands on the variable the child will consult.
  const pathKey =
    Object.keys(baseEnv).find(k => k.toLowerCase() === 'path') ?? 'PATH'
  const current = baseEnv[pathKey] ?? ''
  if (current.split(path.delimiter).includes(shimDir)) {
    // Already present, but possibly behind a shadowing entry. Move it to the
    // front rather than adding a duplicate.
    const rest = current
      .split(path.delimiter)
      .filter(entry => entry !== shimDir)
    return { ...baseEnv, [pathKey]: [shimDir, ...rest].join(path.delimiter) }
  }
  return {
    ...baseEnv,
    [pathKey]: current ? `${shimDir}${path.delimiter}${current}` : shimDir,
  }
}

/**
 * Which repo-relative paths declare the `cargo` capability, or `undefined` when
 * the repo declares none at all. An empty array is left to pass through — the
 * lane REGISTRY (./lanes.mts) is what filters an empty-paths lane out of
 * `resolveActiveLanes`, not this helper.
 */
export function appliesTo(
  repoConfig: RustLaneRepoConfig,
): string[] | undefined {
  return readRepoCapabilities(repoConfig).cargo ?? undefined
}
async function runPerPath(
  ctx: RustLaneContext,
  phases: NativePhases,
): Promise<{
  exitCode: number
  lcovChunks: string[]
  sawAnyLcov: boolean
}> {
  mkdirSync(ctx.scratchDir, { recursive: true })
  const entries = expandLanePaths(ctx.repoRoot, ctx.paths)
  let exitCode = entries.length ? 0 : 1
  const lcovChunks: string[] = []
  for (const [i, entry] of entries.entries()) {
    if (!canPrepareRust(ctx, phases)) {
      exitCode ||= 124
      break
    }
    const cwd = path.join(ctx.repoRoot, entry)
    const outPath = path.join(ctx.scratchDir, 'rust-' + i + '.lcov')
    try {
      const { env, artifacts } = await prepareRust(ctx, phases, cwd, i)
      const selected = artifacts.filter(
        a =>
          !ctx.speedLane ||
          (a.target.kind.includes('test') ? 'slow' : 'fast') === ctx.speedLane,
      )
      if (!artifacts.length) {
        throw new Error('No instrumented Rust test executors discovered')
      }
      if (!selected.length) {
        continue
      }
      const beforeTests = phases.snapshotTests()
      const beforeExecutors = phases.executedCount()
      for (
        let selectedIndex = 0, { length } = selected;
        selectedIndex < length;
        selectedIndex += 1
      ) {
        const artifact = selected[selectedIndex]!
        const speed = artifact.target.kind.includes('test') ? 'slow' : 'fast'
        const result = await phases.run(
          speed,
          artifact.executable,
          [],
          artifact.manifest_path ? path.dirname(artifact.manifest_path) : cwd,
          env,
        )
        exitCode ||= result.exitCode
      }
      const rootTestExit = phases.requireTestsSince(
        beforeTests,
        selected.map(artifact =>
          artifact.target.kind.includes('test') ? 'slow' : 'fast',
        ),
      )
      exitCode ||= rootTestExit
      // Conversion runs after a failing executor too, preserving available evidence.
      const evidence = await collectRustRoot(
        ctx,
        phases,
        cwd,
        env,
        outPath,
        entry,
        beforeExecutors,
      )
      exitCode ||= evidence.exitCode
      lcovChunks.push(evidence.lcov)
    } catch (error) {
      ctx.logger.error(errorMessage(error))
      phases.timing.roots.push({ root: entry, total: 0, report: outPath })
      exitCode ||= 1
    }
  }
  return { exitCode, lcovChunks, sawAnyLcov: lcovChunks.some(Boolean) }
}

export async function run(ctx: RustLaneContext): Promise<LaneResult> {
  const phases = new NativePhases(ctx)
  const result = await runPerPath(ctx, phases)
  mkdirSync(ctx.detailDir, { recursive: true })
  const detailPath = path.join(ctx.detailDir, 'rust.lcov')
  const combined = result.lcovChunks.join('\n')
  writeFileSync(detailPath, combined, 'utf8')
  const summary = lineCoverageFromLcov(parseLcov(combined, ctx.repoRoot))
  const notApplicable =
    ctx.speedLane !== undefined &&
    phases.timing.executions.length === 0 &&
    result.exitCode === 0
  return {
    capability: 'cargo',
    detailPath,
    exitCode: result.exitCode || (!summary.total && !notApplicable ? 1 : 0),
    laneId: 'rust',
    measured: summary.total > 0,
    summary,
    timing: phases.timing,
    skippedReason: notApplicable
      ? 'No Rust executors in the selected speed lane'
      : summary.total
        ? undefined
        : 'Rust coverage evidence unavailable',
  }
}
export const rustLane: CoverageLane = {
  appliesTo,
  capability: 'cargo',
  id: 'rust',
  run,
}

function canPrepareRust(ctx: RustLaneContext, phases: NativePhases): boolean {
  // Without a speed filter, preserve slow executors even when fast is spent.
  // Rust has no mid executors, but discovery still establishes applicability.
  return (
    ctx.speedLane === 'mid' ||
    phases.requireExecutionBudget(
      ctx.speedLane ? [ctx.speedLane] : ['fast', 'slow'],
    )
  )
}

async function prepareRust(
  ctx: RustLaneContext,
  phases: NativePhases,
  cwd: string,
  index: number,
) {
  const baseEnv = {
    ...rustupFirstEnv(process.env),
    CARGO_TARGET_DIR: path.join(ctx.scratchDir, 'rust-target-' + index),
  }
  const shown = await phases.run(
    'prepare',
    'cargo',
    ['llvm-cov', 'show-env'],
    cwd,
    baseEnv,
  )
  if (shown.exitCode) {
    throw new Error(shown.stderr || 'cargo llvm-cov is required')
  }
  const env = { ...baseEnv, ...parseCoverageEnv(shown.stdout) }
  const clean = await phases.run(
    'prepare',
    'cargo',
    ['llvm-cov', 'clean', '--workspace'],
    cwd,
    env,
  )
  if (clean.exitCode) {
    throw new Error(clean.stderr || 'Coverage preparation failed')
  }
  const built = await phases.run(
    'prepare',
    'cargo',
    ['test', '--workspace', '--no-run', '--message-format=json'],
    cwd,
    env,
  )
  if (built.exitCode) {
    throw new Error(built.stderr || 'Instrumented compilation failed')
  }
  const artifacts = jsonLines(built.stdout).filter(
    (
      row,
    ): row is {
      reason: string
      executable: string
      profile: { test: boolean }
      target: { kind: string[] }
      manifest_path?: string | undefined
    } => {
      if (!row || typeof row !== 'object') {
        return false
      }
      const artifact = row as {
        reason?: string | undefined
        executable?: unknown | undefined
        profile?: { test?: boolean | undefined } | undefined
      }
      return (
        artifact.reason === 'compiler-artifact' &&
        typeof artifact.executable === 'string' &&
        artifact.profile?.test === true
      )
    },
  )

  return { __proto__: null, env, artifacts }
}

async function collectRustRoot(
  ctx: RustLaneContext,
  phases: NativePhases,
  cwd: string,
  env: NodeJS.ProcessEnv,
  outPath: string,
  entry: string,
  beforeExecutors: number,
) {
  // Budget refusals produce no profiles. Keep their failure without launching
  // a converter that can only report misleading missing evidence.
  if (phases.executedCount() === beforeExecutors) {
    phases.timing.roots.push({ root: entry, total: 0, report: outPath })
    return { __proto__: null, exitCode: 0, lcov: '' }
  }
  writeFileSync(outPath, '', 'utf8')
  const reported = await phases.run(
    'report',
    'cargo',
    ['llvm-cov', 'report', '--lcov', '--output-path', outPath],
    cwd,
    env,
  )
  let rootExitCode = reported.exitCode
  const lcov = existsSync(outPath) ? readFileSync(outPath, 'utf8') : ''
  const total = lineCoverageForRoot(lcov, ctx.repoRoot, entry).total
  mkdirSync(ctx.detailDir, { recursive: true })
  const persistentPath = path.join(ctx.detailDir, path.basename(outPath))
  writeFileSync(persistentPath, lcov, 'utf8')
  phases.timing.roots.push({ root: entry, total, report: persistentPath })
  if (!total) {
    ctx.logger.error(
      describeLaneMeasuredNothing(
        'rust',
        outPath,
        lcov ? 'no-lines' : 'missing',
      ),
    )
    rootExitCode ||= 1
  }

  return { __proto__: null, exitCode: rootExitCode, lcov }
}
