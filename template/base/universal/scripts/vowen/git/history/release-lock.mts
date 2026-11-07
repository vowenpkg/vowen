import crypto from 'node:crypto'
import os from 'node:os'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'

import { gitSpawn } from '../exec.mts'
import { assertHistoryRemoteDestination } from './remote.mts'

export const HISTORY_RELEASE_LOCK_REF = 'refs/heads/keel-history-release-lock'

export interface HistoryReleaseLockCapability {
  readonly repository: string
  readonly remote: string
  readonly ref: typeof HISTORY_RELEASE_LOCK_REF
  readonly sha: string
}

export interface HistoryReleaseLockGitConfig {
  readonly cwd: string
  readonly env?: NodeJS.ProcessEnv | undefined
}

export interface HistoryReleaseLockGitResult {
  readonly code: number
  readonly stdout: string | Buffer
  readonly stderr: string | Buffer
}

export interface HistoryReleaseLockGitRunner {
  (
    args: readonly string[],
    config: HistoryReleaseLockGitConfig,
  ): Promise<HistoryReleaseLockGitResult>
}

export interface HistoryReleaseLockConfig {
  readonly repoRoot: string
  readonly repository: string
}

export interface HistoryReleaseLockOptions {
  readonly runner?: HistoryReleaseLockGitRunner | undefined
}

export class HistoryReleaseLockRecoveryError extends Error {
  readonly capability: HistoryReleaseLockCapability

  constructor(capability: HistoryReleaseLockCapability, cause: unknown) {
    super(
      'History release lock needs recovery. Fix: release the recorded owner with its exact SHA lease.',
      { cause },
    )
    this.name = 'HistoryReleaseLockRecoveryError'
    this.capability = capability
  }
}

function defaultHistoryReleaseLockGitRunner(
  args: readonly string[],
  config: HistoryReleaseLockGitConfig,
): Promise<HistoryReleaseLockGitResult> {
  return gitSpawn(args, config)
}

async function runHistoryReleaseLockGit(
  args: readonly string[],
  config: HistoryReleaseLockConfig,
  runner: HistoryReleaseLockGitRunner,
  env?: NodeJS.ProcessEnv | undefined,
): Promise<string> {
  if (args[0] === 'ls-remote' || args[0] === 'push') {
    await assertHistoryRemoteDestination(
      historyRepositoryRemote(config.repository),
      remoteArgs => runHistoryReleaseLockGit(remoteArgs, config, runner),
    )
  }
  const result = await runner(args, {
    cwd: config.repoRoot,
    ...(env === undefined ? {} : { env }),
  })
  if (result.code !== 0) {
    throw new Error(
      `History release lock Git command failed: git ${args.join(' ')} returned ${result.code}.`,
    )
  }
  return String(result.stdout).trim()
}

function validHistoryRepository(repository: string): boolean {
  // Accept exactly two GitHub slug segments, excluding path traversal below.
  const match = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/u.exec(repository)
  return (
    match !== null &&
    match[1] !== '.' &&
    match[1] !== '..' &&
    match[2] !== '.' &&
    match[2] !== '..'
  )
}

function validHistoryObjectId(sha: string): boolean {
  // Git object IDs are full SHA-1 or SHA-256 hexadecimal strings.
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(sha)
}

// Use a fixed destination so a changed origin cannot redirect the lock.
function historyRepositoryRemote(repository: string): string {
  return `https://github.com/${repository.toLowerCase()}.git`
}

function validateHistoryLockCapability(
  capability: HistoryReleaseLockCapability,
  config: HistoryReleaseLockConfig,
): void {
  if (
    !validHistoryRepository(config.repository) ||
    capability.repository.toLowerCase() !== config.repository.toLowerCase() ||
    capability.remote !== historyRepositoryRemote(config.repository) ||
    capability.ref !== HISTORY_RELEASE_LOCK_REF ||
    !validHistoryObjectId(capability.sha)
  ) {
    throw new Error(
      'History release lock capability is invalid. Fix: use the capability returned for this repository.',
    )
  }
}

async function readHistoryReleaseLockOwner(
  config: HistoryReleaseLockConfig,
  runner: HistoryReleaseLockGitRunner,
): Promise<string | undefined> {
  const advertisement = await runHistoryReleaseLockGit(
    [
      'ls-remote',
      '--refs',
      historyRepositoryRemote(config.repository),
      HISTORY_RELEASE_LOCK_REF,
    ],
    config,
    runner,
  )
  if (!advertisement) {
    return undefined
  }
  // Bind the advertised object to the exact lock ref, not a prefix match.
  const { 0: sha, 1: ref, length } = advertisement.split('\t')
  return length === 2 &&
    sha !== undefined &&
    validHistoryObjectId(sha) &&
    ref === HISTORY_RELEASE_LOCK_REF
    ? sha
    : undefined
}

export async function acquireHistoryReleaseLock(
  config: HistoryReleaseLockConfig,
  options: HistoryReleaseLockOptions = {},
): Promise<HistoryReleaseLockCapability> {
  const runner = options.runner ?? defaultHistoryReleaseLockGitRunner
  if (!validHistoryRepository(config.repository)) {
    throw new Error(
      'History release lock repository must be an owner/name slug.',
    )
  }
  const tree = await runHistoryReleaseLockGit(
    ['hash-object', '-w', '-t', 'tree', os.devNull],
    config,
    runner,
  )
  if (!validHistoryObjectId(tree)) {
    throw new Error('History release lock could not resolve a valid tree.')
  }
  const sha = await runHistoryReleaseLockGit(
    [
      'commit-tree',
      tree,
      '--no-gpg-sign',
      '-m',
      `keel history release lock ${config.repository.toLowerCase()} ${crypto.randomUUID()}`,
    ],
    config,
    runner,
    {
      ...safeProcessEnv(),
      GIT_AUTHOR_NAME: 'Keel release lock',
      GIT_AUTHOR_EMAIL: 'keel-release-lock@localhost',
      GIT_COMMITTER_NAME: 'Keel release lock',
      GIT_COMMITTER_EMAIL: 'keel-release-lock@localhost',
    },
  )
  if (!validHistoryObjectId(sha)) {
    throw new Error('History release lock owner commit is invalid.')
  }
  const capability: HistoryReleaseLockCapability = {
    repository: config.repository.toLowerCase(),
    remote: historyRepositoryRemote(config.repository),
    ref: HISTORY_RELEASE_LOCK_REF,
    sha,
  }
  try {
    await runHistoryReleaseLockGit(
      [
        'push',
        '--porcelain',
        // Empty expected value makes acquisition fail if the ref already exists.
        `--force-with-lease=${HISTORY_RELEASE_LOCK_REF}:`,
        capability.remote,
        `${sha}:${HISTORY_RELEASE_LOCK_REF}`,
      ],
      config,
      runner,
    )
    const owner = await readHistoryReleaseLockOwner(config, runner)
    if (owner !== sha) {
      throw new Error('History release lock is held by another owner.')
    }
    return capability
  } catch (cause) {
    try {
      // A push can succeed remotely before its response is lost.
      // Exact-SHA deletion cannot remove a different owner's lock.
      await deleteHistoryReleaseLock(capability, config, runner)
    } catch (cleanupCause) {
      throw new HistoryReleaseLockRecoveryError(
        capability,
        new AggregateError([cause, cleanupCause]),
      )
    }
    throw cause
  }
}

async function deleteHistoryReleaseLock(
  capability: HistoryReleaseLockCapability,
  config: HistoryReleaseLockConfig,
  runner: HistoryReleaseLockGitRunner,
): Promise<void> {
  await runHistoryReleaseLockGit(
    [
      'push',
      '--porcelain',
      `--force-with-lease=${capability.ref}:${capability.sha}`,
      capability.remote,
      `:${capability.ref}`,
    ],
    config,
    runner,
  )
}

export async function validateHistoryReleaseLock(
  capability: HistoryReleaseLockCapability,
  config: HistoryReleaseLockConfig,
  options: HistoryReleaseLockOptions = {},
): Promise<void> {
  const runner = options.runner ?? defaultHistoryReleaseLockGitRunner
  validateHistoryLockCapability(capability, config)
  const owner = await readHistoryReleaseLockOwner(config, runner)
  if (owner !== capability.sha) {
    throw new Error('History release lock ownership changed.')
  }
}

export async function releaseHistoryReleaseLock(
  capability: HistoryReleaseLockCapability,
  config: HistoryReleaseLockConfig,
  options: HistoryReleaseLockOptions = {},
): Promise<void> {
  const runner = options.runner ?? defaultHistoryReleaseLockGitRunner
  await validateHistoryReleaseLock(capability, config, { runner })
  await deleteHistoryReleaseLock(capability, config, runner)
}
