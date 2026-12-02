/*
 * @file The V8-startup-snapshot build entry for the vowen hook dispatcher.
 *
 *   This is the snapshot sibling of `dispatch-entry.mts`. Where the normal
 *   entry calls `runDispatcherCli()` UNCONDITIONALLY at module eval (the
 *   `index.cjs` loader + compile-cache path), this entry does ZERO per-run work
 *   at module eval. Built with `node --build-snapshot`, it:
 *
 *     1. At MODULE EVAL, the snapshot build pass: imports the static dispatch
 *        table + the pure `dispatch()` closure, heap state worth freezing, and
 *        registers a deserialize-main fn. Nothing reads stdin/argv/env/cwd, no
 *        Date.now()/Math.random(), no timers, no pending promise — so the build
 *        pass is SYNCHRONOUS and snapshot-clean.
 *     2. When BOOTING FROM THE BLOB (`node --snapshot-blob … <Event>`): the
 *        deserialize-main fn runs. ALL per-run work lives here — read the event
 *        arg, drain stdin, JSON.parse, run the hooks, surface output, exit.
 *
 *   ARGV LAYOUT GOTCHA: a snapshot-booted process has NO script path in argv
 *   (the "script" is the frozen blob), so the event arg is `process.argv[1]`,
 *   NOT `process.argv[2]` like the normal `node index.cjs <Event>` path. The
 *   deserialize-main reads argv[1].
 *
 *   The blob is Node-version + platform specific. The Mise wrapper pins Node to
 *   the version used to build the blob and supplies its stable cache path.
 */

// Load first: installs ES built-ins missing below Node 20 (sync defineProperty,
// snapshot-clean) so a blob built on an older Node — and the bundle fallback —
// runs on Node ≥18. Feature-detected → no-op where native.
import './es-polyfills.mts'

import process from 'node:process'
import v8 from 'node:v8'
import { createRequire } from 'node:module'

import { EXCLUDED_BUNDLE_PATH } from '../../../../../../.vowen/scripts/paths.mts'

import {
  dispatch,
  hookInTable,
  SINGLE_HOOK_NOT_FOUND_EXIT,
  SINGLE_HOOK_PROTOCOL,
  writeDispatchResult,
} from './dispatch-hook.mts'
import type {
  DispatchHookEntry,
  DispatchPayload,
  DispatchTable,
} from './dispatch-hook.mts'
import { EXCLUDED_HOOK_HINTS } from './dispatch-table.generated.mts'

// The snapshot-safe table freezes into the V8 blob. Hooks marked
// `@dispatch-snapshot-exclude` remain in the sibling runtime pack, which
// deserialize-main loads only when the event can dispatch one of them. This
// keeps native-handle module initialization out of V8 serialization while
// preserving dispatch coverage.

/**
 * Drain stdin to a string. Local to the deserialize-main path — the snapshot
 * build pass must NEVER touch stdin (a pending read = a pending promise = a
 * build-constraint violation). Mirrors the shared `readStdin`, inlined here so
 * the build entry has zero module-eval I/O wiring.
 */
function readStdin(): Promise<string> {
  return new Promise(resolve => {
    let buf = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', chunk => {
      buf += chunk
    })
    process.stdin.on('end', () => {
      resolve(buf)
    })
    process.stdin.on('error', () => {
      resolve(buf)
    })
  })
}

let excludedTableCache: DispatchTable | undefined

/**
 * Load the separate non-snapshot bundle only for events that can use it.
 */
function loadExcludedTable(): DispatchTable {
  if (excludedTableCache !== undefined) {
    return excludedTableCache
  }
  const pack = createRequire(EXCLUDED_BUNDLE_PATH)(EXCLUDED_BUNDLE_PATH) as {
    EXCLUDED_TABLE?: unknown
  }
  if (pack.EXCLUDED_TABLE === null || typeof pack.EXCLUDED_TABLE !== 'object') {
    throw new TypeError('excluded bundle does not export EXCLUDED_TABLE')
  }
  excludedTableCache = pack.EXCLUDED_TABLE as DispatchTable
  return excludedTableCache
}

function eventMayUseExcludedHooks(
  event: string,
  toolName: string | undefined,
): boolean {
  const tools = EXCLUDED_HOOK_HINTS[event]
  return (
    tools === null ||
    (tools !== undefined && toolName !== undefined && tools.includes(toolName))
  )
}

/**
 * The runtime entry: everything per-run lives here, run only when booting from
 * the blob. Reads the event from argv[1], snapshot argv layout, drains stdin,
 * dispatches, surfaces reminders/blocks, exits. Fail-open on every error.
 */
async function runSnapshotDispatcherCli(): Promise<void> {
  // Node 26 snapshot argv layout: [nodeBinary, <Event>, <onlyHook?>].
  // Node 27+ repeats nodeBinary at argv[1]: [nodeBinary, nodeBinary, <Event>, <onlyHook?>].
  const argStart =
    process.argv[1] === process.argv[0] || process.argv[1] === process.execPath
      ? 2
      : 1
  if (process.argv[argStart] === 'VOWEN_SNAPSHOT_PROBE') {
    process.stdout.write('VOWEN_SNAPSHOT_OK\n')
    return
  }
  const event = process.argv[argStart]
  if (!event) {
    process.exit(0)
  }
  const onlyHook = process.argv[argStart + 1]
  let raw: string
  try {
    raw = await readStdin()
  } catch {
    process.exit(0)
  }
  if (!raw.trim()) {
    process.exit(0)
  }
  let payload: DispatchPayload
  try {
    payload = JSON.parse(raw) as DispatchPayload
  } catch {
    process.exit(0)
  }
  const safeHookExists = onlyHook === undefined || hookInTable(event, onlyHook)
  const excludedHint = EXCLUDED_HOOK_HINTS[event]
  let excludedEntries: readonly DispatchHookEntry[] = []
  if (
    (onlyHook !== undefined && !safeHookExists && excludedHint !== undefined) ||
    (onlyHook === undefined &&
      eventMayUseExcludedHooks(event, payload.tool_name))
  ) {
    try {
      excludedEntries = loadExcludedTable()[event] ?? []
    } catch (error) {
      // oxlint-disable-next-line vowen/no-direct-stream-write -- A missing excluded pack must fail visibly; the snapshot logger is intentionally inert.
      process.stderr.write(
        `[vowen-dispatch] could not load excluded hook bundle at ${EXCLUDED_BUNDLE_PATH}: ${String(error)}\n`,
      )
      process.exit(1)
    }
  }
  if (
    onlyHook !== undefined &&
    !safeHookExists &&
    !excludedEntries.some(entry => entry.name === onlyHook)
  ) {
    // oxlint-disable-next-line vowen/no-direct-stream-write -- The snapshot logger is a no-op, so the missing-hook protocol diagnostic must reach stderr directly.
    process.stderr.write(
      `[vowen-dispatch] ${SINGLE_HOOK_PROTOCOL}: no bundled hook '${onlyHook}' for ${event}\n`,
    )
    process.exit(SINGLE_HOOK_NOT_FOUND_EXIT)
  }
  let result
  try {
    result = await dispatch(event, payload, onlyHook, excludedEntries)
  } catch {
    process.exit(0)
  }
  process.exit(writeDispatchResult(result, payload))
}

// Register the runtime entry with V8's snapshot machinery, but only during a
// build pass. When this module is ever run WITHOUT --build-snapshot (e.g. a
// dev sanity check), fall back to running runSnapshotDispatcherCli directly so the
// entry is still exercisable outside the snapshot flow.
if (v8.startupSnapshot.isBuildingSnapshot()) {
  v8.startupSnapshot.setDeserializeMainFunction(runSnapshotDispatcherCli)
} else {
  void runSnapshotDispatcherCli()
}
