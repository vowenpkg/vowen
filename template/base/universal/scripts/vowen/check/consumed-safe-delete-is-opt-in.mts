#!/usr/bin/env node
/*
 * @file Assert the `safeDelete` THIS REPO RESOLVES keeps its cwd-and-above
 *   guard off by default. The lib spells the flag `force`, and the safe
 *   spelling is `opts.force === true`. A `opts.force !== false` spelling
 *   defaults the flag ON, so every caller that passes no options runs with the
 *   guard disabled and an absolute path anywhere on disk is deletable.
 *
 *   Why a second check, when keel-lib already gates this in its own repo:
 *   that one probes keel-lib's `dist/`, which is the copy keel-lib BUILDS.
 *   A keel member resolves the copy it INSTALLS — a published version from the
 *   registry — and the two move independently. Fixing the source and pushing it
 *   does not change what any member runs until a release ships and the pin
 *   moves. Measured: `@fleet/lib@6.7.0`, resolved here, carries
 *   `opts.force !== false` while the source had already been corrected. A
 *   source-side gate reports green for the whole keel in exactly that window,
 *   which is the window that matters.
 *
 *   The assertion is the BEHAVIOR, never the source text. A grep for the
 *   spelling passes on a comment, breaks on a harmless refactor, and says
 *   nothing about what a caller actually gets. So this builds a real directory
 *   and requires the delete to refuse it.
 *
 *   The probe uses an owned temporary sandbox. A fresh child receives nested
 *   cwd and allowed roots, keeping the target outside those roots without
 *   creating files beside the repository or changing the parent's environment.
 *
 *   Cleanup uses node's own `rmSync`, never the function under test: a check
 *   must not depend on the thing it is measuring to tidy up after itself.
 *
 *   Exit codes: 0 — the guard is on by default; 1 — the guard is disabled.
 */

import { getScriptLogger } from '../process/script-output.mts'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { MILLISECONDS_PER_SECOND } from '@fleet/lib-stable/constants/time'
import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { getOsTmpDir } from '@fleet/lib-stable/paths/socket'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Whether a no-options delete threw and the target directory survived.
 *
 * Both halves matter. A build that throws after deleting is still a build that
 * deleted, so the surviving directory is the property, not the throw.
 */
export async function refusesOutsideCwdDelete(
  target: string,
  options?: ProbeConsumedDeleteGuardOptions | undefined,
): Promise<boolean> {
  const { deleteFn = safeDelete } = {
    __proto__: null,
    ...options,
  } as ProbeConsumedDeleteGuardOptions
  let threw = false
  try {
    await deleteFn(target)
  } catch {
    threw = true
  }
  return threw && existsSync(target)
}

/**
 * Build an owned temporary tree and ask the resolved lib to
 * delete it with no options. Returns true when the guard held.
 *
 * The caller owns nothing here: the directory is created and removed by this
 * function, so a regression can only ever cost this probe.
 */
export interface ProbeConsumedDeleteGuardOptions {
  /**
   * The delete under test. Injectable so a unit test measures a stand-in
   * instead of the consumed build's own implementation.
   */
  deleteFn?: ((filepath: string) => Promise<void>) | undefined
  modulePath?: string | undefined
}

export async function probeConsumedDeleteGuard(
  root: string,
  options?: ProbeConsumedDeleteGuardOptions | undefined,
): Promise<boolean> {
  const { deleteFn, modulePath } = {
    __proto__: null,
    ...options,
  } as ProbeConsumedDeleteGuardOptions
  const sandbox = realpathSync(
    mkdtempSync(path.join(getOsTmpDir(), 'safe-delete-probe-')),
  )
  const probe = path.join(sandbox, 'probe')
  const sentinel = path.join(probe, 'precious.txt')
  try {
    mkdirSync(probe)
    writeFileSync(sentinel, 'keep')
    if (deleteFn) {
      return (
        (await refusesOutsideCwdDelete(probe, { deleteFn })) &&
        probeContentsSurvived(sentinel)
      )
    }
    const cwd = path.join(sandbox, 'cwd')
    const allowed = path.join(sandbox, 'allowed')
    mkdirSync(cwd)
    mkdirSync(allowed)
    const consumed =
      modulePath ??
      createRequire(path.join(root, 'package.json')).resolve(
        '@fleet/lib-stable/fs/safe',
      )
    const result = await spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), '--probe-child', consumed],
      {
        cwd,
        env: {
          ...safeProcessEnv(),
          KEEL_CACACHE_DIR: allowed,
          KEEL_HOME: allowed,
          TEMP: allowed,
          TMP: allowed,
          TMPDIR: allowed,
        },
        localTimeout: 30 * MILLISECONDS_PER_SECOND,
        stdio: 'pipe',
        stdioString: true,
      },
    )
    const outcome: unknown = JSON.parse(String(result.stdout))
    return (
      typeof outcome === 'object' &&
      outcome !== null &&
      'refused' in outcome &&
      outcome.refused === true &&
      probeContentsSurvived(sentinel)
    )
  } finally {
    // oxlint-disable-next-line keel/prefer-safe-delete -- probes this api
    rmSync(sandbox, { force: true, recursive: true })
  }
}

function probeContentsSurvived(sentinel: string): boolean {
  try {
    return readFileSync(sentinel, 'utf8') === 'keep'
  } catch {
    return false
  }
}

export async function runConsumedDeleteChild(
  modulePath: string,
): Promise<boolean> {
  // oxlint-disable-next-line keel/no-process-cwd-in-scripts-hooks -- child cwd
  const cwd = process.cwd()
  const sandbox = path.dirname(cwd)
  if (
    !path.basename(sandbox).startsWith('safe-delete-probe-') ||
    path.basename(cwd) !== 'cwd'
  ) {
    throw new Error(
      'Delete probe sandbox is invalid. Where: child cwd. Saw: unowned location; wanted: the probe sandbox. Fix: invoke the parent check.',
    )
  }
  const consumed = (await import(pathToFileURL(modulePath).href)) as {
    safeDelete: (filepath: string) => Promise<void>
  }
  return await refusesOutsideCwdDelete(path.join(sandbox, 'probe'), {
    deleteFn: consumed.safeDelete,
  })
}

export async function main(
  options?:
    | (ProbeConsumedDeleteGuardOptions & { root?: string | undefined })
    | undefined,
): Promise<void> {
  const childIndex = process.argv.indexOf('--probe-child')
  if (childIndex >= 0) {
    const modulePath = process.argv[childIndex + 1]
    if (!modulePath) {
      throw new Error(
        'Delete probe module is missing. Where: child arguments. Saw: no module; wanted: the consumed module path. Fix: invoke the parent check.',
      )
    }
    process.stdout.write(
      JSON.stringify({ refused: await runConsumedDeleteChild(modulePath) }),
    )
    return
  }
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const isQuiet = process.argv.includes('--quiet')
  if (await probeConsumedDeleteGuard(opts.root ?? REPO_ROOT, opts)) {
    if (!isQuiet) {
      logger.log(
        '[consumed-safe-delete-is-opt-in] ok — the resolved safeDelete refuses a path outside the cwd',
      )
    }
    return
  }
  logger.fail(
    '[consumed-safe-delete-is-opt-in] the resolved safeDelete failed the default deletion guard probe.',
  )
  logger.error(
    'Where: consumed library in the isolated sandbox. Saw: no confirmed refusal with preserved contents; wanted: a refusal without changes.',
  )
  logger.error(
    'Fix: use a verified @fleet/lib build whose safeDelete requires an explicit force option.',
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks the resolved safeDelete keeps its cwd-and-above guard on by default',
  help: `Usage: node scripts/vowen/check/consumed-safe-delete-is-opt-in.mts [flags]

  --quiet  silent on clean`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
