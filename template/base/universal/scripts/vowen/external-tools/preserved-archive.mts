import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { httpDownload } from '@fleet/lib-stable/http-request/download'
import {
  normalizePath,
  splitPath,
} from '@fleet/lib-stable/paths/normalize'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { toolDownloadIntegrity } from './download-integrity.mts'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'

const TOOLCHAIN_ARCHIVE_TIMEOUT = 15 * 60_000

function tarLocalArchiveArgs(version: string): string[] {
  return /\bGNU tar\b/u.test(version) ? ['--force-local'] : []
}

export function archiveBinaryName(
  name: string,
  options: { windows?: boolean | undefined } = {},
): string {
  const config = {
    __proto__: null,
    ...options,
  }
  const { windows = isWin32() } = config
  return windows && !name.endsWith('.exe') ? `${name}.exe` : name
}

export function validateArchiveMember(name: string): void {
  if (
    !name ||
    /[\\\x00-\x1f\x7f:]/u.test(name) ||
    path.posix.isAbsolute(name) ||
    splitPath(name).includes('..')
  ) {
    throw new Error(
      `Unsafe tool archive member: ${JSON.stringify(name)}. Use an archive containing relative paths only.`,
    )
  }
}

function preservedLinkRelative(
  root: string,
  filename: string,
  resolved: string,
): string {
  const relative = path.relative(root, resolved)
  if (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(
      `Tool archive link escapes its root: ${filename}. Use a self-contained toolchain archive.`,
    )
  }
  return relative
}

function inspectPreservedTree(directory: string): string[] {
  const root = realpathSync(directory)
  const missing: string[] = []
  const pending = [root]
  while (pending.length) {
    const current = pending.pop()!
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const filename = path.join(current, entry.name)
      const linked = entry.isSymbolicLink()
      const resolved = linked
        ? path.resolve(path.dirname(filename), readlinkSync(filename))
        : realpathSync(filename)
      const relative = preservedLinkRelative(root, filename, resolved)
      if (linked && !existsSync(resolved)) {
        missing.push(normalizePath(relative))
      } else if (linked) {
        preservedLinkRelative(root, filename, realpathSync(filename))
      }
      if (entry.isDirectory()) {
        pending.push(filename)
      } else if (!entry.isFile() && !entry.isSymbolicLink()) {
        throw new Error(
          `Unsupported tool archive entry: ${filename}. Use regular files and internal links only.`,
        )
      }
    }
  }
  return [...new Set(missing)].toSorted()
}

export function validatePreservedTree(directory: string): void {
  inspectPreservedTree(directory)
}

async function extractPreservedArchiveLinkTargets(config: {
  directory: string
  env: NodeJS.ProcessEnv
  extracted: Set<string>
  extractionArgs: string[]
  members: string[]
  selection: string
}): Promise<void> {
  const { directory, env, extracted, extractionArgs, members, selection } =
    config
  while (true) {
    const missing = inspectPreservedTree(directory)
    if (missing.length === 0) {
      return
    }
    const dependencies = selectPreservedArchiveMembers(
      members,
      missing.flatMap(member => [member, `${member}/`]),
    ).filter(member => !extracted.has(member))
    if (dependencies.length === 0) {
      throw new Error(
        `Tool archive link target is unavailable: ${missing[0]}. Use a self-contained toolchain archive.`,
      )
    }
    for (let index = 0, { length } = dependencies; index < length; index += 1) {
      extracted.add(dependencies[index]!)
    }
    writeFileSync(selection, `${dependencies.join('\n')}\n`)
    await spawn('tar', extractionArgs, {
      env,
      timeout: TOOLCHAIN_ARCHIVE_TIMEOUT,
    })
  }
}

function configurePreservedArchiveSelection(config: {
  directory: string
  extractionArgs: string[]
  members: string[]
  paths?: readonly string[] | undefined
}): { extracted: Set<string>; selection: string } | undefined {
  const { directory, extractionArgs, members, paths } = config
  if (!paths?.length) {
    return undefined
  }
  const selected = selectPreservedArchiveMembers(members, paths)
  if (selected.length === 0) {
    throw new Error(
      'Tool archive selection matched no members. Check the pinned archive paths.',
    )
  }
  const selection = path.join(path.dirname(directory), 'members.txt')
  writeFileSync(selection, `${selected.join('\n')}\n`)
  extractionArgs.push('--files-from', normalizePath(selection))
  return { extracted: new Set(selected), selection }
}

export function preservedBinariesPresent(
  directory: string,
  binaries: readonly string[],
): boolean {
  return (
    binaries.length > 0 &&
    binaries.every(binary => {
      validateArchiveMember(binary)
      try {
        const filename = path.join(directory, binary)
        const relative = path.relative(
          realpathSync(directory),
          realpathSync(filename),
        )
        if (!isWin32()) {
          accessSync(filename, constants.X_OK)
        }
        return (
          relative !== '..' &&
          !relative.startsWith(`..${path.sep}`) &&
          !path.isAbsolute(relative) &&
          statSync(filename).isFile()
        )
      } catch {
        return false
      }
    })
  )
}

export async function extractPreservedArchive(
  archive: string,
  directory: string,
  options: {
    paths?: readonly string[] | undefined
    stripRootFor?: readonly string[] | undefined
  } = {},
): Promise<void> {
  if (
    !lstatSync(directory).isDirectory() ||
    readdirSync(directory).length !== 0
  ) {
    throw new Error(
      `Tool archive destination must be an empty directory: ${directory}. Create a private staging directory before extraction.`,
    )
  }
  const env = { ...process.env, TAR_OPTIONS: '' }
  const version = await spawn('tar', ['--version'], { env })
  if (!/\b(?:GNU tar|bsdtar)\b/u.test(version.stdout)) {
    throw new Error(
      'Unsupported tar implementation for toolchain extraction. Install GNU tar or bsdtar with secure extraction defaults.',
    )
  }
  const archiveArgs = tarLocalArchiveArgs(version.stdout)
  const normalizedArchive = normalizePath(archive)
  const listing = await spawn(
    'tar',
    [...archiveArgs, '-tf', normalizedArchive],
    {
      env,
      timeout: TOOLCHAIN_ARCHIVE_TIMEOUT,
    },
  )
  const members = listing.stdout.trimEnd().split(/\r?\n/u)
  for (let index = 0, { length } = members; index < length; index += 1) {
    validateArchiveMember(members[index]!)
  }
  const first = members[0]?.split('/')[0]
  const stripRoot =
    !!options.stripRootFor?.length &&
    !!first &&
    members.every(member => member.split('/')[0] === first) &&
    options.stripRootFor.every(member => member.split('/')[0] !== first)
  const extractionArgs = [
    ...archiveArgs,
    '-xf',
    normalizedArchive,
    '--no-same-owner',
    ...(stripRoot ? ['--strip-components', '1'] : []),
    '-C',
    normalizePath(directory),
  ]
  const configured = configurePreservedArchiveSelection({
    directory,
    extractionArgs,
    members,
    paths: options.paths,
  })
  await spawn('tar', extractionArgs, {
    env,
    timeout: TOOLCHAIN_ARCHIVE_TIMEOUT,
  })
  if (configured) {
    await extractPreservedArchiveLinkTargets({
      directory,
      env,
      extracted: configured.extracted,
      extractionArgs,
      members,
      selection: configured.selection,
    })
  }
  validatePreservedTree(directory)
}

export function selectPreservedArchiveMembers(
  members: readonly string[],
  paths: readonly string[],
): string[] {
  for (const requested of paths) {
    validateArchiveMember(requested)
  }
  const roots = new Set(
    members
      .filter(member => member.includes('/'))
      .map(member => member.slice(0, member.indexOf('/'))),
  )
  const root = roots.size === 1 ? roots.values().next().value : undefined
  return members.filter(member => {
    if (member.endsWith('/')) {
      return false
    }
    const relative =
      root && member.startsWith(`${root}/`)
        ? member.slice(root.length + 1)
        : member
    return paths.some(requested => {
      if (requested.endsWith('/')) {
        return relative.startsWith(requested)
      }
      if (relative === requested) {
        return true
      }
      const versionedPrefix = `${requested}-`
      return (
        relative.startsWith(versionedPrefix) &&
        /^\d+(?:\.\d+)*$/u.test(relative.slice(versionedPrefix.length))
      )
    })
  })
}

export async function installPreservedArchive(config: {
  url: string
  integrity: string
  directory: string
  binaries: readonly string[]
  prefixes?: readonly string[] | undefined
  requiredFiles?: readonly string[] | undefined
}): Promise<void> {
  const {
    url,
    integrity,
    directory,
    binaries,
    prefixes,
    requiredFiles = [],
  } = config
  const filesPresent = preservedRequiredFilesPresent(directory, requiredFiles)
  if (filesPresent && preservedBinariesPresent(directory, binaries)) {
    return
  }
  if (existsSync(directory)) {
    throw new Error(
      `Incomplete toolchain cache at ${directory}. Expected every required executable and file. Move this directory aside, then retry installation; the existing cache has been preserved.`,
    )
  }
  const parent = path.dirname(directory)
  mkdirSync(parent, { recursive: true })
  const stage = mkdtempSync(path.join(parent, '.toolchain-'))
  try {
    const archive = path.join(stage, 'archive.tar.xz')
    const extracted = path.join(stage, 'extracted')
    mkdirSync(extracted)
    await httpDownload(url, archive, {
      ...toolDownloadIntegrity(integrity),
      timeout: TOOLCHAIN_ARCHIVE_TIMEOUT,
    })
    await extractPreservedArchive(archive, extracted, {
      paths: prefixes
        ? [...binaries, ...prefixes, ...requiredFiles]
        : undefined,
      stripRootFor: binaries,
    })
    const entries = readdirSync(extracted)
    let root = extracted
    if (!preservedBinariesPresent(root, binaries) && entries.length === 1) {
      const candidate = path.join(extracted, entries[0]!)
      if (lstatSync(candidate).isDirectory()) {
        root = candidate
      }
    }
    validatePreservedTree(root)
    if (
      !preservedBinariesPresent(root, binaries) ||
      !preservedRequiredFilesPresent(root, requiredFiles)
    ) {
      throw new Error(
        `Incomplete toolchain archive for ${directory}. Restore all required compiler and coverage binaries.`,
      )
    }
    renameSync(root, directory)
  } finally {
    safeDeleteSync(stage, { allowedDirs: [parent] })
  }
}

export function preservedRequiredFilesPresent(
  directory: string,
  files: readonly string[],
): boolean {
  for (const name of files) {
    validateArchiveMember(name)
    if (normalizePath(name) !== name || name === '.') {
      throw new Error(
        'Invalid required archive file. Where: requiredFiles. Saw a directory or empty path segment; wanted a relative regular file. Fix: declare the literal archive file path.',
      )
    }
  }
  if (files.length === 0) {
    return true
  }
  try {
    if (
      !lstatSync(directory).isDirectory() ||
      lstatSync(directory).isSymbolicLink()
    ) {
      return false
    }
    const root = realpathSync(directory)
    return files.every(name => {
      const parts = normalizePath(name).split('/')
      let filename = directory
      for (let index = 0; index < parts.length; index += 1) {
        filename = path.join(filename, parts[index]!)
        const stat = lstatSync(filename)
        if (
          stat.isSymbolicLink() ||
          (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())
        ) {
          return false
        }
      }
      const relative = path.relative(root, realpathSync(filename))
      return (
        relative !== '..' &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative)
      )
    })
  } catch {
    return false
  }
}
