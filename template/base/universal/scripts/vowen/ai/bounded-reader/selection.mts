import crypto from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { READER_MAX_INPUT_BYTES } from './types.mts'
import type { ReaderSource } from './types.mts'

export interface ReaderExclusion {
  path: string
  reason: string
  resolvedPath: string
}

export interface ReaderSelectionInput {
  repository: string
  paths: readonly string[]
  approve?:
    | ((exclusions: readonly ReaderExclusion[]) => Promise<boolean>)
    | undefined
}

interface Candidate {
  path: string
  absolute: string
  resolved: string
  identity: string
  ignorePath: string
}

interface Snapshot {
  repository: string
  candidate: Candidate
  exclusions: string[]
}

const snapshots = new WeakMap<ReaderSource, Snapshot>()
const excludedSegments = new Set([
  '.cache',
  '.git',
  '.next',
  '.nuxt',
  '.parcel-cache',
  '.repo-map',
  '.swc',
  '.turbo',
  '.vitiate',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
  'submodules',
  'target',
  'tmp',
  'upstream',
])

export class ReaderSelectionError extends Error {
  readonly code: string

  constructor(code: string) {
    super(
      `Reader selection failed (${code}). Check the selected paths and retry.`,
    )
    this.name = 'ReaderSelectionError'
    this.code = code
  }
}

function gitOutput(
  repository: string,
  args: string[],
  accepted = [0],
  input?: string | undefined,
): string {
  const result = spawnSync('git', ['-C', repository, ...args], {
    encoding: 'utf8',
    input,
    maxBuffer: 1_048_576,
    timeout: 10_000,
  })
  if (result.error || !accepted.includes(result.status ?? -1)) {
    throw new ReaderSelectionError('READER_GIT_FAILED')
  }
  return result.stdout ?? ''
}

function insideRepository(repository: string, filename: string): boolean {
  const relative = normalizePath(path.relative(repository, filename))
  return (
    relative !== '..' &&
    !relative.startsWith('../') &&
    !path.isAbsolute(relative)
  )
}

async function submoduleRoots(repository: string): Promise<string[]> {
  const roots: string[] = []
  const gitlinks = gitOutput(repository, ['ls-files', '--stage', '-z']).split(
    '\0',
  )
  for (let index = 0, { length } = gitlinks; index < length; index += 1) {
    const entry = gitlinks[index]!
    if (entry.startsWith('160000 ')) {
      roots.push(path.resolve(repository, entry.slice(entry.indexOf('\t') + 1)))
    }
  }
  const modules = path.join(repository, '.gitmodules')
  try {
    const metadata = await lstat(modules)
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new ReaderSelectionError('READER_SUBMODULE_METADATA')
    }
    const entries = gitOutput(
      repository,
      [
        'config',
        '--no-includes',
        '--null',
        '--file',
        modules,
        '--get-regexp',
        '^submodule\\..*\\.path$',
      ],
      [0, 1],
    )
    const moduleEntries = entries.split('\0')
    for (
      let index = 0, { length } = moduleEntries;
      index < length;
      index += 1
    ) {
      const entry = moduleEntries[index]!
      const newline = entry.indexOf('\n')
      if (newline !== -1) {
        roots.push(path.resolve(repository, entry.slice(newline + 1)))
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }
  return roots
}

async function lexicalIgnorePath(
  repository: string,
  filename: string,
): Promise<string> {
  let current = filename
  let ignored = filename
  while (insideRepository(repository, current) && current !== repository) {
    if ((await lstat(current)).isSymbolicLink()) {
      ignored = current
    }
    current = path.dirname(current)
  }
  return ignored
}

async function inspectCandidate(
  repository: string,
  filename: string,
): Promise<Candidate> {
  const absolute = path.resolve(repository, filename)
  const resolved = await realpath(absolute)
  const metadata = await stat(resolved)
  if (!metadata.isFile()) {
    throw new ReaderSelectionError('READER_NOT_REGULAR')
  }
  return {
    path: normalizePath(path.relative(repository, absolute)),
    absolute,
    resolved,
    ignorePath: await lexicalIgnorePath(repository, absolute),
    identity: `${metadata.dev}:${metadata.ino}:${metadata.size}:${metadata.mtimeMs}:${metadata.ctimeMs}`,
  }
}

function exclusionReasons(
  repository: string,
  candidate: Candidate,
  modules: string[],
): string[] {
  const reasons = new Set<string>()
  for (const filename of new Set([candidate.absolute, candidate.resolved])) {
    if (!insideRepository(repository, filename)) {
      reasons.add('outside repository')
    }
    if (
      normalizePath(path.relative(repository, filename))
        .split('/')
        .some(segment => excludedSegments.has(segment))
    ) {
      reasons.add('excluded directory')
    }
    if (modules.some(root => insideRepository(root, filename))) {
      reasons.add('registered submodule')
    }
    if (
      insideRepository(repository, filename) &&
      !modules.some(root => insideRepository(root, filename))
    ) {
      const output = gitOutput(
        repository,
        ['check-ignore', '--no-index', '-v', '-z', '--stdin'],
        [0, 1],
        `${filename === candidate.absolute ? candidate.ignorePath : filename}\0`,
      )
      const { 0: ignoreFile, 1: line, 2: pattern } = output.split('\0')
      if (pattern && !pattern.startsWith('!')) {
        reasons.add(`gitignored path (${ignoreFile}:${line}: ${pattern})`)
      }
    }
  }
  return [...reasons].toSorted()
}

async function readCandidate(
  candidate: Candidate,
  budget: number,
): Promise<string> {
  const handle = await open(
    candidate.resolved,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    // oxlint-disable-next-line keel/prefer-exists-sync -- needs identity
    const metadata = await handle.stat()
    const identity = `${metadata.dev}:${metadata.ino}:${metadata.size}:${metadata.mtimeMs}:${metadata.ctimeMs}`
    if (
      !metadata.isFile() ||
      identity !== candidate.identity ||
      (await realpath(candidate.absolute)) !== candidate.resolved
    ) {
      throw new ReaderSelectionError('READER_SOURCE_CHANGED')
    }
    if (metadata.size > budget) {
      throw new ReaderSelectionError('READER_INPUT_TOO_LARGE')
    }
    const buffer = Buffer.alloc(budget + 1)
    let length = 0
    while (length < buffer.length) {
      const result = await handle.read(
        buffer,
        length,
        buffer.length - length,
        length,
      )
      if (!result.bytesRead) {
        break
      }
      length += result.bytesRead
    }
    if (length > budget) {
      throw new ReaderSelectionError('READER_INPUT_TOO_LARGE')
    }
    const current = await inspectCandidate(
      path.dirname(candidate.absolute),
      candidate.absolute,
    )
    // oxlint-disable-next-line keel/prefer-exists-sync -- needs timestamps
    const after = await handle.stat()
    if (
      current.resolved !== candidate.resolved ||
      current.identity !== candidate.identity ||
      after.size !== metadata.size ||
      after.mtimeMs !== metadata.mtimeMs ||
      after.ctimeMs !== metadata.ctimeMs
    ) {
      throw new ReaderSelectionError('READER_SOURCE_CHANGED')
    }
    const bytes = buffer.subarray(0, length)
    if (bytes.includes(0)) {
      throw new ReaderSelectionError('READER_BINARY_SOURCE')
    }
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        bytes,
      )
    } catch {
      throw new ReaderSelectionError('READER_BINARY_SOURCE')
    }
  } finally {
    await handle.close()
  }
}

export async function selectReaderSources(
  config: ReaderSelectionInput,
): Promise<{
  repository: string
  sources: ReaderSource[]
  exclusions: ReaderExclusion[]
}> {
  const opts = { __proto__: null, ...config } as typeof config
  const repository = await realpath(opts.repository)
  const modules = await submoduleRoots(repository)
  const candidates: Candidate[] = []
  const exclusions: ReaderExclusion[] = []
  const reasons = new Map<string, string[]>()
  let budget = READER_MAX_INPUT_BYTES
  for (const filename of new Set(opts.paths)) {
    if (filename.includes('\0')) {
      throw new ReaderSelectionError('READER_INVALID_PATH')
    }
    const candidate = await inspectCandidate(repository, filename)
    budget -= Buffer.byteLength(candidate.path)
    if (budget < 0) {
      throw new ReaderSelectionError('READER_INPUT_TOO_LARGE')
    }
    candidates.push(candidate)
    const denied = exclusionReasons(repository, candidate, modules)
    reasons.set(candidate.path, denied)
    if (denied.length) {
      exclusions.push({
        path: candidate.path,
        resolvedPath: candidate.resolved,
        reason: denied.join('; '),
      })
    }
  }
  if (
    exclusions.length &&
    (!opts.approve ||
      !(await opts.approve(exclusions.map(entry => ({ ...entry })))))
  ) {
    return { repository, sources: [], exclusions }
  }
  const currentModules = await submoduleRoots(repository)
  const sources: ReaderSource[] = []
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const candidate = candidates[i]!
    const current = await inspectCandidate(repository, candidate.absolute)
    if (
      current.identity !== candidate.identity ||
      current.resolved !== candidate.resolved ||
      JSON.stringify(exclusionReasons(repository, current, currentModules)) !==
        JSON.stringify(reasons.get(candidate.path))
    ) {
      throw new ReaderSelectionError('READER_SOURCE_CHANGED')
    }
    const content = await readCandidate(candidate, budget)
    budget -= Buffer.byteLength(content)
    const source = {
      path: candidate.path,
      content,
      sha256: crypto.createHash('sha256').update(content).digest('hex'),
    }
    sources.push(source)
    snapshots.set(source, {
      repository,
      candidate,
      exclusions: reasons.get(candidate.path)!,
    })
  }
  return { repository, sources, exclusions: [] }
}

export async function revalidateReaderSources(
  repository: string,
  sources: readonly ReaderSource[],
): Promise<boolean> {
  try {
    const resolvedRepository = await realpath(repository)
    const modules = await submoduleRoots(resolvedRepository)
    for (const source of sources) {
      const snapshot = snapshots.get(source)
      if (!snapshot || snapshot.repository !== resolvedRepository) {
        return false
      }
      const current = await inspectCandidate(
        resolvedRepository,
        snapshot.candidate.absolute,
      )
      if (
        current.identity !== snapshot.candidate.identity ||
        current.resolved !== snapshot.candidate.resolved ||
        JSON.stringify(
          exclusionReasons(resolvedRepository, current, modules),
        ) !== JSON.stringify(snapshot.exclusions)
      ) {
        return false
      }
      const content = await readCandidate(current, READER_MAX_INPUT_BYTES)
      if (
        source.path !== current.path ||
        source.content !== content ||
        source.sha256 !==
          crypto.createHash('sha256').update(content).digest('hex')
      ) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}
