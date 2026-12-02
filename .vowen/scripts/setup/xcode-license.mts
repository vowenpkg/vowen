#!/usr/bin/env node
import process from 'node:process'

import { getScriptArgs } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { resolveEcosystemOptions, skipResult } from './ecosystems.mts'

import type {
  EcosystemStepOptions,
  EcosystemStepResult,
  RunCommandResult,
} from './ecosystems.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const XCODEBUILD = '/usr/bin/xcodebuild'
const XCRUN = '/usr/bin/xcrun'

export function xcodeLicenseIsAccepted(result: RunCommandResult): boolean {
  return result.exitCode === 0
}

export function xcodeLicenseFailure(result: RunCommandResult): string {
  const output = `${result.stderr}\n${result.stdout}`.trim()
  if (/license agreements?/i.test(output)) {
    return 'Xcode license is not accepted'
  }
  if (
    /active developer directory|unable to find utility|not found/i.test(output)
  ) {
    return 'Xcode command-line tools are unavailable'
  }
  return `Xcode license status probe failed with exit ${result.exitCode}`
}

export async function probeXcodeLicense(
  options?: EcosystemStepOptions | undefined,
): Promise<RunCommandResult | undefined> {
  const { platform, runCommand } = resolveEcosystemOptions(options)
  return platform === 'darwin'
    ? runCommand(XCRUN, ['--find', 'git'], { silent: true })
    : undefined
}

export async function setupXcodeLicense(
  options?:
    | (EcosystemStepOptions & { accept?: boolean | undefined })
    | undefined,
): Promise<EcosystemStepResult> {
  const opts = {
    __proto__: null,
    ...options,
  } as EcosystemStepOptions & { accept?: boolean | undefined }
  const { logger, platform, runCommand } = resolveEcosystemOptions(opts)
  if (platform !== 'darwin') {
    return skipResult(logger, 'setup:xcode', 'non-macOS host')
  }

  const status = (await probeXcodeLicense(opts))!
  if (xcodeLicenseIsAccepted(status)) {
    logger.success('Xcode license is accepted.')
    return { ok: true, skipped: false }
  }

  if (!opts.accept) {
    logger.fail(
      `${xcodeLicenseFailure(status)}.\n` +
        '  Where: /usr/bin/xcrun --find git.\n' +
        '  Saw: developer tools refused to start; wanted an accepted Xcode license.\n' +
        '  Fix: run `pnpm run setup:xcode --accept` in a foreground terminal.',
    )
    return {
      ok: false,
      reason: 'Xcode license requires acceptance',
      skipped: false,
    }
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    logger.fail(
      'Xcode license acceptance requires a foreground terminal.\n' +
        '  Where: pnpm run setup:xcode --accept.\n' +
        '  Saw: no interactive terminal; wanted the standard administrator prompt.\n' +
        '  Fix: rerun the command in an attended terminal.',
    )
    return { ok: false, reason: 'foreground terminal required', skipped: false }
  }

  const accepted = await runCommand('sudo', [XCODEBUILD, '-license', 'accept'])
  if (accepted.exitCode !== 0) {
    logger.fail(
      'Xcode license acceptance failed.\n' +
        '  Where: sudo /usr/bin/xcodebuild -license accept.\n' +
        `  Saw: command exited ${accepted.exitCode}; wanted exit 0.\n` +
        '  Fix: resolve the administrator prompt or Xcode installation, then rerun.',
    )
    return {
      ok: false,
      reason: 'Xcode license acceptance failed',
      skipped: false,
    }
  }
  const verified = (await probeXcodeLicense(opts))!
  if (!xcodeLicenseIsAccepted(verified)) {
    logger.fail(
      'Xcode license acceptance did not verify.\n' +
        '  Where: /usr/bin/xcrun --find git after acceptance.\n' +
        `  Saw: exit ${verified.exitCode}; wanted exit 0.\n` +
        '  Fix: open Xcode once, finish first-launch tasks, then rerun.',
    )
    return {
      ok: false,
      reason: 'Xcode license verification failed',
      skipped: false,
    }
  }
  logger.success('Accepted and verified the Xcode license.')
  return { ok: true, skipped: false }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks the macOS Xcode license and accepts it only with the explicit --accept mode',
  help: `Usage: pnpm run setup:xcode [-- --accept]

  --accept  accept through the standard attended administrator prompt`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(
    async () =>
      (
        await setupXcodeLicense({
          accept: getScriptArgs().includes('--accept'),
        })
      ).ok
        ? 0
        : 1,
    SCRIPT_META,
  )
}
