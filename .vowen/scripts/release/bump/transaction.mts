/**
 * @file Transactional all-or-nothing bump execution backed by an explicit
 *   state machine and shared snapshot/signal rollback helpers in
 *   `./transaction-rollback.mts`.
 */

import { existsSync } from 'node:fs'
import process from 'node:process'

import { writeThroughMirrorLock } from '../../fs/mirror-lock.mts'

import { updateLockfile } from './lockfile.mts'
import {
  BumpInterruptError,
  captureFileSnapshots,
  defaultBumpGitExec,
  formatCleanRollbackError,
  gitOrThrow,
  rollbackTransaction,
  runTransactionStep,
  snapshotDiffers,
  toPosixRelative,
  withBumpInterruptTrap,
} from './transaction-rollback.mts'

import type { LockfileCommandRunner, LockfileTarget } from './lockfile.mts'
import type {
  BumpGitRunner,
  GitCommandResult,
  SignalTarget,
} from './transaction-rollback.mts'

export { BumpInterruptError }
export type { BumpGitRunner, GitCommandResult }

export const BUMP_TRANSACTION_STATES = Object.freeze({
  PENDING: 'pending',
  WRITING: 'writing',
  LOCKING: 'locking',
  STAGING: 'staging',
  COMMITTING: 'committing',
  TAGGING: 'tagging',
  COMMITTED: 'committed',
  ROLLING_BACK: 'rolling-back',
  ROLLED_BACK: 'rolled-back',
  ROLLBACK_FAILED: 'rollback-failed',
} as const)

export type BumpTransactionState =
  (typeof BUMP_TRANSACTION_STATES)[keyof typeof BUMP_TRANSACTION_STATES]

const BUMP_TRANSACTION_TRANSITIONS: Readonly<
  Record<BumpTransactionState, readonly BumpTransactionState[]>
> = Object.freeze({
  [BUMP_TRANSACTION_STATES.PENDING]: [
    BUMP_TRANSACTION_STATES.WRITING,
    BUMP_TRANSACTION_STATES.ROLLING_BACK,
  ],
  [BUMP_TRANSACTION_STATES.WRITING]: [
    BUMP_TRANSACTION_STATES.LOCKING,
    BUMP_TRANSACTION_STATES.COMMITTED,
    BUMP_TRANSACTION_STATES.ROLLING_BACK,
  ],
  [BUMP_TRANSACTION_STATES.LOCKING]: [
    BUMP_TRANSACTION_STATES.STAGING,
    BUMP_TRANSACTION_STATES.COMMITTED,
    BUMP_TRANSACTION_STATES.ROLLING_BACK,
  ],
  [BUMP_TRANSACTION_STATES.STAGING]: [
    BUMP_TRANSACTION_STATES.COMMITTING,
    BUMP_TRANSACTION_STATES.ROLLING_BACK,
  ],
  [BUMP_TRANSACTION_STATES.COMMITTING]: [
    BUMP_TRANSACTION_STATES.TAGGING,
    BUMP_TRANSACTION_STATES.COMMITTED,
    BUMP_TRANSACTION_STATES.ROLLING_BACK,
  ],
  [BUMP_TRANSACTION_STATES.TAGGING]: [
    BUMP_TRANSACTION_STATES.COMMITTED,
    BUMP_TRANSACTION_STATES.ROLLING_BACK,
  ],
  [BUMP_TRANSACTION_STATES.COMMITTED]: [],
  [BUMP_TRANSACTION_STATES.ROLLING_BACK]: [
    BUMP_TRANSACTION_STATES.ROLLED_BACK,
    BUMP_TRANSACTION_STATES.ROLLBACK_FAILED,
  ],
  [BUMP_TRANSACTION_STATES.ROLLED_BACK]: [],
  [BUMP_TRANSACTION_STATES.ROLLBACK_FAILED]: [],
})

function transitionTransactionState(
  current: BumpTransactionState,
  next: BumpTransactionState,
): BumpTransactionState {
  const allowed = BUMP_TRANSACTION_TRANSITIONS[current]
  if (!allowed.includes(next)) {
    throw new Error(
      `Invalid bump transaction transition: ${current} -> ${next}`,
    )
  }
  return next
}

export interface BumpTransactionInput {
  readonly top: string
  readonly root: string
  /**
   * Commit SHA of HEAD before the release transaction begins.
   */
  readonly head: string
  /**
   * Map of absolute file paths to their new UTF-8 contents.
   */
  readonly edits: ReadonlyMap<string, string>
  /**
   * Tracked lockfiles to refresh before staging.
   */
  readonly locks?: readonly LockfileTarget[] | undefined
  readonly message: string
  /**
   * Optional annotated tags to create on the bump commit.
   */
  readonly tags?: readonly string[] | undefined
  readonly commitMode?: 'commit' | 'write-only' | undefined
  readonly gitExec?: BumpGitRunner | undefined
  readonly lockCommandRunner?: LockfileCommandRunner | undefined
  /**
   * Optional signal registrar override for deterministic testing.
   */
  readonly signalTarget?: SignalTarget | undefined
}

export interface BumpTransactionOutput {
  readonly commit: string | undefined
  /**
   * Committed (or written) file paths, POSIX-relative to `top`, sorted.
   */
  readonly files: readonly string[]
  readonly tags: readonly string[]
}

async function applyTransactionLocks(config: {
  readonly checkSignal: () => void
  readonly lockCommandRunner: LockfileCommandRunner | undefined
  readonly locks: readonly LockfileTarget[]
  readonly root: string
  readonly top: string
}): Promise<void> {
  const ranBinaries = new Set<string>()
  for (const lock of config.locks) {
    if (ranBinaries.has(lock.binary)) {
      continue
    }
    ranBinaries.add(lock.binary)
    await runTransactionStep(
      `Could not update "${toPosixRelative(config.top, lock.file)}"`,
      () =>
        updateLockfile(config.root, lock, {
          runCommand: config.lockCommandRunner,
        }),
    )
    config.checkSignal()
  }

  for (const lock of config.locks) {
    if (!existsSync(lock.file)) {
      throw new Error(
        `Could not update "${toPosixRelative(config.top, lock.file)}": \`${lock.binary} ${lock.args.join(' ')}\` removed it`,
      )
    }
  }
}

async function createTransactionTags(config: {
  readonly checkSignal: () => void
  readonly commitSha: string | undefined
  readonly createdTags: string[]
  readonly gitExec: BumpGitRunner
  readonly tags: readonly string[]
  readonly top: string
}): Promise<void> {
  for (const tag of config.tags) {
    await runTransactionStep(`Could not create tag "${tag}"`, () =>
      gitOrThrow(config.gitExec, config.top, [
        'tag',
        '--annotate',
        '--message',
        tag,
        tag,
        config.commitSha ?? 'HEAD',
      ]),
    )
    config.createdTags.push(tag)
    config.checkSignal()
  }
}

function normalizeTransactionInput(input: BumpTransactionInput) {
  return {
    commitMode: input.commitMode ?? 'commit',
    edits: input.edits,
    gitExec: input.gitExec ?? defaultBumpGitExec,
    head: input.head,
    lockCommandRunner: input.lockCommandRunner,
    locks: input.locks ?? [],
    message: input.message,
    root: input.root,
    signalTarget: input.signalTarget ?? process,
    tags: input.tags ?? [],
    top: input.top,
  }
}

/**
 * Write manifest/changelog edits, refresh tracked lockfiles with byte-diff
 * staging, commit, and optionally tag. On any failure or SIGINT/SIGTERM, roll
 * back every mutation and either report a clean undo or print exact manual
 * recovery commands.
 */
export async function executeBumpTransaction(
  input: BumpTransactionInput,
): Promise<BumpTransactionOutput> {
  const {
    commitMode,
    edits,
    gitExec,
    head,
    lockCommandRunner,
    locks,
    message,
    root,
    signalTarget,
    tags,
    top,
  } = normalizeTransactionInput(input)

  let state: BumpTransactionState = BUMP_TRANSACTION_STATES.PENDING
  const snapshots = captureFileSnapshots([
    ...edits.keys(),
    ...locks.map(lock => lock.file),
  ])

  return await withBumpInterruptTrap(signalTarget, async trap => {
    const createdTags: string[] = []
    let commitSha: string | undefined

    try {
      state = transitionTransactionState(state, BUMP_TRANSACTION_STATES.WRITING)
      for (const [file, text] of edits) {
        await runTransactionStep(
          `Could not write "${toPosixRelative(top, file)}"`,
          () => writeThroughMirrorLock(file, text),
        )
      }
      trap.checkSignal()

      state = transitionTransactionState(state, BUMP_TRANSACTION_STATES.LOCKING)
      await applyTransactionLocks({
        checkSignal: trap.checkSignal,
        lockCommandRunner,
        locks,
        root,
        top,
      })

      const files = [...snapshots]
        .filter(
          ([file, snapshot]) =>
            edits.has(file) || snapshotDiffers(file, snapshot),
        )
        .map(([file]) => toPosixRelative(top, file))
        .toSorted()

      if (commitMode === 'write-only') {
        state = transitionTransactionState(
          state,
          BUMP_TRANSACTION_STATES.COMMITTED,
        )
        return { commit: undefined, files, tags: [] }
      }

      state = transitionTransactionState(state, BUMP_TRANSACTION_STATES.STAGING)
      await runTransactionStep('Could not stage the files', () =>
        gitOrThrow(gitExec, top, ['add', '--', ...files]),
      )
      trap.checkSignal()

      state = transitionTransactionState(
        state,
        BUMP_TRANSACTION_STATES.COMMITTING,
      )
      await runTransactionStep('Could not commit', () =>
        gitOrThrow(gitExec, top, [
          'commit',
          '--only',
          '--message',
          message,
          '--',
          ...files,
        ]),
      )

      const revList = await gitOrThrow(gitExec, top, [
        'rev-list',
        '--first-parent',
        '--reverse',
        `${head}..HEAD`,
      ])
      commitSha = revList.split('\n')[0]?.trim() || undefined
      trap.checkSignal()

      if (tags.length > 0) {
        state = transitionTransactionState(
          state,
          BUMP_TRANSACTION_STATES.TAGGING,
        )
        await createTransactionTags({
          checkSignal: trap.checkSignal,
          commitSha,
          createdTags,
          gitExec,
          tags,
          top,
        })
      }

      state = transitionTransactionState(
        state,
        BUMP_TRANSACTION_STATES.COMMITTED,
      )
      return { commit: commitSha, files, tags: createdTags }
    } catch (error) {
      const failure = trap.resolveFailure(error)

      state = transitionTransactionState(
        state,
        BUMP_TRANSACTION_STATES.ROLLING_BACK,
      )
      const rollback = await rollbackTransaction({
        commit: commitSha,
        createdTags,
        failure,
        gitExec,
        head,
        requestedTags: tags,
        snapshots,
        top,
      })

      if (!rollback.clean && rollback.error) {
        state = transitionTransactionState(
          state,
          BUMP_TRANSACTION_STATES.ROLLBACK_FAILED,
        )
        throw rollback.error
      }

      state = transitionTransactionState(
        state,
        BUMP_TRANSACTION_STATES.ROLLED_BACK,
      )
      throw formatCleanRollbackError(failure)
    }
  })
}
