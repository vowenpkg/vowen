/**
 * @file Shared file-snapshot capture/restore, SIGINT/SIGTERM interruption
 *   trapping, git unstaging, and full transactional rollback diagnostics for
 *   the release bump pipeline.
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { writeThroughMirrorLock } from '../../fs/mirror-lock.mts'
import { runCapture } from '../../registry/shared.mts'

/**
 * A release transaction stopped by SIGINT or SIGTERM after rollback.
 */
export class BumpInterruptError extends Error {
  readonly signal: 'SIGINT' | 'SIGTERM'

  constructor(signal: 'SIGINT' | 'SIGTERM') {
    super(`Stopped by ${signal}`)
    this.name = 'BumpInterruptError'
    this.signal = signal
  }
}

export interface GitCommandResult {
  readonly code: number
  readonly stdout: string
  readonly stderr?: string | undefined
}

export type BumpGitRunner = (
  args: readonly string[],
  cwd: string,
) => Promise<GitCommandResult>

export interface SignalTarget {
  on(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown
  off(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown
}

export interface FileSnapshot {
  readonly existed: boolean
  readonly bytes: Buffer | undefined
}

export async function defaultBumpGitExec(
  args: readonly string[],
  cwd: string,
): Promise<GitCommandResult> {
  const result = await runCapture('git', [...args], cwd)
  return { code: result.code, stdout: result.stdout }
}

export function toPosixRelative(top: string, filePath: string): string {
  return path.relative(top, filePath).split(path.sep).join('/')
}

export async function runTransactionStep<T>(
  what: string,
  operation: () => T | Promise<T>,
): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    const rawText = error instanceof Error ? error.message : String(error)
    const lines = rawText
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
    const headline = lines.find(line => /^(?:error|fatal): /u.test(line))
    const reason = (headline ?? lines[0] ?? 'unknown error')
      .replace(/^(?:error|fatal): /u, '')
      .replace(/:$/u, '')
    throw new Error(`${what}: ${reason}`, { cause: error })
  }
}

export async function gitOrThrow(
  gitExec: BumpGitRunner,
  top: string,
  args: readonly string[],
): Promise<string> {
  const result = await gitExec(args, top)
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout || '').trim()
    throw new Error(detail || `git ${args[0] ?? ''} exited ${result.code}`)
  }
  return result.stdout.trim()
}

export async function gitOk(
  gitExec: BumpGitRunner,
  top: string,
  args: readonly string[],
): Promise<boolean> {
  const result = await gitExec(args, top)
  return result.code === 0
}

export function captureFileSnapshots(
  filePaths: readonly string[],
): Map<string, FileSnapshot> {
  const snapshots = new Map<string, FileSnapshot>()
  for (const filePath of filePaths) {
    if (snapshots.has(filePath)) {
      continue
    }
    snapshots.set(
      filePath,
      existsSync(filePath)
        ? { existed: true, bytes: readFileSync(filePath) }
        : { existed: false, bytes: undefined },
    )
  }
  return snapshots
}

export function restoreFileSnapshot(
  filePath: string,
  snapshot: FileSnapshot,
): void {
  if (!snapshot.existed) {
    if (existsSync(filePath)) {
      rmSync(filePath, { force: true })
    }
    return
  }
  const bytes = snapshot.bytes!
  try {
    writeFileSync(filePath, bytes)
  } catch {
    writeThroughMirrorLock(filePath, bytes.toString('utf8'))
  }
}

export function restoreFileSnapshots(
  snapshots: ReadonlyMap<string, FileSnapshot>,
): string[] {
  const problems: string[] = []
  for (const [filePath, snapshot] of snapshots) {
    try {
      restoreFileSnapshot(filePath, snapshot)
    } catch (error) {
      problems.push(
        `Could not restore "${filePath}": ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  return problems
}

export function snapshotDiffers(
  filePath: string,
  snapshot: FileSnapshot,
): boolean {
  if (!snapshot.existed) {
    return existsSync(filePath)
  }
  if (!existsSync(filePath)) {
    return true
  }
  return !readFileSync(filePath).equals(snapshot.bytes!)
}

export interface InterruptTrapContext {
  readonly checkSignal: () => void
  readonly pendingSignal: () => 'SIGINT' | 'SIGTERM' | undefined
  readonly resolveFailure: (error: unknown) => unknown
}

export async function withBumpInterruptTrap<T>(
  signalTarget: SignalTarget,
  operation: (trap: InterruptTrapContext) => Promise<T>,
): Promise<T> {
  let caughtSignal: 'SIGINT' | 'SIGTERM' | undefined
  const onSigInt = (): void => {
    caughtSignal ??= 'SIGINT'
  }
  const onSigTerm = (): void => {
    caughtSignal ??= 'SIGTERM'
  }
  signalTarget.on('SIGINT', onSigInt)
  signalTarget.on('SIGTERM', onSigTerm)

  const trap: InterruptTrapContext = {
    checkSignal() {
      if (caughtSignal) {
        throw new BumpInterruptError(caughtSignal)
      }
    },
    pendingSignal() {
      return caughtSignal
    },
    resolveFailure(error: unknown): unknown {
      return caughtSignal && !(error instanceof BumpInterruptError)
        ? new BumpInterruptError(caughtSignal)
        : error
    },
  }

  try {
    return await operation(trap)
  } finally {
    signalTarget.off('SIGINT', onSigInt)
    signalTarget.off('SIGTERM', onSigTerm)
  }
}

export async function unstageRolledBackFiles(
  rootPath: string,
  stagedFiles: readonly string[],
  gitExec: BumpGitRunner = defaultBumpGitExec,
): Promise<string[]> {
  if (stagedFiles.length === 0) {
    return []
  }
  const head = await gitExec(['rev-parse', '--verify', 'HEAD'], rootPath)
  const headSha = head.code === 0 ? head.stdout.trim() : ''
  if (!headSha) {
    return []
  }
  const reset = await gitExec(
    ['reset', '--quiet', headSha, '--', ...stagedFiles],
    rootPath,
  )
  return reset.code === 0
    ? []
    : ['Could not unstage the bumped files from git index']
}

async function buildRollbackFailureError(config: {
  readonly commit: string | undefined
  readonly failure: unknown
  readonly gitExec: BumpGitRunner
  readonly head: string
  readonly problems: readonly string[]
  readonly requestedTags: readonly string[]
  readonly snapshots: ReadonlyMap<string, FileSnapshot>
  readonly top: string
}): Promise<Error> {
  const {
    commit,
    failure,
    gitExec,
    head,
    problems,
    requestedTags,
    snapshots,
    top,
  } = config
  const remainingTags: string[] = []
  for (const tag of requestedTags) {
    if (
      await gitOk(gitExec, top, [
        'rev-parse',
        '--verify',
        '--quiet',
        `refs/tags/${tag}`,
      ])
    ) {
      remainingTags.push(tag)
    }
  }

  const currentHead = head
    ? (await gitExec(['rev-parse', 'HEAD'], top)).stdout.trim()
    : ''
  const commitKept =
    Boolean(commit) &&
    Boolean(head) &&
    currentHead !== head &&
    (await gitOk(gitExec, top, [
      'merge-base',
      '--is-ancestor',
      commit!,
      'HEAD',
    ]))

  const changedFiles = [...snapshots]
    .filter(([file, snapshot]) => snapshotDiffers(file, snapshot))
    .map(([file]) => toPosixRelative(top, file))

  const lines = [
    failure instanceof Error ? failure.message : String(failure),
    '',
    'The undo failed too:',
    ...problems.map(problem => `  ${problem}`),
    '',
    'These parts of the release remain:',
    ...(commitKept ? [`  commit ${commit}`] : []),
    ...remainingTags.map(tag => `  tag ${tag}`),
    ...changedFiles.map(file => `  file ${file}`),
    '',
    'To clean up by hand:',
    ...remainingTags.map(tag => `  git tag -d ${tag}`),
    ...(head && currentHead && currentHead !== head
      ? [`  git reset --soft ${head}`]
      : []),
    ...(head && changedFiles.length > 0
      ? [`  git checkout ${head} -- ${changedFiles.join(' ')}`]
      : []),
  ]

  const combined =
    failure instanceof BumpInterruptError
      ? new BumpInterruptError(failure.signal)
      : new Error('', { cause: failure })
  combined.message = lines.join('\n')
  return combined
}

export async function rollbackTransaction(config: {
  readonly commit: string | undefined
  readonly createdTags: readonly string[]
  readonly failure: unknown
  readonly gitExec: BumpGitRunner
  readonly head: string
  readonly requestedTags: readonly string[]
  readonly snapshots: ReadonlyMap<string, FileSnapshot>
  readonly top: string
}): Promise<{ readonly clean: boolean; readonly error?: Error | undefined }> {
  const { createdTags, gitExec, head, snapshots, top } = config
  const relFiles = [...snapshots.keys()].map(file => toPosixRelative(top, file))
  const problems: string[] = []

  const attempt = async (
    what: string,
    operation: () => unknown,
  ): Promise<void> => {
    try {
      await runTransactionStep(what, operation)
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error))
    }
  }

  for (const tag of createdTags.toReversed()) {
    await attempt(`Could not delete tag "${tag}"`, () =>
      gitOrThrow(gitExec, top, ['tag', '-d', tag]),
    )
  }

  if (head) {
    await attempt(`Could not reset to ${head}`, async () => {
      const currentHead = await gitOrThrow(gitExec, top, ['rev-parse', 'HEAD'])
      if (currentHead !== head) {
        await gitOrThrow(gitExec, top, ['reset', '--soft', head])
      }
    })
  }

  for (const [file, snapshot] of snapshots) {
    await attempt(`Could not restore "${toPosixRelative(top, file)}"`, () =>
      restoreFileSnapshot(file, snapshot),
    )
  }

  if (head && relFiles.length > 0) {
    await attempt('Could not unstage the files', () =>
      gitOrThrow(gitExec, top, ['reset', '--quiet', head, '--', ...relFiles]),
    )
  }

  if (problems.length === 0) {
    return { clean: true }
  }

  const error = await buildRollbackFailureError({ ...config, problems })
  return { clean: false, error }
}

export function formatCleanRollbackError(failure: unknown): Error {
  const note = 'The release was undone: no files, commits, or tags changed.'
  if (failure instanceof BumpInterruptError) {
    failure.message += `\n${note}`
    return failure
  }
  return new Error(
    `${failure instanceof Error ? failure.message : String(failure)}\n${note}`,
    { cause: failure },
  )
}
