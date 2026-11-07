import fs from 'node:fs/promises'
import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

export interface RetainedFileIdentity {
  readonly device: bigint
  readonly inode: bigint
  readonly mode: number
  readonly size: bigint
  readonly modified: bigint
}

function retainedPathIsValid(filePath: string): boolean {
  if (
    !filePath ||
    /[\\\0]/u.test(filePath) ||
    // oxlint-disable-next-line keel/paths-are-normalized-before-match-at-edit -- reject raw absolute path.
    filePath.startsWith('/') ||
    /[*?[]/u.test(filePath) ||
    filePath.startsWith(':') ||
    /^[A-Za-z]:/u.test(filePath)
  ) {
    return false
  }
  const normalized = normalizePath(filePath)
  // Reject empty, dot, and dot-dot components before path normalization.
  const hasInvalidComponent = /(?:^|\/)(?:|\.|\.\.)(?:\/|$)/u.test(filePath)
  return normalized === filePath && !hasInvalidComponent
}

export function validateRetainedPaths(
  paths: readonly string[],
): string | undefined {
  const seen = new Set<string>()
  for (const filePath of paths) {
    if (!retainedPathIsValid(filePath)) {
      return `invalid retained-file path: ${filePath}`
    }
    if (seen.has(filePath)) {
      return `duplicate retained-file path: ${filePath}`
    }
    seen.add(filePath)
  }
  return undefined
}

export function retainedFileIdentityMatches(
  left: RetainedFileIdentity,
  right: RetainedFileIdentity,
): boolean {
  return (
    left.device === right.device &&
    left.inode === right.inode &&
    left.mode === right.mode &&
    left.size === right.size &&
    left.modified === right.modified
  )
}

export function retainedDirectoryIdentityMatches(
  left: RetainedFileIdentity,
  right: RetainedFileIdentity,
): boolean {
  return (
    left.device === right.device &&
    left.inode === right.inode &&
    left.mode === right.mode
  )
}

async function readRegularIdentity(
  filename: string,
): Promise<RetainedFileIdentity | undefined> {
  try {
    const stat = await fs.lstat(filename, { bigint: true })
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      (Number(stat.mode) & 0o7000) !== 0
    ) {
      return undefined
    }
    return {
      device: stat.dev,
      inode: stat.ino,
      mode: Number(stat.mode) & 0o777,
      size: stat.size,
      modified: stat.mtimeNs,
    }
  } catch {
    return undefined
  }
}

export async function readRetainedDirectoryIdentity(
  directory: string,
): Promise<RetainedFileIdentity | undefined> {
  try {
    const stat = await fs.lstat(directory, { bigint: true })
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (Number(stat.mode) & 0o7000) !== 0
    ) {
      return undefined
    }
    return {
      device: stat.dev,
      inode: stat.ino,
      mode: Number(stat.mode) & 0o777,
      size: stat.size,
      modified: stat.mtimeNs,
    }
  } catch {
    return undefined
  }
}

export async function verifyRetainedPathComponents(
  candidatePath: string,
  filePath: string,
): Promise<RetainedFileIdentity | 'missing' | undefined> {
  const normalizedFilePath = normalizePath(filePath)
  const root = path.resolve(normalizePath(candidatePath))
  const fullPath = path.resolve(root, ...normalizedFilePath.split('/'))
  const relative = normalizePath(path.relative(root, fullPath))
  if (relative !== normalizedFilePath) {
    return undefined
  }
  if (!(await readRetainedDirectoryIdentity(root))) {
    return undefined
  }
  const components = filePath.split('/')
  let current = root
  for (let index = 0; index < components.length - 1; index += 1) {
    current = path.join(current, components[index]!)
    let metadata
    try {
      // lstat distinguishes a directory from a symlink at this component.
      // oxlint-disable-next-line keel/prefer-exists-sync -- type metadata.
      metadata = await fs.lstat(current, { bigint: true })
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? 'missing'
        : undefined
    }
    if (!metadata?.isDirectory() || metadata.isSymbolicLink()) {
      return undefined
    }
  }
  const identity = await readRegularIdentity(fullPath)
  if (identity) {
    return identity
  }
  try {
    // lstat detects dangling symlinks, which are unsafe rather than missing.
    // oxlint-disable-next-line keel/prefer-exists-sync -- metadata required.
    await fs.lstat(fullPath, { bigint: true })
    return undefined
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? 'missing'
      : undefined
  }
}
