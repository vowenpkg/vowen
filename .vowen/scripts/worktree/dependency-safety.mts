import fs from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import path from 'node:path'

import type { Dirent } from 'node:fs'

import { normalizePath } from '../paths/normalize.mts'

import { resolveWorktreePath } from '../git/worktree.mts'

import type { WorktreeSafetyConfig, WorktreeSafetyReason } from './safety.mts'

export const WORKTREE_DEPENDENCY_INSPECTION_LIMIT = 400_000

const DEPENDENCY_DISCOVERY_CONCURRENCY = 8
const DEPENDENCY_INSPECTION_CONCURRENCY = 8

async function pEach<T>(
  values: readonly T[],
  operation: (value: T) => Promise<void>,
  concurrency: number,
): Promise<void> {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(values.length, concurrency) }, async () => {
      while (next < values.length) {
        const index = next++
        await operation(values[index]!)
      }
    }),
  )
}

function resolveFreshDependencyPath(directory: string): string {
  const absolute = path.resolve(directory)
  try {
    return normalizePath(realpathSync(absolute))
  } catch {
    return normalizePath(absolute)
  }
}

function containsResolvedDependencyPath(
  parent: string,
  child: string,
): boolean {
  const relative = path.relative(parent, child)
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== '..' &&
      !path.isAbsolute(relative))
  )
}

async function collectDependencyRoots(
  config: WorktreeSafetyConfig,
  directories: Set<string>,
  absentRoots: Set<string>,
): Promise<Set<string> | undefined> {
  const roots = new Set<string>()
  const discoveryDirectories = new Set<string>()
  const candidate = resolveFreshDependencyPath(config.candidatePath)
  let failed = false
  await pEach(
    [...config.retainedPaths],
    async retained => {
      if (resolveFreshDependencyPath(retained) === candidate) {
        return
      }
      if (failed || Date.now() >= config.deadline) {
        failed = true
        return
      }
      const state = await readRetainedRootState(retained)
      if (state === 'unverified') {
        failed = true
        return
      }
      if (state === 'absent') {
        absentRoots.add(retained)
        return
      }
      roots.add(path.join(retained, 'node_modules'))
      const manifests = await config.run(
        [
          'ls-files',
          '-z',
          '--cached',
          '--others',
          '--exclude-standard',
          '--',
          'package.json',
          '**/package.json',
        ],
        retained,
      )
      if (manifests.code !== 0) {
        if (
          !(await collectFilesystemDependencyRoots(
            retained,
            roots,
            config,
            directories,
            discoveryDirectories,
          ))
        ) {
          failed = true
        }
        return
      }
      const files = manifests.stdout.split('\0').filter(Boolean)
      for (let i = 0, { length } = files; i < length; i += 1) {
        const manifest = files[i]!
        roots.add(path.join(retained, path.dirname(manifest), 'node_modules'))
      }
    },
    DEPENDENCY_DISCOVERY_CONCURRENCY,
  )
  return failed
    ? undefined
    : collectExistingDependencyRoots(roots, config, directories)
}

async function readRetainedRootState(
  retained: string,
): Promise<'absent' | 'present' | 'unverified'> {
  try {
    const stat = await fs.lstat(retained)
    return stat.isDirectory() || stat.isSymbolicLink()
      ? 'present'
      : 'unverified'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return 'unverified'
    }
  }
  try {
    await fs.realpath(path.dirname(retained))
    return 'absent'
  } catch {
    return 'unverified'
  }
}

async function collectFilesystemDependencyRoots(
  retained: string,
  roots: Set<string>,
  config: WorktreeSafetyConfig,
  directories: Set<string>,
  discoveryDirectories: Set<string>,
): Promise<boolean> {
  const queue = [retained]
  const seen = new Set<string>()
  const discovery = {
    candidate: resolveFreshDependencyPath(config.candidatePath),
    config,
    directories,
    discoveryDirectories,
    queue,
    roots,
  }
  while (queue.length) {
    if (Date.now() >= config.deadline) {
      return false
    }
    const directory = queue.pop()!
    if (seen.has(directory)) {
      continue
    }
    seen.add(directory)
    if (!(await inspectFilesystemDependencyDirectory(directory, discovery))) {
      return false
    }
  }
  return Date.now() < config.deadline
}

interface FilesystemDependencyDiscovery {
  candidate: string
  config: WorktreeSafetyConfig
  directories: Set<string>
  discoveryDirectories: Set<string>
  queue: string[]
  roots: Set<string>
}

async function inspectFilesystemDependencyDirectory(
  directory: string,
  discovery: FilesystemDependencyDiscovery,
): Promise<boolean> {
  let stat
  try {
    // oxlint-disable-next-line vowen/prefer-exists-sync -- file metadata
    stat = await fs.lstat(directory)
  } catch {
    return false
  }
  if (stat.isSymbolicLink()) {
    return appendFilesystemDependencyLink(directory, discovery)
  }
  if (!stat.isDirectory()) {
    return true
  }
  const identity = dependencyDirectoryIdentity(stat, directory)
  if (discovery.discoveryDirectories.has(identity)) {
    return true
  }
  if (!recordDependencyDirectory(stat, discovery.directories, directory)) {
    return false
  }
  discovery.discoveryDirectories.add(identity)
  if (path.basename(directory) === 'node_modules') {
    discovery.roots.add(resolveWorktreePath(directory))
    return true
  }
  return appendFilesystemDependencyChildren(directory, discovery.queue)
}

async function appendFilesystemDependencyLink(
  directory: string,
  discovery: FilesystemDependencyDiscovery,
): Promise<boolean> {
  let link
  try {
    link = path.resolve(path.dirname(directory), await fs.readlink(directory))
  } catch {
    return false
  }
  if (
    path.basename(directory) === 'node_modules' ||
    containsResolvedDependencyPath(
      discovery.candidate,
      resolveFreshDependencyPath(link),
    )
  ) {
    discovery.roots.add(directory)
  } else {
    discovery.queue.push(link)
  }
  return true
}

async function appendFilesystemDependencyChildren(
  directory: string,
  queue: string[],
): Promise<boolean> {
  let entries
  try {
    entries = await fs.readdir(directory, { withFileTypes: true })
  } catch {
    return false
  }
  for (const entry of entries) {
    if (entry.isDirectory() || entry.isSymbolicLink()) {
      queue.push(path.join(directory, entry.name))
    } else if (!isKnownFilesystemLeaf(entry)) {
      return false
    }
  }
  return true
}

function isKnownFilesystemLeaf(entry: Dirent): boolean {
  return (
    entry.isFile() ||
    entry.isBlockDevice() ||
    entry.isCharacterDevice() ||
    entry.isFIFO() ||
    entry.isVowen()
  )
}

async function collectExistingDependencyRoots(
  candidates: Set<string>,
  config: WorktreeSafetyConfig,
  directories: Set<string>,
): Promise<Set<string> | undefined> {
  const roots = new Set<string>()
  let failed = false
  await pEach(
    [...candidates],
    async directory => {
      if (failed || Date.now() >= config.deadline) {
        failed = true
        return
      }
      try {
        // oxlint-disable-next-line vowen/prefer-exists-sync -- file metadata
        const stat = await fs.lstat(directory)
        if (stat.isSymbolicLink()) {
          roots.add(directory)
        } else if (stat.isDirectory()) {
          if (!recordDependencyDirectory(stat, directories, directory)) {
            failed = true
            return
          }
          roots.add(resolveWorktreePath(directory))
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          failed = true
        }
      }
    },
    DEPENDENCY_DISCOVERY_CONCURRENCY,
  )
  return failed ? undefined : roots
}

async function appendDependencyChildren(
  directory: string,
  kind: string,
  queue: Array<{ directory: string; kind: string }>,
): Promise<void> {
  for (const entry of await fs.readdir(directory, {
    withFileTypes: true,
  })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) {
      continue
    }
    const child = path.join(directory, entry.name)
    if (kind === 'store') {
      queue.push({
        directory:
          entry.name === 'node_modules'
            ? child
            : path.join(child, 'node_modules'),
        kind: 'modules',
      })
    } else {
      queue.push({
        directory: child,
        kind:
          entry.name === '.pnpm'
            ? 'store'
            : entry.name.startsWith('@')
              ? 'scope'
              : 'package',
      })
    }
  }
}

function recordDependencyDirectory(
  stat: { dev: number; ino: number },
  directories: Set<string>,
  directory: string,
): boolean {
  const identity = dependencyDirectoryIdentity(stat, directory)
  if (directories.has(identity)) {
    return true
  }
  if (directories.size >= WORKTREE_DEPENDENCY_INSPECTION_LIMIT) {
    return false
  }
  directories.add(identity)
  return true
}

function dependencyDirectoryIdentity(
  stat: { dev: number; ino: number },
  directory: string,
): string {
  return Number.isSafeInteger(stat.dev) &&
    Number.isSafeInteger(stat.ino) &&
    stat.ino > 0
    ? `inode:${stat.dev}:${stat.ino}`
    : `path:${resolveWorktreePath(directory)}`
}

interface DependencyDirectory {
  directory: string
  kind: string
}

async function inspectDependencyDirectory(
  entry: DependencyDirectory,
  config: WorktreeSafetyConfig,
  queue: DependencyDirectory[],
  destinations: Map<string, string>,
  directories: Set<string>,
): Promise<WorktreeSafetyReason | undefined> {
  if (Date.now() >= config.deadline) {
    return 'unverified'
  }
  const { directory, kind } = entry
  if (containsResolvedDependencyPath(config.candidatePath, directory)) {
    return 'dependency-linked'
  }
  try {
    // oxlint-disable-next-line vowen/prefer-exists-sync -- file metadata
    const stat = await fs.lstat(directory)
    if (stat.isSymbolicLink()) {
      const link = path.resolve(
        path.dirname(directory),
        await fs.readlink(directory),
      )
      let destination = destinations.get(link)
      if (destination === undefined) {
        destination = resolveFreshDependencyPath(link)
        destinations.set(link, destination)
      }
      if (containsResolvedDependencyPath(config.candidatePath, destination)) {
        return 'dependency-linked'
      }
      queue.push({ directory: destination, kind })
    } else if (stat.isDirectory()) {
      if (!recordDependencyDirectory(stat, directories, directory)) {
        return 'unverified'
      }
      if (kind === 'package') {
        queue.push({
          directory: path.join(directory, 'node_modules'),
          kind: 'modules',
        })
      } else {
        await appendDependencyChildren(directory, kind, queue)
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return 'unverified'
    }
  }
  return undefined
}

export async function inspectWorktreeDependencies(
  config: WorktreeSafetyConfig,
): Promise<WorktreeSafetyReason | undefined> {
  const directories = new Set<string>()
  const absentRoots = new Set<string>()
  const roots = await collectDependencyRoots(config, directories, absentRoots)
  if (!roots) {
    return 'unverified'
  }
  const queue: DependencyDirectory[] = [...roots].map(directory => ({
    __proto__: null,
    directory,
    kind: 'modules',
  }))
  const resolvedConfig = {
    ...config,
    candidatePath: resolveFreshDependencyPath(config.candidatePath),
  }
  const seen = new Set<string>()
  const destinations = new Map<string, string>()
  while (queue.length) {
    const batch: DependencyDirectory[] = []
    while (queue.length && batch.length < DEPENDENCY_INSPECTION_CONCURRENCY) {
      if (Date.now() >= config.deadline) {
        return 'unverified'
      }
      const entry = queue.pop()!
      if (!seen.has(entry.directory)) {
        seen.add(entry.directory)
        batch.push(entry)
      }
    }
    let failure: WorktreeSafetyReason | undefined
    await pEach(
      batch,
      async entry => {
        const reason = await inspectDependencyDirectory(
          entry,
          resolvedConfig,
          queue,
          destinations,
          directories,
        )
        failure ??= reason
      },
      DEPENDENCY_INSPECTION_CONCURRENCY,
    )
    if (failure) {
      return failure
    }
  }
  for (const retained of absentRoots) {
    if (
      Date.now() >= config.deadline ||
      (await readRetainedRootState(retained)) !== 'absent'
    ) {
      return 'unverified'
    }
  }
  return Date.now() >= config.deadline ? 'unverified' : undefined
}
