import fs from 'node:fs/promises'
import path from 'node:path'

import { normalizePath } from '../paths/normalize.mts'

import type { WorktreeCommand } from './safety.mts'

export interface WorktreeSubmoduleRemovalConfig {
  readonly candidatePath: string
  readonly deadline: number
  readonly run: WorktreeCommand
}

interface SubmoduleDeclaration {
  readonly name: string
  readonly relative: string
  readonly ref: string
  readonly url: string
}

interface VerifiedClone {
  readonly declaration: SubmoduleDeclaration
  readonly directory: string
  readonly metadata: string | undefined
  readonly remoteNames: readonly string[]
}

interface Inspection {
  readonly config: WorktreeSubmoduleRemovalConfig
  readonly root: string
  readonly modules: string
  nodes: number
}

const MAX_INSPECTION_NODES = 50_000
export const WORKTREE_SUBMODULE_HISTORY_LIMIT = 64
// Git object IDs are lowercase hexadecimal SHA-1 or SHA-256 values.
const OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u

function requireSafe(condition: unknown): asserts condition {
  if (!condition) {
    throw new Error('Worktree submodule removal safety could not be verified.')
  }
}

function within(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

async function output(
  config: WorktreeSubmoduleRemovalConfig,
  args: readonly string[],
  cwd = config.candidatePath,
): Promise<string> {
  requireSafe(Date.now() < config.deadline)
  const result = await config.run(args, cwd)
  requireSafe(result.code === 0 && Date.now() < config.deadline)
  return result.stdout
}

async function realDirectory(directory: string): Promise<string> {
  const stat = await fs.lstat(directory)
  requireSafe(stat.isDirectory() && !stat.isSymbolicLink())
  return fs.realpath(directory)
}

async function containedDirectory(
  parent: string,
  directory: string,
): Promise<string> {
  requireSafe(within(parent, directory))
  const relative = normalizePath(path.relative(parent, directory))
  const segments = relative.split('/')
  let current = parent
  for (let index = 0, { length } = segments; index < length; index += 1) {
    current = path.join(current, segments[index]!)
    requireSafe((await realDirectory(current)) === current)
  }
  return current
}

function inspectNode(inspection: Inspection): void {
  inspection.nodes += 1
  requireSafe(
    inspection.nodes <= MAX_INSPECTION_NODES &&
      Date.now() < inspection.config.deadline,
  )
}

async function assertNoGitlinks(
  config: WorktreeSubmoduleRemovalConfig,
  cwd: string,
): Promise<void> {
  const raw = await output(config, ['ls-files', '--stage', '-z'], cwd)
  requireSafe(!raw || raw.endsWith('\0'))
  const entries = raw.split('\0').filter(Boolean)
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const entry = entries[index]!
    requireSafe(/^(?:100644|100755|120000) [a-f0-9]{40,64} 0\t.+$/u.test(entry))
  }
}

function isRemoteUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'ssh:') &&
      Boolean(parsed.hostname)
    )
  } catch {
    // SCP URLs name a user, network host, and nonempty repository path.
    return /^[^\s/:@]+@[^\s/:]+:[^\s]+$/u.test(value)
  }
}

function readDeclarations(raw: string): SubmoduleDeclaration[] {
  requireSafe(raw.endsWith('\0'))
  const values = new Map<
    string,
    {
      relative?: string | undefined
      ref?: string | undefined
      url?: string | undefined
    }
  >()
  const rows = raw.split('\0').filter(Boolean)
  for (let index = 0, { length } = rows; index < length; index += 1) {
    const row = rows[index]!
    const separator = row.indexOf('\n')
    requireSafe(separator > 0)
    const key = row.slice(0, separator)
    const value = row.slice(separator + 1)
    // Preserve the complete subsection name before a supported setting suffix.
    const match = /^submodule\.(.+)\.(path|ref|url)$/u.exec(key)
    requireSafe(match)
    const name = match[1]!
    const declaration = values.get(name) ?? {}
    const field =
      match[2] === 'path' ? 'relative' : match[2] === 'url' ? 'url' : 'ref'
    requireSafe(declaration[field] === undefined)
    declaration[field] = value
    values.set(name, declaration)
  }
  const declarations: SubmoduleDeclaration[] = []
  const paths = new Set<string>()
  for (const [name, { relative, ref, url }] of values) {
    requireSafe(
      relative && ref && OBJECT_ID.test(ref) && url && isRemoteUrl(url),
    )
    requireSafe(
      relative === normalizePath(relative) &&
        /^upstream\/[^/.][^/]*$/u.test(normalizePath(relative)) &&
        !relative.includes('\\') &&
        !paths.has(relative),
    )
    paths.add(relative)
    declarations.push({ name, relative, ref, url })
  }
  requireSafe(declarations.length > 0)
  return declarations
}

async function inspectCloneFiles(
  inspection: Inspection,
  clone: string,
): Promise<void> {
  const pending = [clone]
  while (pending.length) {
    const directory = pending.pop()!
    inspectNode(inspection)
    const entries = await fs.readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      inspectNode(inspection)
      if (entry.name === '.git') {
        requireSafe(directory === clone)
      } else if (entry.isDirectory()) {
        pending.push(path.join(directory, entry.name))
      }
    }
  }
}

async function inspectClone(
  inspection: Inspection,
  declaration: SubmoduleDeclaration,
): Promise<VerifiedClone | undefined> {
  const { config, root, modules } = inspection
  try {
    const metadata = await fs.lstat(path.join(root, declaration.relative))
    requireSafe(metadata.isDirectory() && !metadata.isSymbolicLink())
  } catch (error) {
    requireSafe((error as NodeJS.ErrnoException).code === 'ENOENT')
    return undefined
  }
  const clone = await containedDirectory(
    root,
    path.join(root, declaration.relative),
  )
  const marker = path.join(clone, '.git')
  const markerStat = await fs.lstat(marker)
  requireSafe(!markerStat.isSymbolicLink())
  const facts = (
    await output(
      config,
      [
        'rev-parse',
        '--path-format=absolute',
        '--show-toplevel',
        '--absolute-git-dir',
        '--git-common-dir',
        'HEAD',
      ],
      clone,
    )
  )
    .trim()
    .split(/\r?\n/u)
  requireSafe(facts.length === 4 && facts[3] === declaration.ref)
  requireSafe((await fs.realpath(facts[0]!)) === clone)
  const gitdir = await realDirectory(facts[1]!)
  requireSafe((await fs.realpath(facts[2]!)) === gitdir)
  if (markerStat.isDirectory()) {
    requireSafe(gitdir === marker)
  } else {
    requireSafe(markerStat.isFile())
    requireSafe(gitdir === path.join(modules, declaration.name))
    await containedDirectory(modules, gitdir)
  }
  for (const markerName of [
    'index.lock',
    'MERGE_HEAD',
    'REBASE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply',
    'modules',
    'worktrees',
  ]) {
    try {
      // oxlint-disable-next-line vowen/prefer-exists-sync -- access errors
      await fs.lstat(path.join(gitdir, markerName))
      requireSafe(false)
    } catch (error) {
      requireSafe((error as NodeJS.ErrnoException).code === 'ENOENT')
    }
  }
  await assertNoGitlinks(config, clone)
  requireSafe(
    !(await output(
      config,
      [
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--ignored=matching',
        '--ignore-submodules=none',
      ],
      clone,
    )),
  )
  await inspectCloneFiles(inspection, clone)
  const remoteNames = await inspectRemotes({
    ...config,
    clone,
    expectedUrl: declaration.url,
  })
  return {
    declaration,
    directory: clone,
    metadata: markerStat.isFile() ? gitdir : undefined,
    remoteNames,
  }
}

async function inspectRemotes(
  config: WorktreeSubmoduleRemovalConfig & {
    clone: string
    expectedUrl: string
  },
): Promise<string[]> {
  const { clone, expectedUrl } = config
  requireSafe(Date.now() < config.deadline)
  const result = await config.run(
    ['config', '--null', '--get-regexp', '^remote\\..*\\.url$'],
    clone,
  )
  requireSafe(Date.now() < config.deadline)
  requireSafe(result.code === 0 && result.stdout.endsWith('\0'))
  const names: string[] = []
  const rows = result.stdout.split('\0').filter(Boolean)
  for (let index = 0, { length } = rows; index < length; index += 1) {
    const row = rows[index]!
    const separator = row.indexOf('\n')
    const match = /^remote\.([A-Za-z0-9_.-]+)\.url$/u.exec(
      row.slice(0, separator),
    )
    requireSafe(separator > 0 && match)
    if (row.slice(separator + 1) === expectedUrl) {
      names.push(match[1]!)
    }
  }
  requireSafe(names.length > 0)
  return names
}

async function inspectCloneHistory(
  config: WorktreeSubmoduleRemovalConfig,
  clone: VerifiedClone,
  clones: readonly VerifiedClone[],
): Promise<void> {
  const peers = clones.filter(
    peer => peer !== clone && peer.declaration.url === clone.declaration.url,
  )
  const pins = [clone.declaration.ref]
  for (let index = 0, { length } = peers; index < length; index += 1) {
    const ref = peers[index]!.declaration.ref
    requireSafe(Date.now() < config.deadline)
    const resolved = await config.run(
      ['rev-parse', '--verify', `${ref}^{commit}`],
      clone.directory,
    )
    requireSafe(Date.now() < config.deadline)
    if (resolved.code === 0 && resolved.stdout.trim() === ref) {
      pins.push(ref)
    }
  }
  for (let index = 0; index <= WORKTREE_SUBMODULE_HISTORY_LIMIT; index += 1) {
    const commit = (
      await output(
        config,
        [
          'rev-list',
          '--max-count=1',
          '--all',
          '--reflog',
          '--not',
          ...pins,
          ...clone.remoteNames.map(name => `--remotes=${name}`),
        ],
        clone.directory,
      )
    ).trim()
    if (!commit) {
      return
    }
    requireSafe(
      index < WORKTREE_SUBMODULE_HISTORY_LIMIT &&
        OBJECT_ID.test(commit) &&
        !pins.includes(commit),
    )
    requireSafe(await isRetainedByPeerPin(config, commit, peers))
    pins.push(commit)
  }
}

async function isRetainedByPeerPin(
  config: WorktreeSubmoduleRemovalConfig,
  commit: string,
  peers: readonly VerifiedClone[],
): Promise<boolean> {
  for (let index = 0, { length } = peers; index < length; index += 1) {
    const peer = peers[index]!
    requireSafe(Date.now() < config.deadline)
    const proof = await config.run(
      ['merge-base', '--is-ancestor', commit, peer.declaration.ref],
      peer.directory,
    )
    requireSafe(Date.now() < config.deadline)
    requireSafe((proof.code === 0 || proof.code === 1) && !proof.stdout.trim())
    if (proof.code === 0) {
      return true
    }
  }
  return false
}

async function inspectPrivateMetadata(
  inspection: Inspection,
  repositories: ReadonlySet<string>,
): Promise<void> {
  const pending = [inspection.modules]
  while (pending.length) {
    const directory = pending.pop()!
    inspectNode(inspection)
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      inspectNode(inspection)
      const child = path.join(directory, entry.name)
      requireSafe(entry.isDirectory() && !entry.isSymbolicLink())
      if (!repositories.has(child)) {
        requireSafe(
          [...repositories].some(repository => within(child, repository)),
        )
        pending.push(child)
      }
    }
  }
}

export async function inspectWorktreeSubmoduleRemoval(
  config: WorktreeSubmoduleRemovalConfig,
): Promise<'ordinary' | 'force' | 'unsafe'> {
  try {
    requireSafe(Date.now() < config.deadline)
    const root = await realDirectory(config.candidatePath)
    const facts = (
      await output(config, [
        'rev-parse',
        '--path-format=absolute',
        '--absolute-git-dir',
        '--git-common-dir',
      ])
    )
      .trim()
      .split(/\r?\n/u)
    requireSafe(facts.length === 2)
    const gitdir = await realDirectory(facts[0]!)
    const common = await realDirectory(facts[1]!)
    const privateRoot = path.join(common, 'worktrees')
    requireSafe(path.dirname(gitdir) === privateRoot)
    await containedDirectory(common, gitdir)
    const modules = path.join(gitdir, 'modules')
    try {
      await containedDirectory(gitdir, modules)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return 'ordinary'
      }
      throw error
    }
    if (!(await fs.readdir(modules)).length) {
      return 'ordinary'
    }
    await assertNoGitlinks(config, root)
    const declarations = readDeclarations(
      await output(config, [
        'config',
        '--file',
        '.gitmodules',
        '--null',
        '--get-regexp',
        '^submodule\\..*\\.(path|ref|url)$',
      ]),
    )
    const upstream = await containedDirectory(root, path.join(root, 'upstream'))
    const declaredPaths = new Set(
      declarations.map(entry => path.join(root, entry.relative)),
    )
    for (const entry of await fs.readdir(upstream)) {
      requireSafe(declaredPaths.has(path.join(upstream, entry)))
    }
    const inspection: Inspection = { config, root, modules, nodes: 0 }
    const repositories = new Set<string>()
    const clones: VerifiedClone[] = []
    for (const declaration of declarations) {
      const clone = await inspectClone(inspection, declaration)
      if (clone) {
        clones.push(clone)
        if (clone.metadata) {
          requireSafe(!repositories.has(clone.metadata))
          repositories.add(clone.metadata)
        }
      }
    }
    requireSafe(repositories.size > 0)
    await inspectPrivateMetadata(inspection, repositories)
    for (let index = 0, { length } = clones; index < length; index += 1) {
      await inspectCloneHistory(config, clones[index]!, clones)
    }
    requireSafe(Date.now() < config.deadline)
    return 'force'
  } catch {
    return 'unsafe'
  }
}
