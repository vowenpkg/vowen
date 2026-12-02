#!/usr/bin/env node
/*
 * @file Build the V8 hook snapshot and wire the live dispatch commands to run it
 *   directly through Mise. The synced settings keep the portable Node entrypoint;
 *   rerun this step after sync to restore the machine-local snapshot command.
 *
 *   Usage:
 *     node .vowen/scripts/setup/hook-snapshot.mts                # build + wire
 *     node .vowen/scripts/setup/hook-snapshot.mts --no-wire      # build only, don't touch settings
 *     node .vowen/scripts/setup/hook-snapshot.mts --unwire       # revert live settings to the baseline
 */

import { getScriptArgs, scriptStdio } from '../process/script-output.mts'
import { runMain } from '../process/main/run.mts'
import { isMainModule } from '../process/is-main-module.mts'
// prefer-async-spawn: sync-required -- hook snapshot setup is a sync CLI
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger as getDefaultLogger } from '../process/script-output.mts'

import {
  baselineCommand,
  isDispatchCommand,
  miseSnapshotCommand,
  rewriteDispatchCommands,
} from '../hooks/wiring.mts'
import type { DispatchSettings } from '../hooks/wiring.mts'
import {
  DISPATCH_DIR,
  REPO_ROOT,
  SNAPSHOT_BUNDLE_PATH,
  VOWEN_HOOKS_DIR,
} from '../paths.mts'
import { hasVowenHookSource } from '../member/vowen-source-present.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { sharedClaudeSettingsJsonPath } from '../paths/util.mts'

import { SNAPSHOT_UNSUPPORTED_EXIT_CODE } from '../hooks/snapshot-build-result.mts'

const logger = getDefaultLogger()

const SETTINGS_PATH = sharedClaudeSettingsJsonPath(REPO_ROOT)
const NODE_VERSION = readFileSync(
  path.join(REPO_ROOT, '.node-version'),
  'utf8',
).trim()
const STABLE_BLOB_PATH = path.join(
  REPO_ROOT,
  '.cache',
  'vowen',
  'hook-dispatch.snapshot.blob',
)

// The baseline/Mise command vocabulary + the idempotent dispatch rewrite are
// the SINGLE source in .vowen/scripts/hooks/wiring.mts — shared verbatim with
// the sync merge (settings.mts), so the Mise form this step writes is the exact
// form the merge recognizes. Re-exported
// at the bottom for the setup unit test.

function currentBlobPath(): string {
  const query = [
    "const crypto = require('node:crypto')",
    "const fs = require('node:fs')",
    "const path = require('node:path')",
    `const dir = ${JSON.stringify(DISPATCH_DIR)}`,
    `const bundle = ${JSON.stringify(SNAPSHOT_BUNDLE_PATH)}`,
    "const { blobPath } = require(path.join(dir, 'snapshot-cache-path.cjs'))",
    "const hash = crypto.createHash('sha256').update(fs.readFileSync(bundle)).digest('hex').slice(0, 16)",
    "process.stdout.write(blobPath('dispatch', hash))",
  ].join(';')
  const resolved = spawnSync(
    'mise',
    ['exec', `node@${NODE_VERSION}`, '--', 'node', '-e', query],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  )
  if (resolved.error || resolved.status !== 0) {
    throw new Error(
      `Could not resolve snapshot blob with Mise: ${resolved.error?.message || resolved.stderr || resolved.status}`,
    )
  }
  return resolved.stdout.trim()
}

/**
 * Run a build script with the host node and return its exit status.
 */
function build(scriptRel: string, extraArgs: string[] = []): number | null {
  const r = spawnSync(
    'mise',
    [
      'exec',
      `node@${NODE_VERSION}`,
      '--',
      'node',
      path.join(REPO_ROOT, scriptRel),
      ...extraArgs,
    ],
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
  const unwire = argv.includes('--unwire')

  // --unwire is a pure settings revert, no rebuild — restore the baseline.
  if (unwire) {
    wireSettings(baselineCommand, 'compile-cache baseline')
    return
  }

  // A bundle-only member has no hook source — the rebuild passes below would
  // replace the release-shipped vowen-pack.generated.cjs with an empty one. The snapshot
  // fast path is a source-repo affordance only. Silent skip per the
  // no-narration doctrine.
  if (!hasVowenHookSource(REPO_ROOT, VOWEN_HOOKS_DIR)) {
    return
  }

  // Builds emit their own output via `stdio: 'inherit'`; no narration banner
  // needed here. Silent on success, loud on failure (below).
  if (build('.vowen/scripts/build/hook-bundle.mts') !== 0) {
    logger.error('Production bundle build failed.')
    process.exitCode = 1
    return
  }
  const snapshotStatus = build('.vowen/scripts/build/hook-snapshot.mts')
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
  if (noWire) {
    // Built artifacts only — silent per the no-narration doctrine.
    return
  }

  const blob = currentBlobPath()
  if (!existsSync(blob)) {
    logger.warn(
      `Snapshot blob missing at ${blob}; using the compile-cache baseline.`,
    )
    if (!wireSettings(baselineCommand, 'compile-cache baseline')) {
      process.exitCode = 1
    }
    return
  }
  mkdirSync(path.dirname(STABLE_BLOB_PATH), { recursive: true })
  copyFileSync(blob, STABLE_BLOB_PATH)
  const reshim = spawnSync('mise', ['reshim'], {
    cwd: REPO_ROOT,
    stdio: scriptStdio('inherit'),
  })
  if (reshim.error || reshim.status !== 0) {
    logger.warn(
      'Mise wrapper shim creation failed; using the compile-cache baseline.',
    )
    if (!wireSettings(baselineCommand, 'compile-cache baseline')) {
      process.exitCode = 1
    }
    return
  }
  const probe = spawnSync('vowen-hook-snapshot', ['VOWEN_SNAPSHOT_PROBE'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
  if (
    probe.error ||
    probe.status !== 0 ||
    !probe.stdout.includes('VOWEN_SNAPSHOT_OK')
  ) {
    logger.warn(
      'The Mise snapshot wrapper is unavailable; trust the project config and disable Mise safe mode, then retry. Using the compile-cache baseline.',
    )
    if (!wireSettings(baselineCommand, 'compile-cache baseline')) {
      process.exitCode = 1
    }
    return
  }
  wireSettings(miseSnapshotCommand, 'Mise snapshot wrapper')
}

const SCRIPT_META = {
  describe: 'configures the Mise hook snapshot command',
  help: 'Usage: node .vowen/scripts/setup/hook-snapshot.mts [options]',
  json: 'result' as const,
}
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}

export {
  baselineCommand,
  isDispatchCommand,
  miseSnapshotCommand,
  rewriteDispatchCommands,
}
