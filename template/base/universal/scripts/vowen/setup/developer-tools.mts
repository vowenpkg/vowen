#!/usr/bin/env node
/**
 * @file `setup:developer-tools` — offer a macOS-only, explicit opt-in to add
 *   the current terminal to Developer Tools. macOS applies this exemption to
 *   every process the terminal launches; it cannot be scoped to compiler
 *   output or SFW alone. On macOS CI it enables the exemption automatically;
 *   interactive local setup defaults to enabling it.
 */

import process from 'node:process'

import { isCI } from '@fleet/lib-stable/env/ci'
import { confirm } from '@fleet/lib-stable/stdio/prompts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { resolveEcosystemOptions, skipResult } from './ecosystems.mts'

import type {
  EcosystemStepOptions,
  EcosystemStepResult,
} from './ecosystems.mts'
import type { ScriptMeta } from '../process/main/run.mts'
const PRIVACY_SECURITY_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy'

async function promptForDeveloperTools(): Promise<boolean> {
  return (await confirm({
    default: true,
    message:
      'macOS Developer Tools can speed up local compiler/test loops by ' +
      'excluding processes started by this terminal from XProtect checks. ' +
      'This also applies to every other process launched by the terminal, ' +
      'including SFW. This changes your local security posture. Enable it?',
  })) as boolean
}

/**
 * Offer the opt-in only on an interactive macOS developer machine. The command
 * opens the System Settings enrollment path; the developer must still enable
 * their terminal there and restart it before the change takes effect.
 */
export async function setupDeveloperTools(
  options?: EcosystemStepOptions | undefined,
): Promise<EcosystemStepResult> {
  const {
    logger: setupLogger,
    platform,
    runCommand,
  } = resolveEcosystemOptions(options)
  if (platform !== 'darwin') {
    return skipResult(setupLogger, 'setup:developer-tools', 'non-macOS host')
  }
  const inCI = isCI()
  if (!inCI && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    return skipResult(
      setupLogger,
      'setup:developer-tools',
      'no interactive terminal',
    )
  }
  if (!inCI && !(await promptForDeveloperTools())) {
    return skipResult(
      setupLogger,
      'setup:developer-tools',
      'developer declined',
    )
  }

  setupLogger.log(
    'setup:developer-tools — requesting macOS Developer Tools enrollment',
  )
  const enrolled = await runCommand('sudo', [
    'spctl',
    'developer-mode',
    'enable-terminal',
  ])
  if (enrolled.exitCode !== 0) {
    setupLogger.fail(
      'setup:developer-tools: macOS enrollment command failed.\n' +
        `  Saw: sudo spctl developer-mode enable-terminal exited ${enrolled.exitCode}.\n` +
        '  Fix: resolve the macOS prompt or run the command manually, then re-run setup.',
    )
    return {
      ok: false,
      reason: 'Developer Tools enrollment failed',
      skipped: false,
    }
  }
  if (!inCI) {
    const settings = await runCommand('open', [PRIVACY_SECURITY_SETTINGS_URL])
    if (settings.exitCode !== 0) {
      setupLogger.warn(
        'Developer Tools enrollment succeeded, but System Settings could not be opened. Open System Settings → Privacy & Security → Developer Tools manually.',
      )
    }
  }
  setupLogger.success(
    inCI
      ? 'Developer Tools enrollment requested for the CI process tree.'
      : 'Developer Tools enrollment requested. In System Settings → Privacy & Security → Developer Tools, enable this terminal, then restart it.',
  )
  return { ok: true, skipped: false }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'offers the macOS Developer Tools terminal exemption as an explicit opt-in',
  help: 'Usage: pnpm run setup:developer-tools',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(async () => ((await setupDeveloperTools()).ok ? 0 : 1), SCRIPT_META)
}
