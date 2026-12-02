#!/usr/bin/env node
import { isWin32 } from '../../constants/platform.mts'
/**
 * @file Approve a staged npm package with browser 2FA and verify registry
 *   publication.
 */

import { getScriptArgs, scriptStdio } from '../../process/script-output.mts'
import { execFile as execFileCallback, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { parseArgs } from 'node:util'

import { isError } from '../../errors/predicates.mts'
import { sleep } from '../../promises/timers.mts'
import { getScriptLogger } from '../../process/script-output.mts'

import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import { PACKAGE_JSON } from '../../paths.mts'
import { otpCommand, planOtpRun } from './otp-runner.mts'

const logger = getScriptLogger()

// How long to wait for the registry to serve the new version. npm reads are
// read-through-cached, so the first read after a promote can still be stale.
// Polling registry TRUTH beats trusting the promote's exit code.
const REGISTRY_POLL_ATTEMPTS = 20
const REGISTRY_POLL_MS = 6000
const execFile = promisify(execFileCallback)

export function flag(
  argv: readonly string[],
  name: string,
): string | undefined {
  const i = argv.indexOf(name)
  return i === -1 ? undefined : argv[i + 1]
}

/**
 * The exit status carried by a rejected spawn, or undefined when the rejection
 * is not an exit at all.
 *
 * `spawn` REJECTS on any non-zero exit rather than resolving with a code, so
 * every call here is wrapped and the status read off the rejection. The
 * `typeof code === 'number'` half matters: a spawn that failed to LAUNCH
 * carries a string `.code` (`'ENOENT'`), and reading that as a status would
 * silently mean the wrong thing.
 *
 * Uses `isError` rather than `isSpawnError`: the PUBLISHED `isSpawnError`
 * accepts any object carrying a `code`, so it would pass a bare `{ code: 1 }`
 * that `spawn` never throws. The tightened one ships in a later release. This
 * form is correct against both, and migrates to `isSpawnExitError` once a
 * release carrying it is public.
 */
export function exitCodeOf(e: unknown): number | undefined {
  if (!isError(e)) {
    return undefined
  }
  const { code } = e as { code?: unknown | undefined }
  return typeof code === 'number' ? code : undefined
}

/**
 * Run a command, returning its exit status rather than throwing. `inherit`
 * keeps the child attached to this process's streams, which is what lets the
 * 2FA prompt render and the browser hand-off work.
 */
export async function runInherit(
  command: string,
  args: readonly string[],
): Promise<number> {
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(command, [...args], { stdio: scriptStdio('inherit') })
      child.once('error', reject)
      child.once('close', code => resolve(code ?? 1))
    })
  } catch (e) {
    return exitCodeOf(e) ?? 1
  }
}

/**
 * The installed version of `bin`, or undefined when it is absent or unreadable.
 * Undefined is a real answer: otp-runner refuses to credit an unknown build
 * with a capability.
 */
export async function toolVersion(bin: string): Promise<string | undefined> {
  try {
    const result = await execFile(bin, ['--version'])
    const text = String(result.stdout ?? '').trim()
    return /^\d+\.\d+/.test(text) ? text : undefined
  } catch {
    return undefined
  }
}

/**
 * The version the registry currently serves for `pkg`, or undefined when the
 * read fails. A failed read is NOT "not published" — callers keep polling.
 */
export async function publishedVersion(
  pkg: string,
): Promise<string | undefined> {
  try {
    const result = await execFile('npm', ['view', pkg, 'version'], {
      // Run outside the repo: npm reads the local manifest's `devEngines` and
      // refuses with EBADDEVENGINES when the running Node is off-pin, which has
      // nothing to do with a registry read.
      cwd: '/tmp',
      shell: isWin32(),
    })
    return String(result.stdout ?? '').trim() || undefined
  } catch {
    return undefined
  }
}

export async function main(): Promise<void> {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      version: { type: 'string' },
      'stage-id': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: false,
    strict: true,
  })
  const version = values.version
  if (!version) {
    logger.fail('promote: --version <x.y.z> is required.')
    process.exitCode = 1
    return
  }
  const dryRun = values['dry-run']
  const pkg = String(JSON.parse(readFileSync(PACKAGE_JSON, 'utf8')).name)

  // A public version needs no additional approval.
  const live = await publishedVersion(pkg)
  if (live === version) {
    logger.info(`promote: ${pkg}@${version} is already public.`)
  } else {
    const stageId = values['stage-id']
    if (!stageId) {
      logger.fail(
        'promote: --stage-id <id> is required until the version is public.',
      )
      logger.info('  Find it with: pnpm stage list')
      process.exitCode = 1
      return
    }

    const plan = planOtpRun({
      hasTty: Boolean(process.stdout.isTTY),
      npmVersion: await toolVersion('npm'),
      platform: process.platform,
      pnpmVersion: await toolVersion('pnpm'),
    })
    if (plan.strategy === 'unavailable') {
      logger.fail(
        `promote: no way to answer the 2FA challenge — ${plan.reason}`,
      )
      process.exitCode = 1
      return
    }
    const resolved = otpCommand(plan, process.platform, [
      'stage',
      'approve',
      stageId,
    ])!
    logger.info(`promote: ${plan.strategy} — ${plan.reason}`)
    logger.info(`  ${resolved.command} ${resolved.args.join(' ')}`)

    if (dryRun) {
      logger.info('promote: dry run — nothing executed.')
      return
    }

    logger.info('promote: a browser will open for the web-OTP challenge…')
    const approveCode = await runInherit(resolved.command, resolved.args)
    if (approveCode !== 0) {
      logger.fail(`promote: the approve exited ${approveCode}.`)
      process.exitCode = 1
      return
    }

    // Registry truth, not the exit status above.
    let served: string | undefined
    for (let i = 0; i < REGISTRY_POLL_ATTEMPTS; i += 1) {
      // A poll is sequential by definition.
      // eslint-disable-next-line no-await-in-loop -- a poll is sequential
      served = await publishedVersion(pkg)
      if (served === version) {
        break
      }
      // eslint-disable-next-line no-await-in-loop -- ditto.
      await sleep(REGISTRY_POLL_MS)
    }
    if (served !== version) {
      logger.fail(
        `promote: the registry still serves ${served ?? 'nothing'}; expected ${version}.`,
      )
      logger.info(
        '  Re-run this command — the already-public check makes that safe.',
      )
      process.exitCode = 1
      return
    }
    logger.success(`promote: ${pkg}@${version} is public.`)
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'promotes a staged npm package and verifies registry publication',
  help: `Usage: node .vowen/scripts/registry/npm/promote.mts [flags]
  --version <x.y.z>   the staged version to promote
  --stage-id <id>     select a specific stage record
  --dry-run           print the plan; no registry writes`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
