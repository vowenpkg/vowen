#!/usr/bin/env node
/*
 * @file Setup step — build the per-machine V8 startup-snapshot fast path for the
 *   keel hook dispatcher, and (on POSIX) wire the live `.claude/settings.json`
 *   dispatch commands at the native launcher.
 *
 *   THE LAYERS, and why this step exists.
 *
 *   The cascaded, keel-canonical `settings.json` points every dispatch event at
 *   `node "$CLAUDE_PROJECT_DIR"/.claude/hooks/vowen/index.cjs <Event>`
 *   — the V8 COMPILE-CACHE path. That bundle (`index.cjs` → `keel-pack.generated.cjs`) holds
 *   the COMPLETE 190-hook set and is correct on every OS/arch with zero
 *   per-machine state, so it is the always-safe baseline that ships to every
 *   keel repo. It is also the launcher's own fail-open target.
 *
 *   On top of that baseline this step adds the faster path for THIS machine:
 *
 *     1. Rebuild the production bundle (`index.cjs`/`keel-pack.generated.cjs`), the snapshot
 *        bundle, and the runtime-keyed blob, so the compile-cache baseline is
 *        current and a matching blob exists for the host node × arch × V8 tag.
 *     2. Compile the native launcher for the HOST os/arch + freeze its sidecars
 *        (`node.path`, `snapshot-blob.path`).
 *     3. POSIX: rewrite the LIVE `.claude/settings.json` dispatch commands to the
 *        launcher binary. The launcher re-execs `node --snapshot-blob <blob>
 *        <Event>` in ONE process transition (`execv` replaces the launcher image
 *        — no parent node, no second resident process), and FAILS OPEN to
 *        `node index.cjs <Event>`, the compile-cache baseline, on any
 *        missing/blank sidecar, a vanished/mismatched blob, or any error. So the
 *        wired fast path is byte-equivalent to the baseline and never less
 *        correct — worst case is the, complete, correct, compile-cache path.
 *
 *     4. WINDOWS: there is no image-replacing `execv`; the launcher
 *        `CreateProcess`es node + waits, keeping a thin native parent resident.
 *        Whether that still beats the single-process compile-cache path is a
 *        Windows-CI question (CreateProcess is heavier than execv). So by DEFAULT
 *        this step builds the `.exe` launcher but LEAVES settings on the
 *        compile-cache baseline; pass `--win-launcher` to wire the `.exe` once CI
 *        confirms the win. Correctness is identical either way via fail-open.
 *
 *   IDEMPOTENT + cascade-aware. The launcher command is per-machine state that
 *   the KEEL cascade does not know about: a cascade rewrites `settings.json` to
 *   `merge(template, repo-hooks)`, which reverts the dispatch commands to the
 *   compile-cache baseline. That revert is SAFE (it lands on the correct
 *   baseline, never a broken state) — re-run this step after a cascade to
 *   restore the launcher fast path. Re-running with the launcher already wired is
 *   a no-op.
 *
 *   Usage:
 *     node scripts/vowen/setup/hook-snapshot.mts                # build + wire (POSIX)
 *     node scripts/vowen/setup/hook-snapshot.mts --win-launcher # also wire on Windows
 *     node scripts/vowen/setup/hook-snapshot.mts --no-wire      # build only, don't touch settings
 *     node scripts/vowen/setup/hook-snapshot.mts --unwire       # revert live settings to the baseline
 */

import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { getScriptArgs, scriptStdio } from '../process/script-output.mts'
import { runMain } from '../process/main/run.mts'
import { isMainModule } from '../process/is-main-module.mts'
// prefer-async-spawn: sync-required -- hook snapshot setup is a sync CLI
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger as getDefaultLogger } from '../process/script-output.mts'

import {
  baselineCommand,
  isDispatchCommand,
  launcherCommand,
  rewriteDispatchCommands,
} from '../hooks/wiring.mts'
import type { DispatchSettings } from '../hooks/wiring.mts'
import { DISPATCH_DIR, REPO_ROOT } from '../paths.mts'
import { hasKeelHookSource } from '../member/vowen-source-present.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { sharedClaudeSettingsJsonPath } from '../paths/util.mts'

import { SNAPSHOT_UNSUPPORTED_EXIT_CODE } from '../hooks/snapshot-build-result.mts'

const logger = getDefaultLogger()

const SETTINGS_PATH = sharedClaudeSettingsJsonPath(REPO_ROOT)

// The baseline/launcher command vocabulary + the idempotent dispatch rewrite are
// the SINGLE source in scripts/vowen/hooks/wiring.mts — shared verbatim with
// the cascade merge (settings.mts), so the launcher form this step writes is the
// exact form the merge PRESERVES and the drift check CANONICALIZES. Re-exported
// at the bottom for the setup unit test.

/**
 * Run a build script with the host node and return its exit status.
 */
function build(scriptRel: string, extraArgs: string[] = []): number | null {
  const r = spawnSync(
    process.execPath,
    [path.join(REPO_ROOT, scriptRel), ...extraArgs],
    { cwd: REPO_ROOT, stdio: scriptStdio('inherit') },
  )
  return r.status
}

export function wireSettings(
  make: (event: string) => string,
  label: string,
): boolean {
  if (!existsSync(SETTINGS_PATH)) {
    logger.warn(`.claude/settings.json absent — skipping the ${label} wire.`)
    return false
  }
  let settings: DispatchSettings
  try {
    settings = JSON.parse(
      readFileSync(SETTINGS_PATH, 'utf8'),
    ) as DispatchSettings
  } catch (e) {
    logger.error(`.claude/settings.json is not valid JSON: ${String(e)}.`)
    return false
  }
  const changed = rewriteDispatchCommands(settings, make)
  if (changed === 0) {
    // Silent on success — already wired is the normal, uninteresting path.
    return true
  }
  writeThroughMirrorLock(
    SETTINGS_PATH,
    `${JSON.stringify(settings, null, 2)}\n`,
  )
  // Operator action: the new wiring only takes effect after a restart.
  logger.success(
    `Wired ${changed} dispatch command(s) to the ${label}. ` +
      `Restart Claude Code for it to take effect.`,
  )
  return true
}

export function main(): void {
  const argv = getScriptArgs()
  const noWire = argv.includes('--no-wire')
  const winLauncher = argv.includes('--win-launcher')
  const wireLauncher = argv.includes('--wire-launcher')
  const unwire = argv.includes('--unwire')
  const isWin = isWin32()

  // --unwire is a pure settings revert, no rebuild — restore the baseline.
  if (unwire) {
    wireSettings(baselineCommand, 'compile-cache baseline')
    return
  }

  // A bundle-only member has no hook source — the rebuild passes below would
  // replace the release-shipped keel-pack.generated.cjs with an empty one. The snapshot
  // fast path is a source-repo affordance only. Silent skip per the
  // no-narration doctrine.
  if (!hasKeelHookSource(REPO_ROOT)) {
    return
  }

  // Builds emit their own output via `stdio: 'inherit'`; no narration banner
  // needed here. Silent on success, loud on failure (below).
  if (build('scripts/vowen/build/hook-bundle.mts') !== 0) {
    logger.error('Production bundle build failed.')
    process.exitCode = 1
    return
  }
  const snapshotStatus = build('scripts/vowen/build/hook-snapshot.mts')
  if (snapshotStatus === SNAPSHOT_UNSUPPORTED_EXIT_CODE) {
    logger.warn(
      'Node snapshot serialization is unsupported on this host; using the compile-cache baseline.',
    )
    if (!noWire && !wireSettings(baselineCommand, 'compile-cache baseline')) {
      process.exitCode = 1
    }
    return
  }
  if (snapshotStatus !== 0) {
    logger.error('Snapshot bundle/blob build failed.')
    process.exitCode = 1
    return
  }
  if (build('scripts/vowen/build/snapshot-launcher.mts') !== 0) {
    // A launcher build failure is non-fatal: the compile-cache baseline is the
    // correct path with or without the launcher, so leave settings alone and
    // report — do not block setup.
    logger.warn(
      'Launcher build failed — staying on the compile-cache baseline (correct, ' +
        'just without the per-machine snapshot fast path).',
    )
    return
  }

  if (noWire) {
    // Built artifacts only — silent per the no-narration doctrine.
    return
  }

  const launcherBin = path.join(
    DISPATCH_DIR,
    isWin ? 'dispatch-launcher.exe' : 'dispatch-launcher',
  )
  if (!existsSync(launcherBin)) {
    logger.warn(
      `Launcher binary missing at ${launcherBin}; staying on the compile-cache baseline.`,
    )
    return
  }

  if (isWin && !winLauncher) {
    // Phase-1 verdict: the Windows launcher keeps a resident native parent
    // (CreateProcess + wait, no execv), so whether it beats the single-process
    // compile-cache path is CI-confirm-only. Default to the baseline; opt in
    // with --win-launcher once Windows CI confirms the win. Silent per the
    // no-narration doctrine — the baseline is correct, just without the
    // per-machine fast path.
    return
  }

  if (!wireLauncher) {
    // The launcher is a per-machine V8-snapshot fast path — a marginal win over
    // the always-present compile-cache baseline. Pinning it into the TRACKED
    // settings.json is FRAGILE: EDR / cleanup reaps the launcher binary, and the
    // committed dispatch then points at an absent file → every hook fails open
    // guards inert, keel-wide, silently. Default to the resilient baseline;
    // opt in with --wire-launcher only on a machine where the launcher persists.
    // Silent per the no-narration doctrine.
    return
  }
  wireSettings(launcherCommand, 'snapshot launcher')
}

const SCRIPT_META = {
  describe: 'configures the hook snapshot launcher',
  help: 'Usage: node scripts/vowen/setup/hook-snapshot.mts [options]',
  json: 'result' as const,
}
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

export {
  baselineCommand,
  isDispatchCommand,
  launcherCommand,
  rewriteDispatchCommands,
}
