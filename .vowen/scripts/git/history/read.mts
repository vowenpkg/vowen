import crypto from 'node:crypto'
import childProcess from 'node:child_process'
import util from 'node:util'
import os from 'node:os'
import { safeProcessEnv } from '../../env/rewire.mts'

import { isReleaseTagName } from '../../../../template/base/universal/.git-hooks/_shared/push/release-tags.mts'
import type { HistoryChange } from './group.mts'
import type { HistoryCommit } from './release-boundary.mts'
import type { HistoryReleaseTag } from './release-boundary.mts'
import { assertHistoryRemoteDestination } from './remote.mts'

export const HISTORY_READ_MAX_BUFFER_BYTES = 64 * 1024 * 1024
const HISTORY_READ_TIMEOUT_MS = 120_000
const execHistoryGit = util.promisify(childProcess.execFile)

export interface RepositoryHistoryContext {
  readonly repoRoot: string
  readonly repository: string
  readonly branch: string
}

export interface HistoryReadGitConfig {
  readonly cwd: string
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly maxBuffer: number
  readonly timeout: number
}

export interface HistoryReadGitResult {
  readonly code: number
  readonly stdout: string | Buffer
  readonly stderr: string | Buffer
}

export interface HistoryReadGitRunner {
  (
    args: readonly string[],
    config: HistoryReadGitConfig,
  ): Promise<HistoryReadGitResult>
}

export interface RepositoryHistorySnapshot {
  readonly repository: string
  readonly remote: string
  readonly branch: string
  readonly tip: string
  readonly remoteTip: string
  readonly commits: readonly HistoryChange[]
  readonly tags: readonly HistoryReleaseTag[]
  readonly shallow: false
  readonly tagsVerified: true
}

interface RemoteReleaseTag {
  readonly name: string
  readonly objectSha: string
  readonly commitSha?: string | undefined
}

type CommitMetadata = Pick<HistoryChange, 'sha' | 'tree' | 'author' | 'message'>

export async function runHistoryReadGitProcess(
  args: readonly string[],
  config: HistoryReadGitConfig,
): Promise<HistoryReadGitResult> {
  const result = await execHistoryGit('git', [...args], {
    cwd: config.cwd,
    env: config.env,
    timeout: config.timeout,
    maxBuffer: config.maxBuffer,
    encoding: 'utf8',
  })
  return { code: 0, stdout: result.stdout, stderr: result.stderr }
}

async function readHistoryGit(
  args: readonly string[],
  context: RepositoryHistoryContext,
  runner: HistoryReadGitRunner,
  maxBuffer: number,
): Promise<string> {
  const result = await runner(args, {
    cwd: context.repoRoot,
    env: {
      ...safeProcessEnv(),
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_GRAFT_FILE: os.devNull,
    },
    maxBuffer,
    timeout: HISTORY_READ_TIMEOUT_MS,
  })
  if (result.code !== 0) {
    throw new Error(
      `Repository history read failed: git ${args.join(' ')} returned ${result.code}.`,
    )
  }
  return String(result.stdout)
}

function validObjectId(value: string): boolean {
  // Match 40-character SHA-1 or 64-character SHA-256 hexadecimal object IDs.
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value)
}

function validRepository(repository: string): boolean {
  // Match one owner/name pair with only GitHub slug characters.
  const match = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/u.exec(repository)
  return (
    match !== null &&
    match[1] !== '.' &&
    match[1] !== '..' &&
    match[2] !== '.' &&
    match[2] !== '..'
  )
}

function parseRemoteHead(output: string, ref: string): string {
  const lines = output.trim().split(/\r?\n/).filter(Boolean)
  if (lines.length !== 1) {
    throw new Error('Remote default branch did not resolve to one commit.')
  }
  // Capture an object ID followed by the advertised ref name.
  const match = /^([a-f0-9]{40}|[a-f0-9]{64})\t(.+)$/u.exec(lines[0]!)
  if (!match || match[2] !== ref) {
    throw new Error('Remote default branch response is invalid.')
  }
  return match[1]!
}

function normalizeRemoteTagListing(output: string): string {
  const lines = output.split(/\r?\n/).filter(Boolean)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    // Match an object ID followed by a non-empty tag ref name.
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})\trefs\/tags\/\S+$/u.test(line)) {
      throw new Error('Remote release tag listing is invalid.')
    }
  }
  return lines.toSorted().join('\n')
}

function parseRemoteReleaseTags(output: string): Map<string, RemoteReleaseTag> {
  const tags = new Map<string, RemoteReleaseTag>()
  const lines = output.split(/\r?\n/).filter(Boolean)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    // Capture the object ID, tag name, and optional peeled commit marker.
    const match =
      /^([a-f0-9]{40}|[a-f0-9]{64})\trefs\/tags\/(\S+?)(\^\{\})?$/u.exec(line)
    if (!match) {
      throw new Error('Remote release tag listing is invalid.')
    }
    const [, sha, name, peeled] = match
    if (!isReleaseTagName(name!)) {
      continue
    }
    const previous = tags.get(name!)
    if (peeled) {
      tags.set(name!, {
        name: name!,
        objectSha: previous?.objectSha ?? sha!,
        commitSha: sha!,
      })
    } else {
      tags.set(name!, {
        name: name!,
        objectSha: sha!,
        ...(previous?.commitSha ? { commitSha: previous.commitSha } : {}),
      })
    }
  }
  return tags
}

function parseCommitGraph(output: string): HistoryCommit[] {
  const commits: HistoryCommit[] = []
  const lines = output.split(/\r?\n/).filter(Boolean)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    const [sha, ...parents] = line.split(' ')
    if (
      !sha ||
      !validObjectId(sha) ||
      parents.some(parent => !validObjectId(parent))
    ) {
      throw new Error('Commit graph output is invalid.')
    }
    commits.push({ sha, parents })
  }
  const known = new Set(commits.map(commit => commit.sha))
  if (
    commits.some(commit => commit.parents.some(parent => !known.has(parent)))
  ) {
    throw new Error('Commit graph is incomplete.')
  }
  return commits
}

function parseCommitMetadata(output: string): Map<string, CommitMetadata> {
  const fields = output.split('\0')
  const metadata = new Map<string, CommitMetadata>()
  for (let index = 0; index + 3 < fields.length; index += 4) {
    const sha = fields[index]!.replace(/^\r?\n+/u, '')
    const tree = fields[index + 1]!
    const author = fields[index + 2]!
    const message = fields[index + 3]!
    if (!validObjectId(sha) || !validObjectId(tree) || metadata.has(sha)) {
      throw new Error('Commit metadata output is invalid.')
    }
    metadata.set(sha, { sha, tree, author, message })
  }
  return metadata
}

function parsePrivateTagRefs(
  output: string,
  namespace: string,
): Map<string, { ref: string; objectSha: string }> {
  const tags = new Map<string, { ref: string; objectSha: string }>()
  const lines = output.split(/\r?\n/).filter(Boolean)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    const fields = line.split('\0')
    const { 0: ref, 1: objectSha } = fields
    const prefix = `refs/vowen/history/${namespace}/tags/`
    if (!ref?.startsWith(prefix) || !objectSha || !validObjectId(objectSha)) {
      throw new Error('Fetched release tag data is invalid.')
    }
    const name = ref.slice(prefix.length)
    tags.set(name, {
      ref,
      objectSha,
    })
  }
  return tags
}

async function readVerifiedFetchedTags(
  remoteTags: Map<string, RemoteReleaseTag>,
  namespace: string,
  read: (args: readonly string[]) => Promise<string>,
): Promise<HistoryReleaseTag[]> {
  const privateRefsOutput = await read([
    'for-each-ref',
    '--format=%(refname)%00%(objectname)',
    `refs/vowen/history/${namespace}/tags`,
  ])
  const localTags = parsePrivateTagRefs(privateRefsOutput, namespace)
  if (localTags.size !== remoteTags.size) {
    throw new Error('Fetched release tags do not match the remote listing.')
  }
  const fetchedTags: HistoryReleaseTag[] = []
  for (const [name, remoteTag] of remoteTags) {
    const localTag = localTags.get(name)
    if (!localTag || localTag.objectSha !== remoteTag.objectSha) {
      throw new Error('Fetched release tag object does not match the remote.')
    }
    const commitSha = (
      await read(['rev-parse', '--verify', `${localTag.ref}^{commit}`])
    ).trim()
    if (
      !validObjectId(commitSha) ||
      (remoteTag.commitSha && remoteTag.commitSha !== commitSha)
    ) {
      throw new Error('Release tag does not resolve to its verified commit.')
    }
    fetchedTags.push({ ref: name, objectSha: localTag.objectSha, commitSha })
  }
  return fetchedTags
}

async function readVerifiedHistoryTags(
  remote: string,
  ref: string,
  tip: string,
  namespace: string,
  read: (args: readonly string[]) => Promise<string>,
): Promise<HistoryReleaseTag[]> {
  const tagListingBefore = await read(['ls-remote', '--tags', remote])
  const normalizedTagsBefore = normalizeRemoteTagListing(tagListingBefore)
  const remoteTags = parseRemoteReleaseTags(tagListingBefore)
  const privateRefs = [...remoteTags.keys()].map(
    name => `refs/vowen/history/${namespace}/tags/${name}`,
  )
  try {
    if (remoteTags.size > 0) {
      const refspecs = [...remoteTags.keys()].map(
        name =>
          `refs/tags/${name}:refs/vowen/history/${namespace}/tags/${name}`,
      )
      await read([
        'fetch',
        '--no-tags',
        '--no-write-fetch-head',
        remote,
        ...refspecs,
      ])
    }
    const fetchedTags =
      remoteTags.size > 0
        ? await readVerifiedFetchedTags(remoteTags, namespace, read)
        : []
    const tagListingFinal = await read(['ls-remote', '--tags', remote])
    if (normalizeRemoteTagListing(tagListingFinal) !== normalizedTagsBefore) {
      throw new Error('Remote tags changed during history collection.')
    }
    const remoteTipFinal = parseRemoteHead(
      await read(['ls-remote', '--heads', remote, ref]),
      ref,
    )
    if (remoteTipFinal !== tip) {
      throw new Error(
        'Remote default branch changed during history collection.',
      )
    }
    const localTipFinal = (
      await read(['rev-parse', '--verify', `${ref}^{commit}`])
    ).trim()
    if (localTipFinal !== tip) {
      throw new Error('Local default branch changed during history collection.')
    }
    return fetchedTags
  } finally {
    for (let index = 0, { length } = privateRefs; index < length; index += 1) {
      await read(['update-ref', '-d', privateRefs[index]!])
    }
  }
}

export async function collectHistoryEvidence(
  context: RepositoryHistoryContext,
  options: {
    readonly runner?: HistoryReadGitRunner | undefined
    readonly maxBuffer?: number | undefined
  } = {},
): Promise<RepositoryHistorySnapshot> {
  if (!validRepository(context.repository)) {
    throw new Error('Repository history requires a valid owner/name slug.')
  }
  const maxBuffer = options.maxBuffer ?? HISTORY_READ_MAX_BUFFER_BYTES
  if (
    !Number.isSafeInteger(maxBuffer) ||
    maxBuffer < 1 ||
    maxBuffer > HISTORY_READ_MAX_BUFFER_BYTES
  ) {
    throw new Error(
      'Repository history maxBuffer is outside the allowed bound.',
    )
  }
  const runner = options.runner ?? runHistoryReadGitProcess
  const read = (args: readonly string[]): Promise<string> =>
    readHistoryGit(args, context, runner, maxBuffer)
  const branchCheck = await runner(
    ['check-ref-format', '--branch', context.branch],
    {
      cwd: context.repoRoot,
      maxBuffer,
      timeout: HISTORY_READ_TIMEOUT_MS,
    },
  )
  if (branchCheck.code !== 0) {
    throw new Error('Repository history branch name is invalid.')
  }

  const remote = `https://github.com/${context.repository.toLowerCase()}.git`
  await assertHistoryRemoteDestination(remote, read)
  const ref = `refs/heads/${context.branch}`
  const tip = (await read(['rev-parse', '--verify', `${ref}^{commit}`])).trim()
  if (!validObjectId(tip)) {
    throw new Error('Local default branch tip is invalid.')
  }
  const remoteTip = parseRemoteHead(
    await read(['ls-remote', '--heads', remote, ref]),
    ref,
  )
  if (remoteTip !== tip) {
    throw new Error('Local and remote default branch tips do not match.')
  }
  const shallow = (await read(['rev-parse', '--is-shallow-repository'])).trim()
  if (shallow !== 'false') {
    throw new Error('Shallow repository history cannot be rewritten.')
  }
  const commits = parseCommitGraph(
    await read(['rev-list', '--parents', '--topo-order', tip]),
  )
  const namespace = crypto.randomUUID()
  const fetchedTags = await readVerifiedHistoryTags(
    remote,
    ref,
    tip,
    namespace,
    read,
  )

  const metadata = parseCommitMetadata(
    await read([
      'log',
      '--topo-order',
      '--format=%H%x00%T%x00%an <%ae>%x00%B%x00',
      tip,
    ]),
  )
  if (metadata.size !== commits.length) {
    throw new Error('Commit metadata does not cover the complete graph.')
  }
  const changes: HistoryChange[] = []
  for (let index = 0, { length } = commits; index < length; index += 1) {
    const commit = commits[index]!
    const details = metadata.get(commit.sha)
    if (details === undefined) {
      throw new Error('Commit metadata is missing a reachable commit.')
    }
    const filesOutput = await read([
      'diff-tree',
      '--root',
      '--no-commit-id',
      '--name-only',
      '-r',
      '-z',
      '--first-parent',
      commit.sha,
    ])
    changes.push({
      ...commit,
      tree: details.tree,
      author: details.author,
      message: details.message,
      files: filesOutput.split('\0').filter(Boolean),
    })
  }
  return {
    repository: context.repository.toLowerCase(),
    remote,
    branch: context.branch,
    tip,
    remoteTip,
    commits: changes,
    tags: fetchedTags,
    shallow: false,
    tagsVerified: true,
  }
}
