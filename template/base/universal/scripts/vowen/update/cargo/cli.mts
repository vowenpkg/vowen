import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { assertKnownFlags, isDryRun } from '../_shared.mts'

function invalidManifestPath(value: string, reason: string): never {
  throw new Error(
    'What: invalid Cargo manifest selector.\n' +
      'Where: scripts/vowen/update/cargo.mts --manifest-path.\n' +
      `Saw: ${value} (${reason}); wanted a root-relative path to an existing own Cargo.toml.\n` +
      'Fix: pass one of the own manifest paths found by the updater.',
  )
}

export function selectOwnCargoManifests(
  root: string,
  manifests: readonly string[],
  manifestPath: string | undefined,
): string[] {
  if (manifestPath === undefined) {
    return [...manifests]
  }
  const normalized = normalizePath(manifestPath)
  const rootPath = normalizePath(path.resolve(root))
  if (
    !normalized ||
    path.isAbsolute(normalized) ||
    path.win32.isAbsolute(normalized)
  ) {
    return invalidManifestPath(manifestPath, 'path must be relative')
  }
  const candidate = normalizePath(path.resolve(rootPath, normalized))
  const relative = normalizePath(path.relative(rootPath, candidate))
  if (
    relative === '..' ||
    relative.startsWith('../') ||
    path.isAbsolute(relative) ||
    path.win32.isAbsolute(relative)
  ) {
    return invalidManifestPath(manifestPath, 'path escapes the repository root')
  }
  const selected = manifests.find(
    manifest => normalizePath(path.resolve(manifest)) === candidate,
  )
  if (!selected) {
    return invalidManifestPath(
      manifestPath,
      'path is not an existing own Cargo.toml',
    )
  }
  return [selected]
}

function requiredCargoValue(flag: string, value: string | undefined): string {
  if (!value || value.startsWith('-')) {
    throw new Error(
      `What: missing value for ${flag}.\n` +
        'Where: scripts/vowen/update/cargo.mts argv.\n' +
        `Saw: ${value ?? 'end of argv'}; wanted a non-empty value.\n` +
        `Fix: pass ${flag} followed by its value.`,
    )
  }
  return value
}

interface CargoUpdateCliArgConfig {
  readonly apply: boolean
  readonly manifestPath: string | undefined
  readonly packageName: string | undefined
  readonly precise: string | undefined
  readonly soakDays: number | undefined
  readonly workspace: boolean
}

export function parseCliArgs(argv: readonly string[]): CargoUpdateCliArgConfig {
  assertKnownFlags(argv, {
    boolean: ['--workspace'],
    value: ['--manifest-path', '--package', '--precise', '--soak-days'],
  })
  const apply = !isDryRun(argv)
  let precise: string | undefined
  let packageName: string | undefined
  let manifestPath: string | undefined
  let soakDays: number | undefined
  let workspace = false
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg === '--workspace') {
      workspace = true
    } else if (arg === '--manifest-path') {
      manifestPath = requiredCargoValue(arg, argv[++i])
    } else if (arg.startsWith('--manifest-path=')) {
      manifestPath = requiredCargoValue(
        '--manifest-path',
        arg.slice('--manifest-path='.length),
      )
    } else if (arg === '--package') {
      packageName = requiredCargoValue(arg, argv[++i])
    } else if (arg.startsWith('--package=')) {
      packageName = requiredCargoValue(
        '--package',
        arg.slice('--package='.length),
      )
    } else if (arg === '--soak-days') {
      soakDays = Number(argv[i + 1])
      i += 1
    } else if (arg.startsWith('--soak-days=')) {
      soakDays = Number(arg.slice('--soak-days='.length))
    } else if (arg === '--precise') {
      precise = requiredCargoValue(arg, argv[++i])
    } else if (arg.startsWith('--precise=')) {
      precise = requiredCargoValue('--precise', arg.slice('--precise='.length))
    }
  }
  if (precise !== undefined && packageName === undefined) {
    throw new Error(
      'What: --precise requires a package.\n' +
        'Where: scripts/vowen/update/cargo.mts.\n' +
        'Saw: --precise without --package; wanted one Cargo package.\n' +
        'Fix: pass --package <name> with --precise <version>.',
    )
  }
  return { apply, manifestPath, packageName, precise, soakDays, workspace }
}
