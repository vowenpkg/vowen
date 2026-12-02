#!/usr/bin/env node
import { scriptStdio } from '../process/script-output.mts'
import { retireGeneratedOutput } from '../gen/generated-output.mts'
import { writeGeneratedOutput } from '../gen/generated-output.mts'
import { SNAPSHOT_BUNDLE_PATH } from '../paths.mts'
import { sharedTemplateBaseClaudeHooksVowenPath } from '../paths/util.mts'
import { sharedNodeModulesBinRolldownPath } from '../paths/util.mts'
/*
 * @file Build the V8 STARTUP-SNAPSHOT variant of the vowen hook dispatch
 *   bundle for the Mise hook wrapper. The build creates the dispatcher bundle,
 *   serializes its V8 snapshot, and leaves setup to install the stable wrapper
 *   blob. Three steps:
 *
 *     1. Regenerate the static dispatch table, shared with the normal build.
 *     2. Rolldown the SNAPSHOT entry (`dispatch-snapshot-entry.mts`, which
 *        registers a V8 deserialize-main fn) to `dist/vowen-pack.snapshot.generated.cjs`,
 *        with the logger stubbed (the logger graph is snapshot-hostile — it
 *        captures `SharedArrayBuffer` + touches `node:console`/`node:tty` at
 *        module-eval, and the dispatch path never reaches it).
 *     3. `node --snapshot-blob <out> --build-snapshot vowen-pack.snapshot.generated.cjs`,
 *        writing the blob into the ephemeral snapshot cache.
 *
 *   The blob path comes from `snapshot-cache-path.cjs`, keyed by exact Node
 *   runtime and bundle content. Setup copies the built blob to the stable path
 *   under `.cache/vowen` used by the named Mise wrapper.
 *
 *   Usage: `node .vowen/scripts/build/hook-snapshot.mts`
 */

import { safeDeleteSync } from '../fs/safe.mts'
import {
  isUnsupportedSnapshotBuild,
  SNAPSHOT_UNSUPPORTED_EXIT_CODE,
  snapshotFailureExitCode,
} from '../hooks/snapshot-build-result.mts'
import { isWin32 } from '../constants/platform.mts'
// prefer-async-spawn: sync-required -- snapshot build runs synchronously
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'

import { joinAnd } from '../arrays/join.mts'
import { getScriptLogger } from '../process/script-output.mts'

import {
  DISPATCH_DIR,
  DISPATCH_TABLE_PATH,
  VOWEN_HOOKS_DIR,
  generateDispatchTableSource,
  writeTemplateDispatchTables,
} from '../gen/hook-dispatch.mts'
import { writeHookValidators } from '../gen/hook-validators.mts'
import { bakePackVersion } from '../gen/vowen-pack-version.mts'
import { bakePricingModule } from '../gen/model-pricing-module.mts'
import {
  CATALOG_VOWEN_HOOKS_DIR,
  DISPATCH_TABLE_EXCLUDED_PATH,
  DISPATCH_TABLE_SNAPSHOT_PATH,
  EXCLUDED_BUNDLE_PATH,
  HOOK_SNAPSHOT_BLOB_PATH,
  REPO_ROOT,
} from '../paths.mts'
import { hasVowenHookSource } from '../member/vowen-source-present.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { findSnapshotHostileRequires } from '../hooks/snapshot-hostile-builtins.mts'
import { withMirrorLockLiftedSync } from '../fs/mirror-lock.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()
const NODE_VERSION = readFileSync(
  path.join(REPO_ROOT, '.node-version'),
  'utf8',
).trim()

const ROLLDOWN_BIN = sharedNodeModulesBinRolldownPath(REPO_ROOT)
const SNAPSHOT_CONFIG = path.join(
  REPO_ROOT,
  '.config',
  'rolldown',
  'hook-bundle-snapshot.config.mts',
)
const EXCLUDED_CONFIG = path.join(
  REPO_ROOT,
  '.config',
  'rolldown',
  'hook-bundle-excluded.config.mts',
)

// snapshot-cache-path.cjs provides the shared cache path and pruning logic for
// the build output. The Mise wrapper reads a stable copy from .cache/vowen.
const require = createRequire(import.meta.url)
const SNAPSHOT_CACHE_PATH_MODULE = existsSync(
  path.join(DISPATCH_DIR, 'snapshot-cache-path.cjs'),
)
  ? path.join(DISPATCH_DIR, 'snapshot-cache-path.cjs')
  : path.join(CATALOG_VOWEN_HOOKS_DIR, '_shared', 'snapshot-cache-path.cjs')
const { blobPath, pruneStaleBlobs } = require(SNAPSHOT_CACHE_PATH_MODULE) as {
  blobPath: (entryId: string, sourceHash: string) => string
  pruneStaleBlobs: (keepBlobPath: string) => void
}

/**
 * Content-key a built bundle — sha256, first 16 hex — so a bundle change gets a
 * fresh snapshot blob path.
 */
export function computeSourceHash(content: Buffer | string): string {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16)
}

/**
 * Classify a spawned build step from its exit status + whether the expected
 * output landed.
 */
export function classifySpawnOutcome(config: {
  exitStatus: number | null
  outputExists: boolean
}): { ok: boolean } {
  const cfg = { __proto__: null, ...config }
  const { exitStatus, outputExists } = cfg
  return { ok: exitStatus === 0 && outputExists }
}

export function main(): void {
  // A bundle-only member has no hook source — regenerating the table variants
  // + snapshot bundles over absent dirs would emit empty artifacts. Built at
  // the source repo; the per-machine snapshot re-primes only where source ships.
  if (!hasVowenHookSource(REPO_ROOT, VOWEN_HOOKS_DIR)) {
    logger.log(
      '[build-hook-snapshot] no vowen hook source (bundle-only) — skipping the snapshot build.',
    )
    return
  }
  // All three table variants: the FULL table (index.cjs path), the
  // snapshot-SAFE table, aliased into the snapshot bundle, and the
  // EXCLUDED table, the sibling runtime bundle's source. The outputs live
  // inside the sync-locked hook mirror; lift the read-only lock around
  // each regeneration write.
  writeGeneratedOutput(
    DISPATCH_TABLE_PATH,
    generateDispatchTableSource(VOWEN_HOOKS_DIR),
  )
  writeGeneratedOutput(
    DISPATCH_TABLE_SNAPSHOT_PATH,
    generateDispatchTableSource(VOWEN_HOOKS_DIR, 'snapshot'),
  )
  writeGeneratedOutput(
    DISPATCH_TABLE_EXCLUDED_PATH,
    generateDispatchTableSource(VOWEN_HOOKS_DIR, 'excluded'),
  )
  // The shipped excluded pack below bundles the TEMPLATE `excluded-entry.mts`,
  // which statically re-exports its sibling `./dispatch-table.excluded.generated.mts`.
  // Every table variant is gitignored, so on a clean clone that import resolves
  // to nothing and rolldown dies with UNRESOLVED_IMPORT. The live writes above
  // do not cover it: they target `.claude/hooks/vowen/shared`, not the template
  // copy the pack is built from.
  writeTemplateDispatchTables({ onlyIfMissing: true })
  // The ahead-of-time TypeBox validators refresh alongside the tables, so the
  // snapshot freezes a hook graph that no longer carries the TypeBox compiler.
  writeHookValidators()
  // The baked pricing module, for the same reason as the tables above: the
  // ai-balancer proxy reaches it through a STATIC import, the file is
  // gitignored, and a fresh clone therefore has nothing to resolve. Rolldown
  // fails the whole snapshot on that one UNRESOLVED_IMPORT.
  //
  // Rendered every build. The module is a pure function of the JSON, so this is
  // either a no-op or a correction, and re-rendering identical bytes is a no-op
  // for sync drift, which compares content.
  bakePricingModule()
  bakePackVersion()

  mkdirSync(DISPATCH_DIR, { recursive: true })
  mkdirSync(path.dirname(EXCLUDED_BUNDLE_PATH), { recursive: true })

  if (!existsSync(ROLLDOWN_BIN)) {
    logger.error(
      `rolldown not found at ${path.relative(REPO_ROOT, ROLLDOWN_BIN)}; run pnpm install.`,
    )
    process.exitCode = 2
    return
  }

  // The excluded-hooks sibling first: deserialize-main requires it at
  // runtime, so it must exist alongside every snapshot blob. Its output
  // lives inside the sync-locked hook mirror; lift the read-only lock
  // around the rolldown write, and put back after.
  const excluded = withMirrorLockLiftedSync(EXCLUDED_BUNDLE_PATH, () =>
    spawnSync(ROLLDOWN_BIN, ['-c', EXCLUDED_CONFIG], {
      shell: isWin32(),
      cwd: REPO_ROOT,
      stdio: scriptStdio('inherit'),
    }),
  )
  if (
    !classifySpawnOutcome({
      exitStatus: excluded.status,
      outputExists: existsSync(EXCLUDED_BUNDLE_PATH),
    }).ok
  ) {
    logger.error(
      `excluded bundle build failed (exit ${String(excluded.status)}).`,
    )
    process.exitCode = snapshotFailureExitCode(excluded.status)
    return
  }

  retireGeneratedOutput(EXCLUDED_BUNDLE_PATH)

  // Same lift-and-restore as above: SNAPSHOT_BUNDLE_PATH lives inside the
  // sync-locked hook mirror.
  const bundle = withMirrorLockLiftedSync(SNAPSHOT_BUNDLE_PATH, () =>
    spawnSync(ROLLDOWN_BIN, ['-c', SNAPSHOT_CONFIG], {
      shell: isWin32(),
      cwd: REPO_ROOT,
      stdio: scriptStdio('inherit'),
    }),
  )
  if (
    !classifySpawnOutcome({
      exitStatus: bundle.status,
      outputExists: existsSync(SNAPSHOT_BUNDLE_PATH),
    }).ok
  ) {
    logger.error(
      `snapshot bundle build failed (exit ${String(bundle.status)}).`,
    )
    process.exitCode = snapshotFailureExitCode(bundle.status)
    return
  }

  retireGeneratedOutput(SNAPSHOT_BUNDLE_PATH)

  // Content-key on the built bundle. A bundle change gets a new blob; stale
  // blobs are pruned below.
  const sourceHash = computeSourceHash(readFileSync(SNAPSHOT_BUNDLE_PATH))
  const blobOut = blobPath('dispatch', sourceHash)
  mkdirSync(path.dirname(blobOut), { recursive: true })

  const snap = spawnSync(
    'mise',
    [
      'exec',
      `node@${NODE_VERSION}`,
      '--',
      'node',
      '--no-use-env-proxy',
      '--snapshot-blob',
      blobOut,
      '--build-snapshot',
      SNAPSHOT_BUNDLE_PATH,
    ],
    {
      cwd: REPO_ROOT,
      stdio: scriptStdio(['inherit', 'inherit', 'pipe']),
      encoding: 'utf8',
    },
  )
  if (snap.stderr) {
    logger.error(String(snap.stderr))
  }
  if (
    !classifySpawnOutcome({
      exitStatus: snap.status,
      outputExists: existsSync(blobOut),
    }).ok
  ) {
    if (existsSync(blobOut)) {
      safeDeleteSync(blobOut)
    }
    if (
      isUnsupportedSnapshotBuild({
        error: snap.error,
        windows: isWin32(),
        status: snap.status,
        signal: snap.signal,
        stderr: String(snap.stderr ?? ''),
      })
    ) {
      buildShippedSnapshotPacks()
      if (!process.exitCode) {
        process.exitCode = SNAPSHOT_UNSUPPORTED_EXIT_CODE
      }
      return
    }
    logger.error(`--build-snapshot failed (exit ${String(snap.status)}).`)
    // V8 names neither the module nor the hook, so name them here.
    const hostile = findSnapshotHostileRequires(
      readFileSync(SNAPSHOT_BUNDLE_PATH, 'utf8'),
    )
    if (hostile.length) {
      logger.error(`  where: ${SNAPSHOT_BUNDLE_PATH}`)
      logger.error(`  saw:   ${joinAnd(hostile)} required at module scope`)
      logger.error(
        '  fix:   call process.getBuiltinModule() inside a function, or mark the importing hook @dispatch-snapshot-exclude',
      )
    }
    process.exitCode = snapshotFailureExitCode(snap.status)
    return
  }
  mkdirSync(path.dirname(HOOK_SNAPSHOT_BLOB_PATH), { recursive: true })
  copyFileSync(blobOut, HOOK_SNAPSHOT_BLOB_PATH)
  logger.log(
    `Built ${blobOut} (installed ${path.relative(REPO_ROOT, HOOK_SNAPSHOT_BLOB_PATH)}).`,
  )
  // Reclaim orphaned blobs from prior bundle edits, keeping only the current one.
  pruneStaleBlobs(blobOut)
  buildShippedSnapshotPacks()
}

/**
 * Vowen-only second build: the snapshot + excluded packs the RELEASE
 * BUNDLE ships, built from `template/base/universal`'s own hook tree.
 *
 * Same reason as build-hook-bundle's shipped pack. The live packs above carry
 * the vowen's hooks, conditional-layer ones included, and the bundle ships
 * `template/base/universal` to every member, so a shipped pack built from the
 * live tree embeds a hook the member never receives. VOWEN_HOOKS_ROOT relocates
 * every derived path, inputs and outputs alike, so both configs build the other
 * tree unchanged.
 *
 * No V8 blob here: a blob is content-keyed to the pack AND per platform/arch,
 * and it lives in `.cache/`, which the bundle never ships. Each machine builds
 * its own from the pack it actually runs.
 *
 * No-ops outside the vowen: a member has no `template/base/universal`.
 */
export function buildShippedSnapshotPacks(): void {
  const templateHooksRoot = sharedTemplateBaseClaudeHooksVowenPath(REPO_ROOT)
  if (!existsSync(templateHooksRoot)) {
    return
  }
  const templateDist = path.join(templateHooksRoot, 'dist')
  const targets = [
    { config: EXCLUDED_CONFIG, name: 'vowen-pack.excluded.generated.cjs' },
    { config: SNAPSHOT_CONFIG, name: 'vowen-pack.snapshot.generated.cjs' },
  ]
  for (let i = 0, { length } = targets; i < length; i += 1) {
    const target = targets[i]!
    const out = path.join(templateDist, target.name)
    const result = withMirrorLockLiftedSync(out, () =>
      spawnSync(ROLLDOWN_BIN, ['-c', target.config], {
        shell: isWin32(),
        cwd: REPO_ROOT,
        env: { ...process.env, VOWEN_HOOKS_ROOT: templateHooksRoot },
        stdio: scriptStdio('inherit'),
      }),
    )
    if (
      !classifySpawnOutcome({
        exitStatus: result.status,
        outputExists: existsSync(out),
      }).ok
    ) {
      logger.error(
        `rolldown could not build the shipped ${target.name} from template/base/universal (exit ${String(result.status)}).\n` +
          `  Where: ${path.relative(REPO_ROOT, out)}\n` +
          '  Saw: no usable output; wanted: a pack built from the unconditional hook set.\n' +
          '  Fix: run `node .vowen/scripts/gen/hook-dispatch.mts` so the template tables are current, then retry.',
      )
      process.exitCode = snapshotFailureExitCode(result.status)
      return
    }
    retireGeneratedOutput(out)
    logger.log(`Built ${path.relative(REPO_ROOT, out)} (shipped pack).`)
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'build the V8 startup-snapshot variant of the vowen hook dispatch bundle',
  heavyJob: 'build',
  help: 'Usage: node .vowen/scripts/build/hook-snapshot.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
