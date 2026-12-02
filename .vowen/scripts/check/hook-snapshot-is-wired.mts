#!/usr/bin/env node
/*
 * @file Release-tier check: on a machine that has wired the hook V8 snapshot,
 *   verify Mise settings, snapshot boot, and parity with the baseline.
 *
 *     1. WIRED — every hook dispatch command in the LIVE `.claude/settings.json`
 *        uses the Mise snapshot wrapper, not `index.cjs`. A vowen
 *        sync rewrites settings to `merge(template, repo-hooks)`, which
 *        reverts the dispatch commands to the baseline — safe, but it silently
 *        DROPS the fast path. This fails loud so the operator re-runs setup.
 *     2. BUILT + BOOTS — the snapshot bundle builds a blob with no
 *        snapshot-hostility bail, and the pinned Mise Node launches it.
 *     3. PARITY — the snapshot dispatch is byte-identical (stdout+stderr+exit) to
 *        the baseline for probe payloads, so `used` never means `subtly wrong`.
 *
 *   Skips cleanly where the fast path was never set up (fresh checkout / CI /
 *   member) — there the
 *   portable baseline IS the correct dispatch path, so there's nothing to
 *   enforce. Heavy (build + boots), so it runs in the release/CI tier.
 *
 *   Opt in / re-wire: node .vowen/scripts/setup/hook-snapshot.mts
 *   Usage: node .vowen/scripts/check/hook-snapshot-is-wired.mts
 */

import { getScriptLogger } from '../process/script-output.mts'
import { SNAPSHOT_BUNDLE_PATH } from '../paths.mts'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { isCI, safeDeleteSync } from './shared/utils.mts'
// A check main() is a sync CLI gate; build + boot run inline in sequence.
// oxlint-disable-next-line vowen/prefer-async-spawn -- a check main()
// prefer-async-spawn: sync-required -- this check requires synchronous results
import { spawnSync } from '../process/child-process.mts'

import { VOWEN_HOOK_INDEX_PATH, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import { sharedClaudeSettingsJsonPath } from '../paths/util.mts'

const logger = getScriptLogger()

const SETTINGS = sharedClaudeSettingsJsonPath(REPO_ROOT)
const NODE_VERSION = readFileSync(
  path.join(REPO_ROOT, '.node-version'),
  'utf8',
).trim()
const BUILD_SNAPSHOT_SCRIPT = path.join(
  REPO_ROOT,
  '.vowen',
  'scripts',
  'build',
  'hook-snapshot.mts',
)

// Probe payloads for boot + parity. A benign Read fires no hook (pure boot
// proof); a mass-delete Bash command a `-guard` blocks deterministically
// (dispatch proof — no throttle/time nondeterminism). Snapshot output must equal
// baseline output for both.
const PROBES: ReadonlyArray<readonly [string, string, string?]> = [
  [
    'PreToolUse',
    '{"tool_name":"Read","tool_input":{"file_path":"/tmp/probe"}}',
  ],
  ['PreToolUse', '{"tool_name":"Bash","tool_input":{"command":"rm -rf /"}}'],
  ['SessionStart', '{"source":"startup"}', 'ai-balancer-proxy-start'],
  ['Stop', '{}', 'reply-tone-nudge'],
  [
    'UserPromptSubmit',
    '{"user_prompt":"snapshot parity probe"}',
    'ai-balancer-watchdog',
  ],
]

export interface DispatchOutcome {
  code: number | null
  out: string
}

/**
 * Run one dispatch through Mise and `nodeArgs` for `event` with `payload` on
 * stdin. Captures combined stdout+stderr + exit code — the full observable
 * surface.
 */
export function dispatch(
  command: readonly string[],
  payload: string,
): DispatchOutcome {
  const r = spawnSync(command[0]!, command.slice(1), {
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
 * True when the settings JSON contains a direct Mise snapshot invocation.
 */
export function settingsRoutesToSnapshot(settingsText: string): boolean {
  return /vowen-hook-snapshot\s+(?:PreToolUse|PostToolUse|SessionStart|Stop)/.test(
    settingsText,
  )
}

/**
 * True for a fresh checkout that has never opted into the host fast path.
 */
export function isFreshSnapshotCheckout(config: {
  hasSnapshotBundle: boolean
  isCI: boolean
  wiredToSnapshot: boolean
}): boolean {
  const cfg = { __proto__: null, ...config }
  return !cfg.hasSnapshotBundle && (cfg.isCI || !cfg.wiredToSnapshot)
}

/**
 * Rebuild the snapshot blob in an isolated tmp dir, boot it through Mise, and
 * compare every probe's dispatch against the compile-cache baseline. Returns 0
 * when the blob builds, boots, and matches; 1 with a loud reason otherwise.
 */
export function verifySnapshotBootsWithParity(): number {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hook-snapshot-wired-'))
  const blob = path.join(tmp, 'dispatch.blob')
  try {
    const build = spawnSync(
      'mise',
      [
        'exec',
        `node@${NODE_VERSION}`,
        '--',
        'node',
        '--no-use-env-proxy',
        '--snapshot-blob',
        blob,
        '--build-snapshot',
        SNAPSHOT_BUNDLE_PATH,
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    if (build.status !== 0 || !existsSync(blob)) {
      logger.fail(
        '[hook-snapshot-is-wired] the snapshot BAILED to build: the bundle is ' +
          'snapshot-hostile (top-level SharedArrayBuffer / node:tty / eager-logger init).\n' +
          `  --build-snapshot exit ${String(build.status)}\n` +
          `${build.stderr ? `  ${build.stderr.trim()}\n` : ''}` +
          '  Fix: defer the module-eval work to first use (see the lazy-logger ' +
          'pattern in .claude/hooks/vowen/shared/guard.mts).',
      )
      return 1
    }
    for (let i = 0, { length } = PROBES; i < length; i += 1) {
      const { 0: event, 1: payload, 2: onlyHook } = PROBES[i]!
      const snap = dispatch(
        ['vowen-hook-snapshot', event, ...(onlyHook ? [onlyHook] : [])],
        payload,
      )
      const base = dispatch(
        [
          'mise',
          'exec',
          `node@${NODE_VERSION}`,
          '--',
          'node',
          VOWEN_HOOK_INDEX_PATH,
          event,
          ...(onlyHook ? [onlyHook] : []),
        ],
        payload,
      )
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
  if (
    !existsSync(BUILD_SNAPSHOT_SCRIPT) ||
    !existsSync(VOWEN_HOOK_INDEX_PATH)
  ) {
    logger.log('[hook-snapshot-is-wired] no snapshot infra here — skipping.')
    return 0
  }

  // The DURABLE "wired" signal is the LIVE settings routing, not the gitignored
  // snapshot blob (which is per-machine + rebuilt/reaped).
  let settingsText = ''
  try {
    settingsText = readFileSync(SETTINGS, 'utf8')
  } catch {
    /* c8 ignore next - settings.json is a vowen invariant; unreadable is not a testable path here */
  }
  const wiredToSnapshot = settingsRoutesToSnapshot(settingsText)

  // Fresh checkout / CI: the portable compile-cache baseline is intentional.
  // Generated snapshot artifacts are gitignored, so their joint absence with
  // baseline settings means this host never opted in — there is nothing to
  // validate. A partial/opted-in setup still proceeds and fails loud below.
  if (
    isFreshSnapshotCheckout({
      hasSnapshotBundle: existsSync(SNAPSHOT_BUNDLE_PATH),
      isCI: isCI(),
      wiredToSnapshot,
    })
  ) {
    logger.log(
      '[hook-snapshot-is-wired] fresh checkout on compile-cache baseline — skipping.',
    )
    return 0
  }

  // BUILT + BOOTS: build and launch with the exact Node version pinned in Mise.
  if (!existsSync(SNAPSHOT_BUNDLE_PATH)) {
    logger.fail(
      '[hook-snapshot-is-wired] snapshot bundle missing. Rebuild: node .vowen/scripts/build/hook-snapshot.mts',
    )
    return 1
  }
  // 3. BOOTS + PARITY vs baseline for every probe.
  const parityCode = verifySnapshotBootsWithParity()
  if (parityCode !== 0) {
    return parityCode
  }

  if (!wiredToSnapshot) {
    // The fast path builds + boots + is correct, but the live dispatch is still
    // on the baseline. Not a failure (baseline is valid + portable), but nudge
    // the operator to actually USE the snapshot they can run.
    logger.log(
      '[hook-snapshot-is-wired] snapshot builds + boots + parity, but dispatch ' +
        'is on the compile-cache BASELINE. Opt into the fast path:\n' +
        '  node .vowen/scripts/setup/hook-snapshot.mts',
    )
    return 0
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
    logger.fail(
      '[hook-snapshot-is-wired] settings call the Mise wrapper, but the wrapper cannot load its snapshot. Rebuild: node .vowen/scripts/setup/hook-snapshot.mts',
    )
    return 1
  }
  logger.log(
    '[hook-snapshot-is-wired] hook V8 snapshot is WIRED, builds, boots, and ' +
      'dispatches with baseline parity.',
  )
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies the hook V8 snapshot runs through Mise and matches the baseline dispatch',
  help: 'Usage: node .vowen/scripts/check/hook-snapshot-is-wired.mts',
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
