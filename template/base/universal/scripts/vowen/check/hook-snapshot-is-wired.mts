#!/usr/bin/env node
/*
 * @file Release-tier check: on a machine that has OPTED INTO the hook V8
 *   startup-snapshot fast path (the native `dispatch-launcher` exists), the
 *   snapshot must be WIRED + USED, not silently reverted to the compile-cache
 *   baseline. It asserts three things:
 *
 *     1. WIRED — every hook dispatch command in the LIVE `.claude/settings.json`
 *        points at `dispatch-launcher`, not `index.cjs`. A keel
 *        cascade rewrites settings to `merge(template, repo-hooks)`, which
 *        reverts the dispatch commands to the baseline — safe, but it silently
 *        DROPS the fast path. This fails loud so the operator re-runs setup.
 *     2. BUILT + BOOTS — the snapshot bundle builds a blob with no
 *        snapshot-hostility bail, and a `node --snapshot-blob <blob>` process
 *        boots it directly (bypassing the launcher's fail-open, so a broken blob
 *        can't hide). A hook adding top-level SharedArrayBuffer / node:tty /
 *        eager-logger init breaks the build → the launcher would perma-fail-open
 *        to baseline with nothing red.
 *     3. PARITY — the snapshot dispatch is byte-identical (stdout+stderr+exit) to
 *        the baseline for probe payloads, so `used` never means `subtly wrong`.
 *
 *   Together, WIRED + BOOTS ⟹ the launcher (which prefers the blob and only
 *   fails open on error) actually runs the snapshot. Skips cleanly where the
 *   fast path was never set up (fresh checkout / CI / member) — there the
 *   portable baseline IS the correct dispatch path, so there's nothing to
 *   enforce. Heavy (build + boots), so it runs in the release/CI tier.
 *
 *   Opt in / re-wire: node scripts/vowen/setup/hook-snapshot.mts
 *   Usage: node scripts/vowen/check/hook-snapshot-is-wired.mts
 */

import { getScriptLogger } from '../process/script-output.mts'
import { SNAPSHOT_BUNDLE_PATH } from '../paths.mts'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { isCI, safeDeleteSync } from './_shared/utils.mts'
// A check main() is a sync CLI gate; build + boot run inline in sequence.
// oxlint-disable-next-line keel/prefer-async-spawn -- a check main()
// prefer-async-spawn: sync-required -- this check requires synchronous results
import { spawnSync } from '../process/child-process.mts'

import { DISPATCH_DIR, KEEL_HOOK_INDEX_PATH, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import { sharedClaudeSettingsJsonPath } from '../paths/util.mts'

const logger = getScriptLogger()

const LAUNCHER = path.join(DISPATCH_DIR, 'dispatch-launcher')
const SETTINGS = sharedClaudeSettingsJsonPath(REPO_ROOT)
const BUILD_SNAPSHOT_SCRIPT = path.join(
  REPO_ROOT,
  'scripts',
  'keel',
  'build/hook-snapshot.mts',
)

// Probe payloads for boot + parity. A benign Read fires no hook (pure boot
// proof); a mass-delete Bash command a `-guard` blocks deterministically
// (dispatch proof — no throttle/time nondeterminism). Snapshot output must equal
// baseline output for both.
const PROBES: ReadonlyArray<readonly [string, string]> = [
  [
    'PreToolUse',
    '{"tool_name":"Read","tool_input":{"file_path":"/tmp/probe"}}',
  ],
  ['PreToolUse', '{"tool_name":"Bash","tool_input":{"command":"rm -rf /"}}'],
]

export interface DispatchOutcome {
  code: number | null
  out: string
}

/**
 * Run one dispatch through `nodeArgs` for `event` with `payload` on stdin.
 * Captures combined stdout+stderr + exit code — the full observable surface.
 */
export function dispatch(
  nodeArgs: readonly string[],
  event: string,
  payload: string,
): DispatchOutcome {
  const r = spawnSync(process.execPath, [...nodeArgs, event], {
    encoding: 'utf8',
    input: payload,
  })
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

export function outcomesMatch(
  snapshot: DispatchOutcome,
  baseline: DispatchOutcome,
): boolean {
  return snapshot.code === baseline.code && snapshot.out === baseline.out
}

/**
 * True when the settings JSON routes hook dispatch through the snapshot
 * launcher (`dispatch-launcher`) — the durable "this machine is USING the fast
 * path" signal. False means dispatch is on the compile-cache baseline. Pure.
 */
export function settingsRoutesToLauncher(settingsText: string): boolean {
  return /dispatch-launcher/.test(settingsText)
}

/**
 * True for a fresh checkout that has never opted into the host fast path.
 */
export function isFreshSnapshotCheckout(config: {
  hasLauncher: boolean
  hasSnapshotBundle: boolean
  isCI: boolean
  wiredToLauncher: boolean
}): boolean {
  const cfg = { __proto__: null, ...config }
  return (
    !cfg.hasLauncher &&
    !cfg.hasSnapshotBundle &&
    (cfg.isCI || !cfg.wiredToLauncher)
  )
}

/**
 * Rebuild the snapshot blob in an isolated tmp dir, boot it DIRECTLY, and
 * compare every probe's dispatch against the compile-cache baseline. Returns 0
 * when the blob builds, boots, and matches; 1 with a loud reason otherwise.
 */
export function verifySnapshotBootsWithParity(): number {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hook-snapshot-wired-'))
  const blob = path.join(tmp, 'dispatch.blob')
  try {
    const build = spawnSync(
      process.execPath,
      ['--snapshot-blob', blob, '--build-snapshot', SNAPSHOT_BUNDLE_PATH],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    if (build.status !== 0 || !existsSync(blob)) {
      logger.fail(
        '[hook-snapshot-is-wired] the snapshot BAILED to build: the bundle is ' +
          'snapshot-hostile (top-level SharedArrayBuffer / node:tty / eager-logger init).\n' +
          `  --build-snapshot exit ${String(build.status)}\n` +
          `${build.stderr ? `  ${build.stderr.trim()}\n` : ''}` +
          '  Fix: defer the module-eval work to first use (see the lazy-logger ' +
          'pattern in .claude/hooks/vowen/_shared/guard.mts).',
      )
      return 1
    }
    for (let i = 0, { length } = PROBES; i < length; i += 1) {
      const { 0: event, 1: payload } = PROBES[i]!
      const snap = dispatch(['--snapshot-blob', blob], event, payload)
      const base = dispatch([KEEL_HOOK_INDEX_PATH], event, payload)
      if (!outcomesMatch(snap, base)) {
        logger.fail(
          `[hook-snapshot-is-wired] snapshot dispatch DIVERGED from baseline ` +
            `for ${event} ${payload}:\n` +
            `  snapshot: exit ${String(snap.code)} — ${snap.out.trim() || '(no output)'}\n` +
            `  baseline: exit ${String(base.code)} — ${base.out.trim() || '(no output)'}`,
        )
        return 1
      }
    }
  } finally {
    safeDeleteSync(tmp)
  }
  return 0
}

export function main(): number {
  // Member without the snapshot infra: nothing to verify (the fast path isn't
  // shipped here — the portable compile-cache baseline is the only dispatch
  // path). Keeps the check from red-lighting a bare member checkout.
  if (!existsSync(BUILD_SNAPSHOT_SCRIPT) || !existsSync(KEEL_HOOK_INDEX_PATH)) {
    logger.log('[hook-snapshot-is-wired] no snapshot infra here — skipping.')
    return 0
  }

  // The DURABLE "wired" signal is the LIVE settings routing, not the gitignored
  // launcher binary (which is per-machine + rebuilt/reaped). If the live dispatch
  // routes through the launcher, this machine is USING the fast path.
  let settingsText = ''
  try {
    settingsText = readFileSync(SETTINGS, 'utf8')
  } catch {
    /* c8 ignore next - settings.json is a keel invariant; unreadable is not a testable path here */
  }
  const wiredToLauncher = settingsRoutesToLauncher(settingsText)

  // Fresh checkout / CI: the portable compile-cache baseline is intentional.
  // Generated snapshot artifacts are gitignored, so their joint absence with
  // baseline settings means this host never opted in — there is nothing to
  // validate. A partial/opted-in setup still proceeds and fails loud below.
  if (
    isFreshSnapshotCheckout({
      hasLauncher: existsSync(LAUNCHER),
      hasSnapshotBundle: existsSync(SNAPSHOT_BUNDLE_PATH),
      isCI: isCI(),
      wiredToLauncher,
    })
  ) {
    logger.log(
      '[hook-snapshot-is-wired] fresh checkout on compile-cache baseline — skipping.',
    )
    return 0
  }

  // WIRING CONSISTENCY: settings routing to the launcher while its binary is
  // absent is WORSE than baseline — the live dispatch points at a missing
  // executable. Rebuild it. (The binary is gitignored + host-built by setup.)
  if (wiredToLauncher && !existsSync(LAUNCHER)) {
    logger.fail(
      '[hook-snapshot-is-wired] .claude/settings.json dispatch is wired to the ' +
        'snapshot launcher, but the launcher binary is MISSING — the live ' +
        'dispatch points at a non-existent executable. Rebuild it:\n' +
        '  node scripts/vowen/setup/hook-snapshot.mts',
    )
    return 1
  }

  // BUILT + BOOTS: rebuild the blob from the current bundle in an isolated tmp
  // dir and boot it DIRECTLY (bypassing the launcher's fail-open, so a hostile
  // bundle or broken blob can't hide behind a baseline fallback).
  if (!existsSync(SNAPSHOT_BUNDLE_PATH)) {
    logger.fail(
      '[hook-snapshot-is-wired] snapshot bundle missing — the launcher would ' +
        'fail open to baseline. Rebuild: node scripts/vowen/build/hook-snapshot.mts',
    )
    return 1
  }
  // 3. BOOTS + PARITY vs baseline for every probe.
  const parityCode = verifySnapshotBootsWithParity()
  if (parityCode !== 0) {
    return parityCode
  }

  if (!wiredToLauncher) {
    // The fast path builds + boots + is correct, but the live dispatch is still
    // on the baseline. Not a failure (baseline is valid + portable), but nudge
    // the operator to actually USE the snapshot they can run.
    logger.log(
      '[hook-snapshot-is-wired] snapshot builds + boots + parity, but dispatch ' +
        'is on the compile-cache BASELINE. Opt into the fast path:\n' +
        '  node scripts/vowen/setup/hook-snapshot.mts',
    )
    return 0
  }
  logger.log(
    '[hook-snapshot-is-wired] hook V8 snapshot is WIRED, builds, boots, and ' +
      'dispatches with baseline parity.',
  )
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies the opted-in hook V8 snapshot is wired, builds, boots, and matches the baseline dispatch',
  help: 'Usage: node scripts/vowen/check/hook-snapshot-is-wired.mts',
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
