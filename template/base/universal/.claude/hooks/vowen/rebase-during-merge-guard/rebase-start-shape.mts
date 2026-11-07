/*
 * @file Decide whether a git command is a FRESH rebase start that would collide
 *   with a peer's in-flight merge or rebase.
 *
 *   The failure this exists to stop, observed live: an agent ran `git rebase`
 *   operations against a rebase another actor had already started in the same
 *   shared checkout. The two actors then contended on the index, and the
 *   working tree was destroyed. Starting a rebase while a peer holds a merge or
 *   rebase open is the disruptive act; this judges only that shape.
 *
 *   Deliberately narrow. A rebase CONTINUATION or ABORT is the recovery path
 *   out of an existing sequencer, so it is never judged here; corrupt-rebase-
 *   guard already gates a `--continue` that would record a wipe. Only a fresh
 *   `git rebase <base>` START, issued while a peer sequencer is open, is blocked.
 */

import { commandsFor } from '../_shared/shell-command.mts'

/**
 * The rebase subcommands that resume, inspect, or unwind an EXISTING sequencer
 * rather than start a new one. A command carrying any of these is never a fresh
 * start, so it is left alone.
 */
export const REBASE_NON_START_FLAGS: readonly string[] = [
  '--abort',
  '--continue',
  '--edit-todo',
  '--quit',
  '--skip',
  '--show-current-patch',
]

/**
 * Whether `command` starts a NEW rebase.
 *
 * True only for a `git rebase` invocation carrying none of the continuation or
 * unwind flags. Parsed with the shared shell AST rather than a pattern, so a
 * chained or quoted invocation reads the same as a bare one.
 */
export function isFreshRebaseStart(command: string): boolean {
  const gitCommands = commandsFor(command, 'git')
  for (let i = 0, { length } = gitCommands; i < length; i += 1) {
    const { args } = gitCommands[i]!
    if (!args.includes('rebase')) {
      continue
    }
    let isContinuation = false
    for (
      let j = 0, flagCount = REBASE_NON_START_FLAGS.length;
      j < flagCount;
      j += 1
    ) {
      if (args.includes(REBASE_NON_START_FLAGS[j]!)) {
        isContinuation = true
        break
      }
    }
    if (!isContinuation) {
      return true
    }
  }
  return false
}

/**
 * The two counts a peer-sequencer verdict weighs: whether the command starts a
 * fresh rebase, and whether a merge or a rebase is already open in the tree.
 */
export interface PeerSequencerState {
  readonly freshRebaseStart: boolean
  readonly mergeInProgress: boolean
  readonly rebaseInProgress: boolean
}

/**
 * Why a fresh rebase must not start now, or undefined when it is safe.
 *
 * Pure, so the judgment is testable without a repository. A fresh rebase start
 * is condemned only when a peer's merge or rebase is already open: two
 * sequencers writing one index is the shape that destroyed the checkout.
 */
export function rebaseDuringSequencerReason(
  state: PeerSequencerState,
): string | undefined {
  if (!state.freshRebaseStart) {
    return undefined
  }
  if (state.rebaseInProgress) {
    return 'a rebase is already in progress in this checkout'
  }
  if (state.mergeInProgress) {
    return 'a merge is already in progress in this checkout'
  }
  return undefined
}
