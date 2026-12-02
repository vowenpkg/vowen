import process from 'node:process'
/*
 * Instrumented Go coverage: compile each test binary separately, execute without
 * the Go test result cache, and merge unique statement blocks across binaries.
 * Preparation is separate from the shared repository unit deadline.
 * Every declared package must appear in the coverage denominator.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { NativePhases } from './native-phases.mts'

import { readRepoCapabilities } from './lane-contract.mts'
import { expandLanePaths } from './lane-paths.mts'
import type {
  CoverageLane,
  LaneResult,
  LineCoverage,
} from './lane-contract.mts'
import { errorMessage } from '../setup/lib/error-message.mts'

type GoLaneRepoConfig = Parameters<CoverageLane['appliesTo']>[0]
type GoLaneContext = Parameters<CoverageLane['run']>[0]

/**
 * Which repo-relative paths declare the `go` capability, or `undefined` when
 * the repo declares none. An empty array passes through — the registry, not
 * this helper, filters a declared-nothing capability out of the active set.
 */
export function appliesTo(repoConfig: GoLaneRepoConfig): string[] | undefined {
  return readRepoCapabilities(repoConfig).go ?? undefined
}

function parseGoCoverageBlock(line: string, row: number) {
  // Capture the full filename, start/end line.column coordinates, NumStmt, and hit count.
  const match = /^(.+):(\d+)\.(\d+),(\d+)\.(\d+) (\d+) (\d+)$/.exec(line)
  if (!match) {
    throw new Error(
      `Invalid Go coverage row ${row}: expected a filename, block coordinates, statement count and hit count. Regenerate the complete profile.`,
    )
  }
  const {
    0: startLine,
    1: startCol,
    2: endLine,
    3: endCol,
    4: statements,
    5: hits,
  } = match.slice(2).map(Number)
  if (
    ![startLine, startCol, endLine, endCol, statements, hits].every(
      Number.isSafeInteger,
    ) ||
    startLine! < 1 ||
    startCol! < 1 ||
    endLine! < startLine! ||
    endCol! < 1 ||
    (endLine === startLine && endCol! < startCol!)
  ) {
    throw new Error(
      `Invalid Go coverage values at row ${row}: expected safe nonnegative counts and ordered source coordinates. Regenerate the profile.`,
    )
  }
  return {
    __proto__: null,
    key: `${match[1]}:${startLine}.${startCol},${endLine}.${endCol}`,
    statements: statements!,
    hits: hits!,
  }
}

export function coverageFromGoProfile(profileText: string): LineCoverage {
  let covered = 0
  let total = 0
  let mode: string | undefined
  const blocks = new Map<string, { statements: number; hits: number }>()
  const lines = profileText.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (line.trim().length === 0) {
      continue
    }
    const header = /^mode: (atomic|count|set)$/.exec(line)
    if (header) {
      if (mode !== undefined && mode !== header[1]) {
        throw new Error(
          `Conflicting Go coverage mode at row ${i + 1}: expected ${mode}. Regenerate profiles with one mode.`,
        )
      }
      mode = header[1]!
      continue
    }
    if (mode === undefined) {
      throw new Error(
        `Missing Go coverage header at row ${i + 1}: expected mode: set, count or atomic. Regenerate the profile.`,
      )
    }
    const block = parseGoCoverageBlock(line, i + 1)
    const previous = blocks.get(block.key)
    if (previous && previous.statements !== block.statements) {
      throw new Error(
        `Conflicting Go coverage statement count at row ${i + 1}: expected ${previous.statements}, saw ${block.statements}. Regenerate profiles from identical sources.`,
      )
    }
    blocks.set(block.key, {
      statements: block.statements,
      hits: Math.max(block.hits, previous?.hits ?? 0),
    })
  }
  for (const block of blocks.values()) {
    total += block.statements
    if (!Number.isSafeInteger(total)) {
      throw new Error(
        'Go coverage statement total exceeds the safe integer range. Split the measurement into independently validated roots.',
      )
    }
    if (block.hits > 0) {
      covered += block.statements
    }
  }
  return {
    covered,
    pct: total === 0 ? '0.00' : ((covered / total) * 100).toFixed(2),
    total,
  }
}
async function runPerPath(
  ctx: GoLaneContext,
  phases: NativePhases,
): Promise<{
  exitCode: number
  profileChunks: string[]
}> {
  mkdirSync(ctx.scratchDir, { recursive: true })
  const entries = expandLanePaths(ctx.repoRoot, ctx.paths)
  let exitCode = entries.length ? 0 : 1
  const profileChunks: string[] = []
  for (const [i, entry] of entries.entries()) {
    const cwd = path.join(ctx.repoRoot, entry)
    const rootChunks: string[] = []
    try {
      const listed = await phases.run(
        'prepare',
        'go',
        [
          'list',
          '-f',
          '{{.ImportPath}}\t{{.Dir}}\t{{len .TestGoFiles}}\t{{len .XTestGoFiles}}',
          './...',
        ],
        cwd,
      )
      if (listed.exitCode) {
        exitCode ||= listed.exitCode
        throw new Error(
          listed.stderr || 'Go package discovery failed; setup:go is required',
        )
      }
      const packages = parseGoPackages(listed.stdout)
      if (!packages.length) {
        throw new Error('No Go packages discovered')
      }
      if (ctx.speedLane && ctx.speedLane !== 'fast') {
        continue
      }
      for (const [j, pkg] of packages.entries()) {
        if (!pkg.tests) {
          continue
        }
        const result = await runGoPackage(ctx, phases, cwd, i, j, pkg)
        exitCode ||= result.exitCode
        rootChunks.push(result.profile)
      }
      const evidence = collectGoRoot(
        ctx,
        phases,
        entry,
        i,
        packages,
        rootChunks,
      )
      exitCode ||= evidence.exitCode
      profileChunks.push(evidence.combined)
    } catch (error) {
      ctx.logger.error(errorMessage(error))
      phases.timing.roots.push({ root: entry, total: 0, report: '' })
      exitCode ||= 1
    }
  }
  return { exitCode, profileChunks }
}

export async function run(ctx: GoLaneContext): Promise<LaneResult> {
  const phases = new NativePhases(ctx)
  const result = await runPerPath(ctx, phases)
  mkdirSync(ctx.detailDir, { recursive: true })
  const detailPath = path.join(ctx.detailDir, 'go.out')
  const combined = result.profileChunks.join('\n')
  writeFileSync(detailPath, combined, 'utf8')
  const summary = coverageFromGoProfile(combined)
  const notApplicable =
    ctx.speedLane !== undefined &&
    phases.timing.executions.length === 0 &&
    result.exitCode === 0
  return {
    capability: 'go',
    detailPath,
    exitCode: result.exitCode || (!summary.total && !notApplicable ? 1 : 0),
    laneId: 'go',
    measured: summary.total > 0,
    summary,
    timing: phases.timing,
    skippedReason: notApplicable
      ? 'No Go executors in the selected speed lane'
      : summary.total
        ? undefined
        : 'Go coverage evidence unavailable',
  }
}
export const goLane: CoverageLane = {
  appliesTo,
  capability: 'go',
  id: 'go',
  run,
}

function parseGoPackages(output: string) {
  const packages = output
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => {
      const { 0: name, 1: dir, 2: internal, 3: external } = line.split('\t')
      if (
        !name ||
        !dir ||
        !Number.isFinite(Number(internal)) ||
        !Number.isFinite(Number(external))
      ) {
        throw new Error('Invalid Go package discovery output')
      }
      return {
        __proto__: null,
        name,
        dir,
        tests: Number(internal) + Number(external),
      }
    })

  return packages
}

async function runGoPackage(
  ctx: GoLaneContext,
  phases: NativePhases,
  cwd: string,
  i: number,
  j: number,
  pkg: { name: string; dir: string },
) {
  const binary = path.join(
    ctx.scratchDir,
    'go-' +
      i +
      '-' +
      j +
      (process.platform === 'win32' ? '.test.exe' : '.test'),
  )
  const outPath = path.join(ctx.scratchDir, 'go-' + i + '-' + j + '.out')
  const built = await phases.run(
    'prepare',
    'go',
    [
      'test',
      '-c',
      '-covermode=atomic',
      '-coverpkg=./...',
      '-o',
      binary,
      pkg.name,
    ],
    cwd,
  )
  if (built.exitCode) {
    throw new Error(built.stderr || 'Instrumented Go compilation failed')
  }
  const result = await phases.run(
    'fast',
    binary,
    ['-test.v', '-test.coverprofile=' + outPath],
    pkg.dir,
  )
  let packageExitCode = result.exitCode
  const profile = existsSync(outPath) ? readFileSync(outPath, 'utf8') : ''
  if (
    !profile.startsWith('mode: atomic') ||
    !coverageFromGoProfile(profile).total
  ) {
    packageExitCode ||= 1
  }

  return { __proto__: null, profile, exitCode: packageExitCode }
}

function collectGoRoot(
  ctx: GoLaneContext,
  phases: NativePhases,
  entry: string,
  i: number,
  packages: Array<{ name: string }>,
  rootChunks: string[],
) {
  let rootExitCode = 0
  const combined = rootChunks.join('\n')
  const outPath = path.join(ctx.detailDir, 'go-root-' + i + '.out')
  mkdirSync(ctx.detailDir, { recursive: true })
  writeFileSync(outPath, combined, 'utf8')
  const total = coverageFromGoProfile(combined).total
  phases.timing.roots.push({ root: entry, total, report: outPath })
  if (!total) {
    rootExitCode = 1
  }
  // Packages with no tests still need denominator evidence from instrumented
  // dependencies; otherwise the report silently omits their source.
  for (
    let packageIndex = 0, { length } = packages;
    packageIndex < length;
    packageIndex += 1
  ) {
    const pkg = packages[packageIndex]!
    if (!combined.includes(pkg.name + '/')) {
      ctx.logger.error('Go package absent from coverage: ' + pkg.name)
      rootExitCode = 1
    }
  }

  return { __proto__: null, exitCode: rootExitCode, combined }
}
