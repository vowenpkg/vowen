#!/usr/bin/env node
/*
 * @file Assert Vowen's local `safeDelete` refuses paths outside the working
 *   tree and the operating-system temporary directory.
 *
 *   The probe passes a unique, nonexistent path outside both roots. If the
 *   guard fails, removing that path is still a no-op; the check writes nothing.
 *
 *   Exit codes: 0 — the guard is on by default; 1 — the guard is disabled.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, lstatSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import process from 'node:process'

import { getOsTmpDir, isPathWithinRoot, safeDelete } from './_shared/utils.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Whether the local delete rejects a nonexistent path outside its roots.
 */
export async function refusesOutsideAllowedRoots(
  target: string,
  options?: ProbeConsumedDeleteGuardOptions | undefined,
): Promise<boolean> {
  const { deleteFn = safeDelete } = {
    __proto__: null,
    ...options,
  } as ProbeConsumedDeleteGuardOptions
  if (existsSync(target)) {
    return false
  }
  let refused = false
  try {
    await deleteFn(target)
  } catch {
    refused = true
  }
  return refused && !existsSync(target)
}

/**
 * Ask the local implementation to reject a nonexistent path outside its roots.
 */
export interface ProbeConsumedDeleteGuardOptions {
  /**
   * The delete under test. Injectable for a focused behavior test.
   */
  deleteFn?: ((filepath: string) => Promise<void>) | undefined
}

export async function probeConsumedDeleteGuard(
  options?: ProbeConsumedDeleteGuardOptions | undefined,
): Promise<boolean> {
  const { deleteFn } = {
    __proto__: null,
    ...options,
  } as ProbeConsumedDeleteGuardOptions
  const target = path.join(
    path.dirname(getOsTmpDir()),
    `vowen-safe-delete-probe-${process.pid}-${randomUUID()}`,
  )
  try {
    lstatSync(target)
    return false
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return false
    }
  }
  if (
    isPathWithinRoot(target, process.cwd()) ||
    isPathWithinRoot(target, getOsTmpDir())
  ) {
    return false
  }
  return await refusesOutsideAllowedRoots(target, { deleteFn })
}

export async function main(
  options?: ProbeConsumedDeleteGuardOptions | undefined,
): Promise<void> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const isQuiet = process.argv.includes('--quiet')
  if (await probeConsumedDeleteGuard(opts)) {
    if (!isQuiet) {
      logger.log(
        '[consumed-safe-delete-is-opt-in] ok — Vowen safeDelete refuses paths outside its allowed roots',
      )
    }
    return
  }
  logger.fail(
    '[consumed-safe-delete-is-opt-in] Vowen safeDelete did not refuse a path outside its allowed roots.',
  )
  logger.error(
    'Where: local Vowen helper. Saw: deletion was not refused; wanted: an error before filesystem changes.',
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "checks Vowen's local safeDelete refuses paths outside its allowed roots",
  help: `Usage: node .vowen/scripts/check/consumed-safe-delete-is-opt-in.mts [flags]

  --quiet  silent on clean`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
