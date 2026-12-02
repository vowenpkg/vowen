#!/usr/bin/env node
/*
 * @file The one entrypoint for the vowen's backup branches — the
 *   `backup-YYYYMMDD-HHMMSS` safety nets a destructive flow parks before it
 *   rewrites history. Everything that reads, renames, or retires them lives in
 *   this directory, and this file is the only way to run any of it.
 *
 *   Two lanes share this router. The BRANCH lane covers the safety-net refs; the
 *   STASH lane covers `git stash`, which is shared by every session in a
 *   checkout and which nothing else sweeps.
 *
 *   Subcommands:
 *
 *   - `prune`     — retire spent safety nets, gated on retention AND a
 *                   unique-content veto. See `prune.mts`.
 *   - `normalize` — rename a repo's legacy recovery refs to the canonical
 *                   timestamp form. See `normalize.mts`.
 *   - `stashes`   — archive every stash to a permanent ref, then drop only the
 *                   ones proven superseded. See `stashes.mts`.
 *
 *   Usage: node .vowen/scripts/backup/branches/run.mts <prune|normalize|stashes> [flags]
 *
 *   Naming: `naming.mts` is imported by the flows that CREATE a backup (squash,
 *   reorder, consolidate) and the release scan; library calls bypass this router.
 */

import { getScriptArgs } from '../../process/script-output.mts'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { runNormalize } from './normalize.mts'
import { runPrune } from './prune.mts'
import { runStashes } from './stashes.mts'

/**
 * The subcommands this router accepts, in help-text order.
 */
export const BACKUP_BRANCH_SUBCOMMANDS = [
  'prune',
  'normalize',
  'stashes',
] as const

export type BackupBranchSubcommand = (typeof BACKUP_BRANCH_SUBCOMMANDS)[number]

/**
 * True when `word` names a subcommand this router can dispatch.
 */
export function isBackupBranchSubcommand(
  word: string,
): word is BackupBranchSubcommand {
  return (BACKUP_BRANCH_SUBCOMMANDS as readonly string[]).includes(word)
}

/**
 * The What / Where / Saw vs. wanted / Fix message for an argv this router
 * cannot dispatch. `saw` is undefined when no subcommand was supplied at all,
 * which reads differently from a typo and so gets its own wording.
 */
export function subcommandErrorMessage(saw: string | undefined): string {
  const wanted = BACKUP_BRANCH_SUBCOMMANDS.join(' | ')
  const what =
    saw === undefined
      ? 'Missing subcommand for the backup-branch tool.'
      : `Unknown backup-branch subcommand: ${saw}.`
  return (
    `${what} Where: .vowen/scripts/backup/branches/run.mts. ` +
    `Saw: ${saw === undefined ? 'no subcommand' : saw}, wanted one of ` +
    `${wanted}. Fix: run \`node .vowen/scripts/backup/branches/run.mts ` +
    `<${wanted}> [flags]\`.`
  )
}

/**
 * Dispatch one subcommand. `argv` is the full argument list AFTER the script
 * path, so `argv[0]` is the subcommand word and the rest are its flags.
 */
export async function runBackupBranches(
  argv: readonly string[],
): Promise<void> {
  const word = argv[0]
  if (word === undefined || !isBackupBranchSubcommand(word)) {
    throw new Error(subcommandErrorMessage(word))
  }
  const rest = argv.slice(1)
  if (word === 'prune') {
    await runPrune(rest)
    return
  }
  if (word === 'stashes') {
    await runStashes(rest)
    return
  }
  await runNormalize(rest)
}

export async function main(): Promise<void> {
  await runBackupBranches(getScriptArgs())
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'manage the vowen parked-work safety nets: prune spent backup branches, normalize legacy names, sweep the shared git stash list',
  help: `Usage: node .vowen/scripts/backup/branches/run.mts <prune|normalize|stashes> [flags]

Commands:
  prune      retire spent safety nets, gated on retention AND a unique-content veto
             --all | --repo <name> | --days <n> | --keep <n> | --local | --allow-pre-root | --dry-run
  normalize  rename a repo's legacy recovery refs to the canonical timestamp form
             --repo <name> (required) | --fix
  stashes    archive every stash to refs/stash-archive/*, drop only the superseded ones
             --all | --repo <name> | --fix (dry run is the default)`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  // runMain, not a bare async IIFE: a rejection here would otherwise surface as
  // a raw unhandled-rejection stack instead of a logged message + exit code.
  runMain(() => main(), SCRIPT_META)
}
