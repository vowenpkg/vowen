#!/usr/bin/env node
import { scriptStdio } from '../process/script-output.mts'
import { retireGeneratedOutput } from '../gen/generated-output.mts'
import { writeGeneratedOutput } from '../gen/generated-output.mts'
import { SNAPSHOT_BUNDLE_PATH } from '../paths.mts'
import { sharedTemplateBaseClaudeHooksKeelPath } from '../paths/util.mts'
import { sharedNodeModulesBinRolldownPath } from '../paths/util.mts'
/*
 * @file Build the V8 STARTUP-SNAPSHOT variant of the keel hook dispatch
 *   bundle. SPIKE (spike/snapshot-hooks): proves a snapshot-booted dispatcher
 *   runs an event end-to-end at near-zero startup cost. Three steps:
 *
 *     1. Regenerate the static dispatch table, shared with the normal build.
 *     2. Rolldown the SNAPSHOT entry (`dispatch-snapshot-entry.mts`, which
 *        registers a V8 deserialize-main fn) to `_dist/keel-pack.snapshot.generated.cjs`,
 *        with the logger stubbed (the logger graph is snapshot-hostile — it
 *        captures `SharedArrayBuffer` + touches `node:console`/`node:tty` at
 *        module-eval, and the dispatch path never reaches it).
 *     3. `node --snapshot-blob <out> --build-snapshot keel-pack.snapshot.generated.cjs`,
 *        writing the blob into the ephemeral snapshot cache.
 *
 *   The blob path comes from the SHARED `snapshot-cache-path.cjs` — the same key
 *   derivation the loader uses — so it lands in `.cache/vowen/
 *   node-snapshot-cache/<node-ver × arch × V8tag × uid>/<entry>-<content-hash>.blob`.
 *   The runtime tag means a node/arch/V8 change writes a fresh dir (never a
 *   refuse-to-boot blob in the active path); the content hash means a bundle edit
 *   writes a fresh blob (the loader misses → fails open to index.cjs). That cache
 *   is NOT OS-reaped, so after a successful build `pruneStaleBlobs` deletes the
 *   prior content-hashed blobs keep-active-only.
 *
 *   Usage: `node scripts/vowen/build/hook-snapshot.mts`
 */

import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import {
  isUnsupportedSnapshotBuild,
  SNAPSHOT_UNSUPPORTED_EXIT_CODE,
  snapshotFailureExitCode,
} from '../hooks/snapshot-build-result.mts'
import { isWin32 } from '@fleet/lib-stable/constants/platform'
// prefer-async-spawn: sync-required -- snapshot build runs synchronously
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'

import { joinAnd } from '@fleet/lib-stable/arrays/join'
import { getScriptLogger } from '../process/script-output.mts'

import {
  DISPATCH_DIR,
  DISPATCH_TABLE_PATH,
  KEEL_HOOKS_DIR,
  generateDispatchTableSource,
  writeTemplateDispatchTables,
} from '../gen/hook-dispatch.mts'
import { writeHookValidators } from '../gen/hook-validators.mts'
import { bakePackVersion } from '../gen/vowen-pack-version.mts'
import { bakePricingModule } from '../gen/model-pricing-module.mts'
import {
  DISPATCH_TABLE_EXCLUDED_PATH,
  DISPATCH_TABLE_SNAPSHOT_PATH,
  EXCLUDED_BUNDLE_PATH,
  REPO_ROOT,
} from '../paths.mts'
import { hasKeelHookSource } from '../member/vowen-source-present.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { findSnapshotHostileRequires } from '../hooks/snapshot-hostile-builtins.mts'
import { withMirrorLockLiftedSync } from '../fs/mirror-lock.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const ROLLDOWN_BIN = sharedNodeModulesBinRolldownPath(REPO_ROOT)
const SNAPSHOT_CONFIG = path.join(
  REPO_ROOT,
  '.config',
  'keel',
  'rolldown',
  'hook-bundle-snapshot.config.mts',
)
const EXCLUDED_CONFIG = path.join(
  REPO_ROOT,
  '.config',
  'keel',
  'rolldown',
  'hook-bundle-excluded.config.mts',
)

// snapshot-cache-path.cjs is the SHARED key derivation: the loader resolves the
// exact same path at runtime, so the generator and the loader can never disagree
// on where a blob lives or how it's keyed. One source of truth, by construction.
const require = createRequire(import.meta.url)
const { blobPath, pruneStaleBlobs } = require(
  path.join(DISPATCH_DIR, 'snapshot-cache-path.cjs'),
) as {
  blobPath: (entryId: string, sourceHash: string) => string
  pruneStaleBlobs: (keepBlobPath: string) => void
}

/**
 * Content-key a built bundle — sha256, first 16 hex — the same derivation the
 * loader uses, so a bundle change always resolves to a fresh blob path.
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
  if (!hasKeelHookSource(REPO_ROOT)) {
    logger.log(
      '[build-hook-snapshot] no keel hook source (bundle-only) — skipping the snapshot build.',
    )
    return
  }
  // All three table variants: the FULL table (index.cjs path), the
  // snapshot-SAFE table, aliased into the snapshot bundle, and the
  // EXCLUDED table, the sibling runtime bundle's source. The outputs live
  // inside the cascade-locked hook mirror; lift the read-only lock around
  // each regeneration write.
  writeGeneratedOutput(
    DISPATCH_TABLE_PATH,
    generateDispatchTableSource(KEEL_HOOKS_DIR),
  )
  writeGeneratedOutput(
    DISPATCH_TABLE_SNAPSHOT_PATH,
    generateDispatchTableSource(KEEL_HOOKS_DIR, 'snapshot'),
  )
  writeGeneratedOutput(
    DISPATCH_TABLE_EXCLUDED_PATH,
    generateDispatchTableSource(KEEL_HOOKS_DIR, 'excluded'),
  )
  // The shipped excluded pack below bundles the TEMPLATE `excluded-entry.mts`,
  // which statically re-exports its sibling `./dispatch-table.excluded.generated.mts`.
  // Every table variant is gitignored, so on a clean clone that import resolves
  // to nothing and rolldown dies with UNRESOLVED_IMPORT. The live writes above
  // do not cover it: they target `.claude/hooks/vowen/_shared`, not the template
  // copy the pack is built from.
  writeTemplateDispatchTables()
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
  // for cascade drift, which compares content.
  bakePricingModule()
  bakePackVersion()

  mkdirSync(DISPATCH_DIR, { recursive: true })

  if (!existsSync(ROLLDOWN_BIN)) {
    logger.error(
      `rolldown not found at ${path.relative(REPO_ROOT, ROLLDOWN_BIN)}; run pnpm install.`,
    )
    process.exitCode = 2
    return
  }

  // The excluded-hooks sibling first: deserialize-main requires it at
  // runtime, so it must exist alongside every snapshot blob. Its output
  // lives inside the cascade-locked hook mirror; lift the read-only lock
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
  // cascade-locked hook mirror.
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

  // Content-key on the built bundle — the loader hashes keel-pack.snapshot.generated.cjs the
  // same way (sha256, first 16 hex), so the blob written here is exactly the one
  // the loader looks for. A bundle change → new hash → new blob; the stale one is
  // an orphan that .cache never OS-reaps, so it is pruned below.
  const sourceHash = computeSourceHash(readFileSync(SNAPSHOT_BUNDLE_PATH))
  const blobOut = blobPath('dispatch', sourceHash)
  mkdirSync(path.dirname(blobOut), { recursive: true })

  const snap = spawnSync(
    process.execPath,
    ['--snapshot-blob', blobOut, '--build-snapshot', SNAPSHOT_BUNDLE_PATH],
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
  logger.log(`Built ${blobOut}.`)
  // Reclaim orphans from prior bundle edits — keep only the blob just built. The
  // launcher's snapshot-blob.path sidecar, frozen next by build-snapshot-launcher
  // will name exactly this one, so every other blob is a stale content hash.
  pruneStaleBlobs(blobOut)
  buildShippedSnapshotPacks()
}

/**
 * Keel-only second build: the snapshot + excluded packs the RELEASE
 * BUNDLE ships, built from `template/base/universal`'s own hook tree.
 *
 * Same reason as build-hook-bundle's shipped pack. The live packs above carry
 * the keel's hooks, conditional-layer ones included, and the bundle ships
 * `template/base/universal` to every member, so a shipped pack built from the
 * live tree embeds a hook the member never receives. KEEL_HOOKS_ROOT relocates
 * every derived path, inputs and outputs alike, so both configs build the other
 * tree unchanged.
 *
 * No V8 blob here: a blob is content-keyed to the pack AND per platform/arch,
 * and it lives in `.cache/`, which the bundle never ships. Each machine builds
 * its own from the pack it actually runs.
 *
 * No-ops outside the keel: a member has no `template/base/universal`.
 */
export function buildShippedSnapshotPacks(): void {
  const templateHooksRoot = sharedTemplateBaseClaudeHooksKeelPath(REPO_ROOT)
  if (!existsSync(templateHooksRoot)) {
    return
  }
  const templateDist = path.join(templateHooksRoot, '_dist')
  const targets = [
    { config: EXCLUDED_CONFIG, name: 'keel-pack.excluded.generated.cjs' },
    { config: SNAPSHOT_CONFIG, name: 'keel-pack.snapshot.generated.cjs' },
  ]
  for (let i = 0, { length } = targets; i < length; i += 1) {
    const target = targets[i]!
    const out = path.join(templateDist, target.name)
    const result = withMirrorLockLiftedSync(out, () =>
      spawnSync(ROLLDOWN_BIN, ['-c', target.config], {
        shell: isWin32(),
        cwd: REPO_ROOT,
        env: { ...process.env, KEEL_HOOKS_ROOT: templateHooksRoot },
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
          '  Fix: run `node scripts/vowen/gen/hook-dispatch.mts` so the template tables are current, then retry.',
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
    'build the V8 startup-snapshot variant of the keel hook dispatch bundle',
  heavyJob: 'build',
  help: 'Usage: node scripts/vowen/build/hook-snapshot.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
