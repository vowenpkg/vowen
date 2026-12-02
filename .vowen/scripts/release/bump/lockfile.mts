/**
 * @file Same-commit lockfile discovery, refresh, and byte-diff staging for npm
 *   package managers and Cargo.lock. Lockfiles are only staged when their
 *   on-disk bytes actually change.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { parse as parseToml } from 'smol-toml'

import { spawn } from '../../process/child-process.mts'
import { runCapture } from '../../registry/shared.mts'

import type { SpanChange } from './span-edit.mts'

export interface LockfileTarget {
  /**
   * Absolute path to the tracked lockfile.
   */
  readonly file: string
  readonly binary: string
  readonly args: readonly string[]
}

export interface CommandOutput {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

export type LockfileCommandRunner = (
  cwd: string,
  binary: string,
  args: readonly string[],
) => Promise<CommandOutput>

export type TrackedFileChecker = (
  top: string,
  filePath: string,
) => Promise<boolean>

const LOCKFILE_MANAGERS: ReadonlyArray<
  readonly [file: string, binary: string, args: readonly string[]]
> = [
  [
    'package-lock.json',
    'npm',
    ['install', '--package-lock-only', '--ignore-scripts'],
  ],
  ['bun.lock', 'bun', ['install', '--lockfile-only', '--ignore-scripts']],
  ['bun.lockb', 'bun', ['install', '--lockfile-only', '--ignore-scripts']],
  [
    'pnpm-lock.yaml',
    'pnpm',
    ['install', '--lockfile-only', '--ignore-scripts', '--no-frozen-lockfile'],
  ],
  [
    'yarn.lock',
    'yarn',
    ['install', '--mode=update-lockfile', '--no-immutable'],
  ],
]

async function defaultRunCommand(
  cwd: string,
  binary: string,
  args: readonly string[],
): Promise<CommandOutput> {
  try {
    const result = await spawn(binary, [...args], {
      cwd,
      stdio: 'pipe',
      throws: false,
    })
    return {
      code: result.code ?? 1,
      stdout: String(result.stdout ?? '').trim(),
      stderr: String(result.stderr ?? '').trim(),
    }
  } catch {
    return { code: 127, stdout: '', stderr: '' }
  }
}

async function defaultIsTracked(
  top: string,
  filePath: string,
): Promise<boolean> {
  const rel = path.relative(top, filePath).split(path.sep).join('/')
  const result = await runCapture(
    'git',
    ['ls-files', '--error-unmatch', '--', rel],
    top,
  )
  return result.code === 0
}

/**
 * Find tracked npm-ecosystem lockfiles in `root` along with their
 * lockfile-only update command. Throws when a required package manager binary
 * is unavailable, and skips Yarn 1 with a warning because Yarn 1 cannot update
 * its lockfile without installing dependencies.
 */
export async function findTrackedLockfiles(
  root: string,
  top: string,
  warn: (message: string) => void,
  options: {
    readonly isTracked?: TrackedFileChecker | undefined
    readonly runCommand?: LockfileCommandRunner | undefined
  } = {},
): Promise<LockfileTarget[]> {
  const isTracked = options.isTracked ?? defaultIsTracked
  const runCommand = options.runCommand ?? defaultRunCommand
  const found: LockfileTarget[] = []

  for (const [name, binary, args] of LOCKFILE_MANAGERS) {
    const file = path.join(root, name)
    if (!existsSync(file) || !(await isTracked(top, file))) {
      continue
    }
    const probe = await runCommand(root, binary, ['--version'])
    if (probe.code !== 0) {
      throw new Error(`Missing "${binary}" binary to update "${file}"`)
    }
    if (
      binary === 'yarn' &&
      probe.stdout.split('\n').some(line => line.startsWith('1.'))
    ) {
      warn(
        `Yarn 1 cannot update "${file}" without an install; the lockfile is not updated`,
      )
      continue
    }
    found.push({ file, binary, args })
  }

  return found
}

/**
 * Run the lockfile-only refresh command for `lock` in `root`.
 */
export async function updateLockfile(
  root: string,
  lock: LockfileTarget,
  options: { readonly runCommand?: LockfileCommandRunner | undefined } = {},
): Promise<void> {
  const runCommand = options.runCommand ?? defaultRunCommand
  const { code, stdout, stderr } = await runCommand(
    root,
    lock.binary,
    lock.args,
  )
  if (code !== 0) {
    throw new Error(
      stderr ||
        stdout ||
        `\`${lock.binary} ${lock.args.join(' ')}\` exited with code ${code}`,
    )
  }
}

export interface LockfileRefreshResult {
  /**
   * Absolute paths of lockfiles whose on-disk bytes actually changed.
   */
  readonly changedFiles: readonly string[]
  /**
   * Original bytes captured before running lockfile updaters (for rollback).
   */
  readonly originals: ReadonlyMap<string, Buffer>
}

/**
 * Snapshot all lockfiles, run each unique package manager binary once, assert
 * no lockfile was removed, and return only the lockfiles whose bytes changed.
 */
export async function refreshLockfilesWithByteDiff(
  root: string,
  locks: readonly LockfileTarget[],
  options: {
    readonly onAfterBinary?: (() => void) | undefined
    readonly runCommand?: LockfileCommandRunner | undefined
  } = {},
): Promise<LockfileRefreshResult> {
  const originals = new Map<string, Buffer>()
  for (const lock of locks) {
    originals.set(lock.file, readFileSync(lock.file))
  }

  const ranBinaries = new Set<string>()
  for (const lock of locks) {
    if (ranBinaries.has(lock.binary)) {
      continue
    }
    ranBinaries.add(lock.binary)
    await updateLockfile(root, lock, { runCommand: options.runCommand })
    options.onAfterBinary?.()
  }

  const changedFiles: string[] = []
  for (const lock of locks) {
    if (!existsSync(lock.file)) {
      throw new Error(
        `Could not update "${lock.file}": \`${lock.binary} ${lock.args.join(' ')}\` removed it`,
      )
    }
    const before = originals.get(lock.file)!
    if (!readFileSync(lock.file).equals(before)) {
      changedFiles.push(lock.file)
    }
  }

  return { changedFiles, originals }
}

export interface CargoLockCrateTarget {
  readonly lockDir: string | undefined
  readonly name: string
  readonly nextVersion: string
}

function collectLocalCargoLockVersions(
  packages: readonly unknown[],
): Map<string, string> {
  const localVersions = new Map<string, string>()
  for (const entry of packages) {
    if (entry === null || typeof entry !== 'object') {
      continue
    }
    const record = entry as Record<string, unknown>
    if (
      record['source'] === undefined &&
      typeof record['name'] === 'string' &&
      typeof record['version'] === 'string'
    ) {
      localVersions.set(record['name'], record['version'])
    }
  }
  return localVersions
}

function collectCargoLockChangesForFile(
  file: string,
  packages: readonly unknown[],
  nextByName: ReadonlyMap<string, string>,
): Array<readonly [string, SpanChange]> {
  const output: Array<readonly [string, SpanChange]> = []
  const localVersions = collectLocalCargoLockVersions(packages)
  packages.forEach((entry: unknown, pkgIndex: number) => {
    if (entry === null || typeof entry !== 'object') {
      return
    }
    const record = entry as Record<string, unknown>
    const name = typeof record['name'] === 'string' ? record['name'] : undefined
    const nextVersion = name ? nextByName.get(name) : undefined
    if (
      nextVersion !== undefined &&
      record['source'] === undefined &&
      record['version'] !== nextVersion
    ) {
      output.push([
        file,
        { path: ['package', pkgIndex, 'version'], value: nextVersion },
      ])
    }
    if (!Array.isArray(record['dependencies'])) {
      return
    }
    record['dependencies'].forEach((dep: unknown, depIndex: number) => {
      if (typeof dep !== 'string') {
        return
      }
      const [depName, depVersion, ...rest] = dep.split(' ')
      const targetVersion = depName ? nextByName.get(depName) : undefined
      const currentLocalVersion = depName
        ? localVersions.get(depName)
        : undefined
      if (
        targetVersion !== undefined &&
        currentLocalVersion !== undefined &&
        depVersion === currentLocalVersion &&
        depVersion !== targetVersion &&
        rest.length === 0
      ) {
        output.push([
          file,
          {
            path: ['package', pkgIndex, 'dependencies', depIndex],
            value: `${depName} ${targetVersion}`,
          },
        ])
      }
    })
  })
  return output
}

/**
 * Plan byte-preserving `Cargo.lock` span changes for every released workspace
 * crate and any `"<name> <version>"` dependency reference pointing at it.
 */
export async function planCargoLockChanges(
  top: string,
  crates: readonly CargoLockCrateTarget[],
  options: { readonly isTracked?: TrackedFileChecker | undefined } = {},
): Promise<Array<readonly [file: string, change: SpanChange]>> {
  if (crates.length === 0) {
    return []
  }
  const isTracked = options.isTracked ?? defaultIsTracked
  const nextByName = new Map<string, string>()
  const lockDirs = new Set<string>()
  for (const crate of crates) {
    nextByName.set(crate.name, crate.nextVersion)
    if (crate.lockDir) {
      lockDirs.add(crate.lockDir)
    }
  }

  const output: Array<readonly [string, SpanChange]> = []
  for (const dir of lockDirs) {
    const file = path.join(dir, 'Cargo.lock')
    if (!existsSync(file) || !(await isTracked(top, file))) {
      continue
    }
    const parsed = parseToml(
      readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''),
    ) as {
      package?: unknown
    }
    if (!Array.isArray(parsed.package)) {
      continue
    }
    output.push(
      ...collectCargoLockChangesForFile(file, parsed.package, nextByName),
    )
  }
  return output
}
