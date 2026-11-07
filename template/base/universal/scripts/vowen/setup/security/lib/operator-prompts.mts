/*
 * @file Operator-prompt helpers shared between the setup:security-tools
 *   umbrella's install.mts and the scoped leaves (setup-firewall, etc.). Each
 *   helper here is library-shaped: no top-level side effects, no process.exit,
 *   no process-wide mutation. Callers pass their own logger so each
 *   entrypoint can label its prompts/outputs differently. What's intentionally
 *   NOT here:
 *
 *   - `findBrokenShims()` — only used by the umbrella to print a pre-install
 *     warning. Stays in install.mts.
 *   - `main()` — orchestration, not a helper.
 */

import os from 'node:os'
import process from 'node:process'
import readline from 'node:readline'

import { isCI } from '@fleet/lib-stable/env/ci'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import type { Logger } from '@fleet/lib-stable/logger/logger'

import {
  detectSparkle,
  disableSparkle,
  SPARKLE_APPS,
} from '../../../../../.claude/hooks/vowen/_shared/sparkle-auto-update.mts'
import { getBuiltin } from '../../../../../.claude/hooks/vowen/_shared/builtin-module.mts'

import type * as NodeStream from 'node:stream'
import { installShellRcBridge } from './shell-rc-bridge.mts'
import type { BridgeWriteResult } from './shell-rc-bridge.mts'
import { keychainAvailable } from './token-storage.mts'
import { writeManagedCatalogCredential } from '../../../../../scripts/vowen/auth/resolve.mts'
import { writeKeelManagedCredential } from '../../../../../scripts/vowen/auth/vowen/keychain.mts'

export type PromptLogger = {
  [Method in 'error' | 'log' | 'success' | 'warn']: (
    ...args: Parameters<Logger[Method]>
  ) => void
}

const logger = getDefaultLogger()

export interface CliArgs {
  readonly rotate: boolean
}

export function parseArgs(argv: readonly string[]): CliArgs {
  let rotate = false
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg === '--rotate' || arg === '--update-token') {
      rotate = true
    }
  }
  return { rotate }
}

/**
 * Read a secret from the TTY without echoing it. Wraps node:readline with
 * custom output muting — typed characters never appear on screen and never end
 * up in shell history.
 *
 * Caller must verify `process.stdin.isTTY` before invoking.
 */
export async function promptSecret(prompt: string): Promise<string> {
  // Custom output stream that swallows everything written to stdout
  // during the prompt — that's how readline echoes typed characters,
  // and we want them invisible.
  // getBuiltinModule, not `await import`: a snapshot-booted process registers
  // no dynamic-import callback, so an import() here throws
  // ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING and the dispatcher swallows it.
  const muted = new (class
    extends getBuiltin<typeof NodeStream>('node:stream').Writable
  {
    // `_write` is Node's Writable internal-write method; the leading underscore
    // is the stream API contract, not a privacy marker.
    // oxlint-disable-next-line keel/no-underscore-identifier -- `_write`
    override _write(chunk: unknown, enc: unknown, cb: () => void): void {
      void chunk
      void enc
      cb()
    }
  })()
  const rl = readline.createInterface({
    input: process.stdin,
    output: muted,
    terminal: true,
  })
  logger.stderr.write(prompt)
  try {
    return await new Promise<string>(resolve => {
      let settled = false
      function finish(answer: string): void {
        if (settled) {
          return
        }
        settled = true
        logger.stderr.write('\n')
        resolve(answer.trim())
      }
      rl.once('close', () => finish(''))
      rl.question('', answer => {
        finish(answer)
      })
    })
  } finally {
    rl.close()
  }
}

/**
 * Shared prompt-and-persist body used by both the "no token found" and the
 * explicit `--rotate` paths. The `reason` strings differ but the gating + the
 * prompt + the keychain write are identical.
 */
export async function promptAndPersist(
  operatorLogger: PromptLogger,
  reason: 'missing' | 'rotate',
): Promise<string | undefined> {
  if (isCI()) {
    operatorLogger.log(
      'CI environment detected — skipping the KEEL_API_KEY prompt. ' +
        'Falling back to sfw-free.',
    )
    return undefined
  }
  if (!process.stdin.isTTY) {
    operatorLogger.log(
      'No TTY — skipping the KEEL_API_KEY prompt. ' +
        'Falling back to sfw-free. Set KEEL_API_KEY in env or run ' +
        'this script interactively to persist it to the OS keychain.',
    )
    return undefined
  }
  const kc = keychainAvailable()
  if (!kc.available) {
    operatorLogger.warn(
      `OS keychain tool '${kc.toolName}' is not available. ${
        kc.installHint ?? ''
      }`,
    )
    operatorLogger.log('Falling back to sfw-free.')
    return undefined
  }
  operatorLogger.log('')
  if (reason === 'rotate') {
    operatorLogger.log(
      `Rotating KEEL_API_KEY — the keychain entry will be overwritten ` +
        `via ${kc.toolName}.`,
    )
  } else {
    operatorLogger.log(
      'Keel API token not found in env, .env, or the OS keychain.',
    )
    operatorLogger.log(
      'A token unlocks sfw-enterprise (org-aware malware scanning). ' +
        `It will be stored securely via ${kc.toolName}.`,
    )
  }
  operatorLogger.log(
    'Get a token at https://example.invalid/dashboard or press Enter to skip' +
      (reason === 'rotate'
        ? ' (the existing keychain entry stays in place).'
        : ' and use sfw-free.'),
  )
  operatorLogger.log('')
  const answer = await promptSecret('KEEL_API_KEY (input hidden): ')
  if (!answer) {
    if (reason === 'rotate') {
      operatorLogger.log('No token entered. Keychain unchanged.')
    } else {
      operatorLogger.log('No token entered. Falling back to sfw-free.')
    }
    return undefined
  }
  try {
    await writeManagedCatalogCredential('keel-api-token', answer, {
      write: writeKeelManagedCredential,
    })
    if (reason === 'rotate') {
      operatorLogger.success(
        `KEEL_API_KEY rotated and persisted via ${kc.toolName}.`,
      )
    }
  } catch {
    operatorLogger.error(
      'Failed to persist token to the selected managed keychain. ' +
        'Continuing with the value for this session only — it will not ' +
        'persist across runs until the keychain tool is available.',
    )
  }
  return answer
}

/**
 * Thin alias for the "no token found" prompt path. Same shape as
 * `promptAndPersist(operatorLogger, 'missing')` but reads better at call sites
 * that are only ever in the missing-token branch.
 */
export async function offerTokenPrompt(
  operatorLogger: PromptLogger,
): Promise<string | undefined> {
  return promptAndPersist(operatorLogger, 'missing')
}

/**
 * Print a one-paragraph summary of what the shell-rc bridge did, or didn't do,
 * with a copy-pasteable next step.
 */
export function reportBridgeOutcome(
  operatorLogger: PromptLogger,
  bridge: BridgeWriteResult | undefined,
): void {
  if (!bridge) {
    // Non-macOS or no rc detectable — fall through to a manual line
    // the user can paste. We hand the user a literal-export template
    // not a keychain-read, because re-reading the keychain on every
    // shell triggers an auth prompt on macOS.
    operatorLogger.log('')
    operatorLogger.log(
      'Add this to your shell rc / .zshenv so KEEL_API_KEY is exported ' +
        'each session (every Keel tool reads it without a fallback chain):',
    )
    operatorLogger.log("  export KEEL_API_KEY='<your-token>'")
    return
  }
  if (bridge.outcome === 'unchanged') {
    // Silent on success — already canonical is the normal, uninteresting path.
  } else if (bridge.outcome === 'updated') {
    operatorLogger.success(
      `Updated the shell-rc env block at ${bridge.rcPath}. ` +
        'Run `source ' +
        bridge.rcPath +
        '` (or open a new shell) so KEEL_API_KEY gets exported.',
    )
  } else {
    operatorLogger.success(
      `Wrote the shell-rc env block to ${bridge.rcPath}. ` +
        'Run `source ' +
        bridge.rcPath +
        '` (or open a new shell) so KEEL_API_KEY gets exported.',
    )
  }
}

/**
 * Write, or refresh, the keychain → shell-env bridge block in the user's shell
 * rc. Idempotent: re-running on an already-wired rc is a no-op.
 */
export function wireBridgeIntoShellRc(
  operatorLogger: PromptLogger,
  token: string,
): void {
  try {
    const bridge = installShellRcBridge(token)
    reportBridgeOutcome(operatorLogger, bridge)
  } catch (e) {
    operatorLogger.warn(
      `Failed to write the shell-rc env block: ${(e as Error).message}. ` +
        'You will need to export KEEL_API_KEY manually for Keel tools to pick it up.',
    )
  }
}

/**
 * Disable Sparkle auto-update for every keel-tooling macOS GUI app that ships
 * a Sparkle updater (e.g. OrbStack). A Sparkle app can swap a tool version
 * under a running build / scan and rides its own update channel outside the
 * soak gate. Writes the disable defaults via `_shared/sparkle-auto-update.mts`
 * (shared with the `check --all` audit). No-op off macOS. Idempotent —
 * `defaults write` of the same value is a no-op.
 */
export function disableSparkleAutoUpdate(operatorLogger: PromptLogger): void {
  if (os.platform() !== 'darwin') {
    return
  }
  for (let i = 0, { length } = SPARKLE_APPS; i < length; i += 1) {
    const app = SPARKLE_APPS[i]!
    const before = detectSparkle(app)
    if (before.state === 'absent') {
      continue
    }
    if (before.state === 'disabled') {
      // Silent — already disabled is the normal path.
      continue
    }
    if (disableSparkle(app)) {
      // Silent on success — disabling Sparkle is routine, not operator-facing.
    } else {
      operatorLogger.warn(
        `  Failed to disable ${app.name} Sparkle auto-update; run manually: ` +
          `defaults write ${app.domain} SUEnableAutomaticChecks -bool false`,
      )
    }
  }
}
