/*
 * @file Cargo target/ janitor. Rust build dirs are the quiet disk killers:
 *   every checkout accumulates multi-GB debug+release artifacts, and the
 *   2026-07-31 incident found ~100 GB of stale target/ dirs across ~16
 *   checkouts on a machine down to 127 MB free. Everything in target/ is
 *   regenerable by `cargo build`, so sweeping stale ones is pure recovery.
 *
 *   Modes:
 *   - positional dirs — the AGENT sweep: a session that worked in a Rust
 *     checkout sweeps the dirs it visited (`… . --fix`); the
 *     rust-target-sweep-nudge hook names this command after cargo commands.
 *   - `--vowen` — the roster's sibling checkouts.
 *   - `--projects` — every Cargo.toml checkout under the projects root
 *     (catches non-vowen Rust repos like perry, the biggest producer).
 *
 *   Staleness: a target/ whose newest top-level entry is older than
 *   `--stale-days` (default 7) is stale — fresh targets are left alone. Process checks protect active Rust builds.
 *   These checks cannot prevent a new build from starting during deletion.
 *   Dry-run by default; `--fix` deletes. Sizes are reported per dir so a
 *   silent cap never reads as "nothing to sweep".
 *
 *   Usage: node .vowen/scripts/rust-target-sweep.mts
 *     [<dir>…] [--vowen] [--projects] [--stale-days N] [--fix]
 */

import { getScriptArgs } from './process/script-output.mts'
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statfsSync,
  statSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { strictDelete } from './fs/strict.mts'
import { getScriptLogger } from './process/script-output.mts'

import { spawnSync } from './process/child-process.mts'

import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'

import type { ScriptMeta } from './process/main/run.mts'

const logger = getScriptLogger()

const DAY_MS = 24 * 60 * 60_000
const DEFAULT_STALE_DAYS = 7
const KIB_BYTES = 1024
const MIB_BYTES = KIB_BYTES * 1024
const GIB_BYTES = MIB_BYTES * 1024

/**
 * Whether a target/ dir is sweepable: its newest observed mtime is older
 * than the stale window. Pure over the observations — exported for tests.
 * A zero/negative window means "sweep regardless of freshness".
 */
export function isStaleTarget(config: {
  newestMtimeMs: number
  nowMs: number
  staleDays: number
}): boolean {
  const cfg = { __proto__: null, ...config } as typeof config
  if (!Number.isFinite(cfg.newestMtimeMs)) {
    return false
  }
  if (cfg.staleDays <= 0) {
    return true
  }
  return cfg.nowMs - cfg.newestMtimeMs > cfg.staleDays * DAY_MS
}

/**
 * The newest mtime among the dir itself and its TOP-LEVEL entries — a cheap
 * freshness probe (a full walk of a 40 GB target/ is exactly the cost this tool
 * exists to avoid). This is an age estimate. The process scan separately checks
 * current Rust build activity.
 */
export function newestTopLevelMtimeMs(dir: string): number {
  let newest = 0
  try {
    newest = statSync(dir).mtimeMs
    for (const entry of readdirSync(dir)) {
      try {
        const m = statSync(path.join(dir, entry)).mtimeMs
        if (m > newest) {
          newest = m
        }
      } catch {
        // Failed inspection must not make a target look safe to remove.
        return Number.POSITIVE_INFINITY
      }
    }
  } catch {
    return Number.POSITIVE_INFINITY
  }
  return newest
}

// A cargo target dir: `<dir>/target` beside a Cargo.toml.
export function targetOf(checkout: string): string | undefined {
  const target = path.join(checkout, 'target')
  try {
    // The deletion helper accepts globs, so computed paths must be literal.
    if (
      /[?*[\]{}()\r\n]/u.test(target) ||
      lstatSync(checkout).isSymbolicLink()
    ) {
      return undefined
    }
    if (!existsSync(path.join(checkout, 'Cargo.toml'))) {
      return undefined
    }
    const targetStat = lstatSync(target)
    if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) {
      return undefined
    }
    const checkoutReal = realpathSync(checkout)
    return realpathSync(target) === path.join(checkoutReal, 'target')
      ? target
      : undefined
  } catch {
    return undefined
  }
}

export function parseByteSize(value: string): number | undefined {
  const match = /^(?<amount>\d+(?:\.\d+)?)(?<unit>GiB|KiB|MiB)$/iu.exec(value)
  if (!match?.groups) {
    return undefined
  }
  const amount = Number(match.groups['amount'])
  const units: Record<string, number> = {
    gib: GIB_BYTES,
    kib: KIB_BYTES,
    mib: MIB_BYTES,
  }
  const bytes = amount * units[match.groups['unit']!.toLowerCase()]!
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined
}

export function formatByteSize(bytes: number): string {
  return bytes >= GIB_BYTES
    ? `${(bytes / GIB_BYTES).toFixed(1)}GiB`
    : `${Math.floor(bytes / MIB_BYTES)}MiB`
}

export function duHuman(dir: string): string {
  try {
    // One-shot sync size probe for the report line.
    // oxlint-disable-next-line vowen/prefer-async-spawn -- one-shot sync size
    const result = spawnSync('du', ['-sh', dir])
    const out = (result.stdout ?? '').trim()
    return out.split('\t')[0] || '?'
  } catch {
    return '?'
  }
}

export function duBytes(dir: string): number | undefined {
  try {
    const result = spawnSync('du', ['-sk', dir])
    if (result.status !== 0 || !/^\d+\s/u.test(result.stdout?.trim() ?? '')) {
      return undefined
    }
    const kib = Number((result.stdout ?? '').trim().split(/\s+/u)[0])
    const bytes = kib * KIB_BYTES
    return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : undefined
  } catch {
    return undefined
  }
}

export function availableBytes(directory: string): number {
  const stats = statfsSync(directory, { bigint: true })
  const bytes = stats.bavail * stats.bsize
  if (bytes < 0n || bytes > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(
      'Available filesystem space is outside the supported byte range.',
    )
  }
  return parseInt(bytes.toString(), 10)
}

export function hasActiveRustBuild(): boolean {
  const result = spawnSync('ps', ['-axo', 'comm='])
  if (result.status !== 0 || !result.stdout?.trim()) {
    throw new Error(
      'Rust build activity cannot be inspected. Where: required-space sweep. Saw a failed process scan; wanted a reliable Cargo, rustc, and ra-jit activity check. Fix: restore the ps command before retrying.',
    )
  }
  return (result.stdout ?? '')
    .split(/\r?\n/u)
    .some(command =>
      ['cargo', 'rustc', 'ra-jit'].includes(path.basename(command.trim())),
    )
}

interface TargetIdentity {
  readonly device: number
  readonly inode: number
}

export interface SpaceSweepCandidate extends TargetIdentity {
  readonly bytes: number
  readonly checkout: string
  readonly target: string
}

export interface SpaceSweepResult {
  readonly availableAfterBytes: number
  readonly availableBeforeBytes: number
  readonly met: boolean
  readonly swept: number
}

export function targetIdentity(target: string): TargetIdentity | undefined {
  try {
    const stats = lstatSync(target)
    return stats.isDirectory() && !stats.isSymbolicLink()
      ? { device: stats.dev, inode: stats.ino }
      : undefined
  } catch {
    return undefined
  }
}

export function collectSpaceSweepCandidates(config: {
  readonly checkouts: readonly string[]
  readonly filesystemDevice: number
}): SpaceSweepCandidate[] {
  const candidates: SpaceSweepCandidate[] = []
  const seen = new Set<string>()
  for (let i = 0, { length } = config.checkouts; i < length; i += 1) {
    const requested = config.checkouts[i]!
    if (!targetOf(requested)) {
      continue
    }
    const checkout = realpathSync(requested)
    const target = targetOf(checkout)
    if (!target || seen.has(target)) {
      continue
    }
    seen.add(target)
    const identity = targetIdentity(target)
    const bytes = duBytes(target)
    if (
      identity?.device !== config.filesystemDevice ||
      bytes === undefined ||
      bytes === 0
    ) {
      continue
    }
    candidates.push({ ...identity, bytes, checkout, target })
  }
  return candidates.toSorted(
    (left, right) =>
      right.bytes - left.bytes || left.target.localeCompare(right.target),
  )
}

export async function ensureRustTargetSpace(config: {
  readonly candidates: readonly SpaceSweepCandidate[]
  readonly filesystemRoot: string
  readonly mode: 'delete' | 'dry-run'
  readonly requiredFreeBytes: number
  readonly readAvailableBytes?: ((directory: string) => number) | undefined
  readonly readRustBuildActivity?: (() => boolean) | undefined
}): Promise<SpaceSweepResult> {
  if (
    !Number.isSafeInteger(config.requiredFreeBytes) ||
    config.requiredFreeBytes <= 0
  ) {
    throw new RangeError('requiredFreeBytes must be a positive safe integer.')
  }
  const readFree = config.readAvailableBytes ?? availableBytes
  const readActive = config.readRustBuildActivity ?? hasActiveRustBuild
  const availableBeforeBytes = readFree(config.filesystemRoot)
  let availableAfterBytes = availableBeforeBytes
  let swept = 0
  if (availableAfterBytes >= config.requiredFreeBytes) {
    return { availableAfterBytes, availableBeforeBytes, met: true, swept }
  }
  if (readActive()) {
    throw new Error(
      'Rust target space cannot be reclaimed safely. Where: required-space sweep. Saw an active Rust build process; wanted idle Cargo, rustc, and ra-jit processes before deleting build output. Fix: wait for Rust builds to finish and retry.',
    )
  }
  for (let i = 0, { length } = config.candidates; i < length; i += 1) {
    const candidate = config.candidates[i]!
    availableAfterBytes = readFree(config.filesystemRoot)
    if (availableAfterBytes >= config.requiredFreeBytes) {
      break
    }
    logger.log(
      `${candidate.target}: ${config.mode === 'delete' ? 'selected' : 'would sweep'} ${formatByteSize(candidate.bytes)} for the ${formatByteSize(config.requiredFreeBytes)} free-space floor.`,
    )
    if (config.mode === 'dry-run') {
      continue
    }
    await removeSweepCandidate(candidate, config.filesystemRoot, readActive)
    swept += 1
    availableAfterBytes = readFree(config.filesystemRoot)
    logger.success(
      `${candidate.target}: swept ${formatByteSize(candidate.bytes)}; ${formatByteSize(availableAfterBytes)} free.`,
    )
    if (availableAfterBytes >= config.requiredFreeBytes) {
      break
    }
  }
  return {
    availableAfterBytes,
    availableBeforeBytes,
    met: availableAfterBytes >= config.requiredFreeBytes,
    swept,
  }
}

/**
 * Every checkout this run covers: the positional dirs the agent sweep names,
 * plus the roster's siblings under `--vowen` and every sibling directory under
 * `--projects`. A member checkout carries no roster, which is a skip with a
 * warning rather than a failure — the positional and `--projects` scopes still
 * work there.
 */
export function collectSweepCheckouts(config: {
  readonly includeVowen: boolean
  readonly includeProjects: boolean
  readonly positional: readonly string[]
  readonly projectsRoot: string
  readonly repoRoot: string
}): Set<string> {
  const { includeVowen, includeProjects, positional, projectsRoot, repoRoot } =
    {
      __proto__: null,
      ...config,
    } as typeof config
  const checkouts = new Set<string>(positional.map(p => path.resolve(p)))
  if (includeVowen) {
    const rosterPath = path.join(
      repoRoot,
      '.claude/skills/vowen/shared/vowen-repos.json',
    )
    if (existsSync(rosterPath)) {
      const decoded: unknown = JSON.parse(readFileSync(rosterPath, 'utf8'))
      for (const name of sweepRosterNames(decoded)) {
        checkouts.add(path.join(projectsRoot, name))
      }
    } else {
      logger.warn('--vowen: no roster here (member checkout?) — skipped.')
    }
  }
  if (includeProjects) {
    for (const entry of readdirSync(projectsRoot)) {
      checkouts.add(path.join(projectsRoot, entry))
    }
  }
  return checkouts
}

/**
 * What one sweep pass did, so the summary line is counted rather than guessed.
 */
export interface SweepTally {
  readonly fresh: number
  readonly stale: number
  readonly swept: number
}

/**
 * Visit each checkout's `target/` in sorted order and report — or, in
 * `delete` mode, remove — the stale ones. A freshly built tree is named and
 * spared, so a large spared dir never reads as "nothing to sweep".
 */
export async function sweepTargetDirs(config: {
  readonly checkouts: readonly string[]
  readonly mode: 'delete' | 'dry-run'
  readonly nowMs: number
  readonly staleDays: number
  readonly readRustBuildActivity?: (() => boolean) | undefined
}): Promise<SweepTally> {
  const { checkouts, mode, nowMs, staleDays } = {
    __proto__: null,
    ...config,
  } as typeof config
  let swept = 0
  let stale = 0
  let fresh = 0
  for (let i = 0, { length } = checkouts; i < length; i += 1) {
    const target = targetOf(checkouts[i]!)
    if (!target) {
      continue
    }
    const identity = targetIdentity(target)
    if (identity === undefined) {
      continue
    }
    const newestMtimeMs = newestTopLevelMtimeMs(target)
    if (!isStaleTarget({ newestMtimeMs, nowMs, staleDays })) {
      fresh += 1
      logger.log(
        `${target}: fresh (built within ${staleDays}d) — left alone (${duHuman(target)}).`,
      )
      continue
    }
    stale += 1
    if (mode === 'dry-run') {
      logger.log(`${target}: STALE — would sweep ${duHuman(target)} (--fix).`)
      continue
    }
    const size = duHuman(target)
    await removeSweepCandidate(
      { ...identity, checkout: checkouts[i]!, target, bytes: 0 },
      checkouts[i]!,
      config.readRustBuildActivity ?? hasActiveRustBuild,
    )
    swept += 1
    logger.success(`${target}: swept ${size}.`)
  }
  return { fresh, stale, swept }
}

export function parseSweepArgs(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      fix: { type: 'boolean' },
      vowen: { type: 'boolean' },
      projects: { type: 'boolean' },
      'stale-days': { type: 'string' },
      'ensure-free': { type: 'string' },
    },
  })
  const staleDays =
    values['stale-days'] === undefined
      ? DEFAULT_STALE_DAYS
      : Number(values['stale-days'])
  if (!Number.isFinite(staleDays) || values['stale-days']?.trim() === '') {
    throw new RangeError('--stale-days needs a number.')
  }
  const requiredFreeBytes =
    values['ensure-free'] === undefined
      ? undefined
      : parseByteSize(values['ensure-free'])
  if (values['ensure-free'] !== undefined && requiredFreeBytes === undefined) {
    throw new RangeError('--ensure-free needs a positive size such as 22GiB.')
  }
  if (requiredFreeBytes !== undefined && values['stale-days'] !== undefined) {
    throw new Error('--ensure-free cannot be combined with --stale-days.')
  }
  if (!values.vowen && !values.projects && positionals.length === 0) {
    throw new Error('no scope: pass dirs, --vowen, or --projects.')
  }
  return {
    __proto__: null,
    fix: values.fix === true,
    vowen: values.vowen === true,
    projects: values.projects === true,
    positional: positionals,
    requiredFreeBytes,
    staleDays,
  }
}

export async function main(): Promise<void> {
  const { fix, vowen, projects, requiredFreeBytes, staleDays, positional } =
    parseSweepArgs(getScriptArgs())
  const scriptDir = path.dirname(fileURLToPath(import.meta.url))
  const repoRoot = path.resolve(scriptDir, '../..')
  const projectsRoot = path.resolve(repoRoot, '..')
  if (requiredFreeBytes !== undefined) {
    const before = availableBytes(projectsRoot)
    if (before >= requiredFreeBytes) {
      logger.success(
        `Rust target sweep: ${formatByteSize(before)} free already meets the ${formatByteSize(requiredFreeBytes)} floor.`,
      )
      return
    }
    if (hasActiveRustBuild()) {
      throw new Error(
        'Rust target sweep refused: Cargo, rustc, or ra-jit is active. Wait for Rust builds to finish.',
      )
    }
  }
  const checkouts = collectSweepCheckouts({
    includeVowen: vowen,
    includeProjects: projects,
    positional,
    projectsRoot,
    repoRoot,
  })
  if (checkouts.size === 0) {
    logger.fail('no scope: pass dirs, --vowen, or --projects.')
    process.exitCode = 1
    return
  }
  if (requiredFreeBytes !== undefined) {
    const filesystemDevice = statSync(projectsRoot).dev
    const result = await ensureRustTargetSpace({
      candidates: collectSpaceSweepCandidates({
        checkouts: [...checkouts],
        filesystemDevice,
      }),
      filesystemRoot: projectsRoot,
      mode: fix ? 'delete' : 'dry-run',
      requiredFreeBytes,
    })
    logger.log(
      `rust-target-sweep space summary: ${result.swept} swept, ${formatByteSize(result.availableBeforeBytes)} to ${formatByteSize(result.availableAfterBytes)} free, ${formatByteSize(requiredFreeBytes)} required.`,
    )
    if (!result.met) {
      if (!fix) {
        logger.fail(
          'required free space is not met; rerun with --fix to sweep the listed targets.',
        )
      } else {
        logger.fail(
          'required free space is not met after sweeping every eligible target.',
        )
      }
      process.exitCode = 1
    }
    return
  }
  const { fresh, stale, swept } = await sweepTargetDirs({
    checkouts: [...checkouts].toSorted(),
    mode: fix ? 'delete' : 'dry-run',
    nowMs: Date.now(),
    staleDays,
  })
  logger.log('')
  logger.log(
    `rust-target-sweep summary: ${swept} swept, ${stale - swept} stale${fix ? ' (delete failed?)' : ' (dry-run)'}, ${fresh} fresh and spared.`,
  )
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'sweeps stale multi-GB cargo target/ dirs across checkouts, sparing actively rebuilt trees',
  help: `Usage: node .vowen/scripts/rust-target-sweep.mts [<dir>…] [flags]

  --vowen          sweep the roster's sibling checkouts
  --projects       sweep every Cargo.toml checkout under the projects root
  --ensure-free <size> reach a free-space floor such as 22GiB, largest target first
  --stale-days <N> the staleness window in days (default ${DEFAULT_STALE_DAYS})
  --fix            delete eligible targets (dry-run by default)

Demand mode includes fresh targets and measures the projects filesystem.
It cannot be combined with --stale-days. Any active Cargo, rustc, or ra-jit process
blocks deletion. Dry-run exits nonzero when the requested floor is unmet.`,
  json: 'result',
  intents: [
    'sweep stale rust cargo target directories',
    'free disk space from cargo target dirs',
  ],
}

/* c8 ignore start - entrypoint guard; only runs when node executes this file as the process entry, never under the in-process test runner */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */

export async function removeSweepCandidate(
  candidate: SpaceSweepCandidate,
  filesystemRoot: string,
  readActive: () => boolean,
): Promise<void> {
  if (readActive()) {
    throw new Error(
      'Rust target space reclamation stopped. Where: required-space sweep. Saw a Rust build start during the sweep; wanted an idle build tree. Fix: wait for Rust builds to finish and retry.',
    )
  }
  const identity = targetIdentity(candidate.target)
  if (
    targetOf(candidate.checkout) !== candidate.target ||
    identity?.device !== statSync(filesystemRoot).dev ||
    identity?.device !== candidate.device ||
    identity.inode !== candidate.inode
  ) {
    throw new Error(
      `Rust target identity changed. Where: ${candidate.target}. Saw a replaced or ambiguous directory; wanted the inspected literal target directory. Fix: inspect the checkout and retry the sweep.`,
    )
  }
  await strictDelete(candidate.target, {
    base: candidate.checkout,
    where: 'required-space Rust target sweep',
  })
  if (existsSync(candidate.target)) {
    throw new Error(
      `Rust target deletion was incomplete. Where: ${candidate.target}. Saw the directory remain after deletion; wanted verified removal. Fix: inspect open files and permissions before retrying.`,
    )
  }
}

export function sweepRosterNames(value: unknown): string[] {
  if (
    value === null ||
    typeof value !== 'object' ||
    !('repos' in value) ||
    !Array.isArray(value.repos)
  ) {
    return []
  }
  const names: string[] = []
  for (const row of value.repos) {
    const name: unknown = typeof row === 'string' ? row : row?.name
    if (
      typeof name === 'string' &&
      name !== '' &&
      name !== '.' &&
      name !== '..' &&
      name === path.basename(name)
    ) {
      names.push(name)
    }
  }
  return names
}
