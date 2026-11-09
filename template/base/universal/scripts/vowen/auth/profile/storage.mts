import { Buffer } from 'node:buffer'
import {
  chmod,
  constants,
  lstat,
  mkdir,
  mkdtemp,
  open,
  rename,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { setTimeout } from 'node:timers/promises'

import { rm } from 'node:fs/promises'
import { credentialProfileDirectory } from '../../paths/auth.mts'

const LOCK_RETRY_MS = 25
const LOCK_TIMEOUT_MS = 15_000
export const MAX_CREDENTIAL_METADATA_BYTES = 1_048_576

export interface CredentialMetadataOptions {
  readonly stateRoot?: string | undefined
}

export async function readCredentialMetadata(
  filename: string,
  options: CredentialMetadataOptions = {},
): Promise<unknown | undefined> {
  const stateRoot = options.stateRoot ?? credentialProfileDirectory()
  assertCredentialStatePath(filename, stateRoot)
  if (!(await credentialStateDirectoriesAreSafe(filename, stateRoot))) {
    return undefined
  }
  const stat = await lstat(filename).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  })
  if (!stat) {
    return undefined
  }
  assertSafeRegularPath(stat, 'credential metadata')
  if (stat.size > MAX_CREDENTIAL_METADATA_BYTES) {
    throw new Error(
      'Credential metadata is too large. Where: credential metadata path. Saw a file larger than the safe limit. Fix: restore the metadata from a trusted setup operation.',
    )
  }
  const handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = await handle.stat()
    assertSafeRegularPath(opened, 'credential metadata')
    if (opened.size > MAX_CREDENTIAL_METADATA_BYTES) {
      throw new Error(
        'Credential metadata is too large. Where: credential metadata path. Saw a file larger than the safe limit. Fix: restore the metadata from a trusted setup operation.',
      )
    }
    return JSON.parse(await handle.readFile({ encoding: 'utf8' }))
  } finally {
    await handle.close()
  }
}

export async function withCredentialMetadataLock<T>(
  filename: string,
  operation: () => Promise<T>,
  options: CredentialMetadataOptions = {},
): Promise<T> {
  const stateRoot = options.stateRoot ?? credentialProfileDirectory()
  assertCredentialStatePath(filename, stateRoot)
  await ensureCredentialPrivateDirectory(path.dirname(filename), { stateRoot })
  const lockPath = `${filename}.lock`
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  for (;;) {
    try {
      await mkdir(lockPath, { mode: 0o700 })
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error
      }
      const stat = await lstat(lockPath).catch(lockError => {
        if ((lockError as NodeJS.ErrnoException).code === 'ENOENT') {
          return undefined
        }
        throw lockError
      })
      if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
        throw new Error(
          'Credential metadata lock is unsafe. Where: credential metadata lock. Saw a symlink or non-directory lock. Fix: remove the unsafe lock.',
        )
      }
      if (Date.now() >= deadline) {
        throw new Error(
          'Credential metadata lock is unavailable. Where: credential metadata lock. Saw an active lock after 15 seconds. Fix: wait for the operation to finish.',
        )
      }
      await setTimeout(LOCK_RETRY_MS)
    }
  }
  try {
    return await operation()
  } finally {
    await rm(lockPath, { recursive: true, force: true })
  }
}

export async function writeCredentialMetadata(
  filename: string,
  value: unknown,
  options: CredentialMetadataOptions = {},
): Promise<void> {
  const stateRoot = options.stateRoot ?? credentialProfileDirectory()
  await withCredentialMetadataLock(
    filename,
    async () => {
      await writeCredentialMetadataUnlocked(filename, value, { stateRoot })
    },
    { stateRoot },
  )
}

export async function ensureCredentialPrivateDirectory(
  directory: string,
  options: CredentialMetadataOptions = {},
): Promise<void> {
  const stateRoot = options.stateRoot ?? credentialProfileDirectory()
  assertCredentialStatePath(
    path.join(directory, '.credential-directory'),
    stateRoot,
  )
  const root = path.resolve(stateRoot)
  const relative = path.relative(root, path.resolve(directory))
  const directories = [root]
  let current = root
  const segments = relative.split(path.sep).filter(Boolean)
  for (let index = 0, { length } = segments; index < length; index += 1) {
    const segment = segments[index]!
    current = path.join(current, segment)
    directories.push(current)
  }
  for (let index = 0, { length } = directories; index < length; index += 1) {
    const candidate = directories[index]!
    await ensureCredentialPrivateDirectoryAt(candidate)
  }
}

export async function writeCredentialMetadataUnlocked(
  filename: string,
  value: unknown,
  options: CredentialMetadataOptions = {},
): Promise<void> {
  const stateRoot = options.stateRoot ?? credentialProfileDirectory()
  assertCredentialStatePath(filename, stateRoot)
  await ensureCredentialPrivateDirectory(path.dirname(filename), { stateRoot })
  const existing = await lstat(filename).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  })
  if (existing) {
    assertSafeRegularPath(existing, 'credential metadata')
  }
  const rendered = `${JSON.stringify(value)}\n`
  if (Buffer.byteLength(rendered, 'utf8') > MAX_CREDENTIAL_METADATA_BYTES) {
    throw new Error(
      'Credential metadata is too large. Where: credential metadata write. Saw content larger than the safe limit. Fix: store only bounded metadata.',
    )
  }
  const stagingDirectory = await mkdtemp(
    path.join(path.dirname(filename), '.state-'),
  )
  const temporaryPath = path.join(stagingDirectory, 'record.json')
  try {
    await writeFile(temporaryPath, rendered, { mode: 0o600 })
    await chmod(temporaryPath, 0o600)
    await rename(temporaryPath, filename)
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true })
  }
}

function assertCredentialStatePath(filename: string, stateRoot: string): void {
  const root = path.resolve(stateRoot)
  const relative = path.relative(root, path.resolve(filename))
  if (
    !relative ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(
      'Credential metadata path is invalid. Where: credential metadata path. Saw a path outside private credential state. Fix: use a path returned by paths/auth.mts.',
    )
  }
}

async function credentialStateDirectoriesAreSafe(
  filename: string,
  stateRoot: string,
): Promise<boolean> {
  const root = path.resolve(stateRoot)
  const relative = path.relative(root, path.resolve(path.dirname(filename)))
  const directories = [root]
  let current = root
  const segments = relative.split(path.sep).filter(Boolean)
  for (let index = 0, { length } = segments; index < length; index += 1) {
    const segment = segments[index]!
    current = path.join(current, segment)
    directories.push(current)
  }
  for (let index = 0, { length } = directories; index < length; index += 1) {
    const directory = directories[index]!
    const stat = await lstat(directory).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined
      }
      throw error
    })
    if (!stat) {
      return false
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(
        'Credential metadata directory is unsafe. Where: credential metadata path. Saw a symlink or non-directory. Fix: restore the private credential state directory.',
      )
    }
    assertSafePrivatePath(stat, 'credential metadata directory')
  }
  return true
}

async function ensureCredentialPrivateDirectoryAt(
  directory: string,
): Promise<void> {
  const existing = await lstat(directory).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  })
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new Error(
        'Credential metadata directory is unsafe. Where: credential metadata path. Saw a symlink or non-directory. Fix: restore the private credential state directory.',
      )
    }
    assertSafePrivatePath(existing, 'credential metadata directory')
    return
  }
  let created = false
  try {
    await mkdir(directory, { mode: 0o700, recursive: true })
    created = true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error
    }
  }
  const stat = await lstat(directory)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(
      'Credential metadata directory is unsafe. Where: credential metadata path. Saw a symlink or non-directory. Fix: restore the private credential state directory.',
    )
  }
  assertSafePrivatePath(stat, 'credential metadata directory')
  if (created) {
    await chmod(directory, 0o700)
  }
}

function assertSafeRegularPath(
  stat: {
    isFile(): boolean
    isSymbolicLink(): boolean
    mode: number
    uid: number
  },
  name: string,
): void {
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(
      `Credential ${name} is unsafe. Where: credential metadata path. Saw a symlink or non-file. Fix: restore the private metadata file.`,
    )
  }
  assertSafePrivatePath(stat, name)
}

function assertSafePrivatePath(
  stat: { mode: number; uid: number },
  name: string,
): void {
  if ((stat.mode & 0o077) !== 0) {
    throw new Error(
      `Credential ${name} permissions are unsafe. Where: credential metadata path. Saw group or other access. Fix: set private permissions.`,
    )
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new Error(
      `Credential ${name} owner is unsafe. Where: credential metadata path. Saw a different owner. Fix: restore ownership to the current local user.`,
    )
  }
}
