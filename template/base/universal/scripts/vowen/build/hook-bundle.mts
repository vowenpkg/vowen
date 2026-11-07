#!/usr/bin/env node
import { scriptStdio } from '../process/script-output.mts'
import { retireGeneratedOutput } from '../gen/generated-output.mts'
import { writeGeneratedOutput } from '../gen/generated-output.mts'
import { sharedTemplateBaseClaudeHooksKeelPath } from '../paths/util.mts'
import { sharedNodeModulesBinRolldownPath } from '../paths/util.mts'
/**
 * @file Build the keel hook dispatch bundle. Regenerates the STATIC dispatch
 *   table (`gen/hook-dispatch.mts`) so the bundle reflects the current
 *   bundle-safe hook set, then runs rolldown with
 *   `.config/vowen/rolldown/hook-bundle.config.mts` to emit the tree-shaken,
 *   minified CJS `_dist/keel-pack.generated.cjs` without source maps. The
 *   narrow per-line `keel/no-minified-bundler-output` exemption covers this
 *   runtime bundle; readable `.mts` sources remain in `template/`. The
 *   hand-written `index.cjs` loader (NOT bundled) turns on the V8 compile
 *   cache, then `require()`s the bundle. Output is CJS so the compile cache
 *   reliably persists; see docs/vowen/agents.md/hook-bundle.md. Usage: `node
 *   scripts/vowen/build/hook-bundle.mts [--check]` --check fail (exit 2) if the
 *   dispatch table is stale; does not rebuild.
 */

// prefer-async-spawn: sync-required — top-level CLI build runner; the flow is
// sequential, regenerate table, then bundle, then check the artifact.
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'

import { isWin32 } from '@fleet/lib-stable/constants/platform'

import {
  DISPATCH_MANIFEST_PATH,
  DISPATCH_TABLE_PATH,
  KEEL_HOOKS_DIR,
  generateDispatchManifestSource,
  generateDispatchTableSource,
} from '../gen/hook-dispatch.mts'
import { writeHookValidators } from '../gen/hook-validators.mts'
import { HOOK_BUNDLE_PATH, REPO_ROOT, resolveHookBundleOut } from '../paths.mts'
import { hasKeelHookSource } from '../member/vowen-source-present.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { withMirrorLockLiftedSync } from '../fs/mirror-lock.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

const logger = getScriptLogger()

export const ROLLDOWN_CONFIG = path.join(
  REPO_ROOT,
  '.config',
  'keel',
  'rolldown',
  'hook-bundle.config.mts',
)
export const ROLLDOWN_BIN = sharedNodeModulesBinRolldownPath(REPO_ROOT)

export interface BundleBuildOutcome {
  failureReason?: 'missing-output' | 'spawn-failed' | undefined
  ok: boolean
}

/**
 * Whether a fresh dispatch-table regen differs from what's on disk.
 */
export function isDispatchTableStale(
  generated: string,
  onDisk: string,
): boolean {
  return onDisk !== generated
}

/**
 * Classify a rolldown build attempt from its exit status + whether the
 * expected output landed.
 */
export function classifyBundleBuild(config: {
  exitStatus: number | null
  outputExists: boolean
}): BundleBuildOutcome {
  const cfg = { __proto__: null, ...config }
  const { exitStatus, outputExists } = cfg
  if (exitStatus !== 0) {
    return { failureReason: 'spawn-failed', ok: false }
  }
  if (!outputExists) {
    return { failureReason: 'missing-output', ok: false }
  }
  return { ok: true }
}

export function main(): void {
  const outputPath = resolveHookBundleOut()
  // A bundle-only member has no hook source to bundle — a rebuild here would
  // replace the release-shipped keel-pack.generated.cjs with an EMPTY one, silently
  // disabling every keel hook (index.cjs fails open). Built at the source repo.
  if (!hasKeelHookSource(REPO_ROOT)) {
    logger.log(
      '[build-hook-bundle] no keel hook source (bundle-only) — keel-pack.generated.cjs ships via the release bundle.',
    )
    return
  }
  const checkOnly = process.argv.includes('--check')
  const generated = generateDispatchTableSource(KEEL_HOOKS_DIR)
  const generatedManifest = generateDispatchManifestSource(KEEL_HOOKS_DIR)
  if (checkOnly) {
    const onDisk = existsSync(DISPATCH_TABLE_PATH)
      ? readFileSync(DISPATCH_TABLE_PATH, 'utf8')
      : ''
    if (isDispatchTableStale(generated, onDisk)) {
      logger.error(
        `dispatch-table.generated.mts is stale. Rebuild:\n` +
          `  node scripts/vowen/build/hook-bundle.mts`,
      )
      process.exitCode = 2
      return
    }
    const manifestOnDisk = existsSync(DISPATCH_MANIFEST_PATH)
      ? readFileSync(DISPATCH_MANIFEST_PATH, 'utf8')
      : ''
    if (isDispatchTableStale(generatedManifest, manifestOnDisk)) {
      logger.error(
        `dispatch-manifest.generated.json is stale. Rebuild:\n` +
          `  node scripts/vowen/build/hook-bundle.mts`,
      )
      process.exitCode = 2
      return
    }
    logger.log(
      'dispatch-table.generated.mts + dispatch-manifest.generated.json are current.',
    )
    return
  }
  writeGeneratedOutput(DISPATCH_TABLE_PATH, generated)
  // The dep-0 bootstrap dispatcher routes off the manifest; regenerate it in
  // lock-step with the table so the two never drift (this is the dogfood path —
  // build-hook-bundle writes the table directly, not via gen/hook-dispatch).
  writeGeneratedOutput(DISPATCH_MANIFEST_PATH, generatedManifest)
  // The ahead-of-time TypeBox validators are the same class of artifact as the
  // table — generated, gitignored, imported by a hook the bundle pulls in — so
  // they refresh in the same step. rolldown resolves the import below.
  writeHookValidators()

  // Dogfood: the keel carries template/base/universal/ a member does not. Write the
  // table + manifest into the template so its CI readers + the publish-bundle
  // walk find them — both are gitignored + never committed, so a fresh checkout
  // has none. Computed relative to REPO_ROOT (not the keel-only
  // commit-cascade paths) so this file stays cascade-safe.
  const templateDispatchDir = path.join(
    REPO_ROOT,
    'template/base/universal/.claude/hooks/vowen/_shared',
  )
  if (existsSync(templateDispatchDir)) {
    // Generated from the TEMPLATE hooks dir, NOT the live one. The two trees
    // hold different hook sets: a conditional-layer hook is composed into the
    // live tree of a repo entitled to it (concurrent-cargo-build-guard for a
    // repo declaring `cargo`) and is absent from template/base/universal. Since the
    // release bundle ships template/base/universal to EVERY member, writing the live
    // table here would hand a non-cargo member an import for a hook it never
    // receives — the dangle `dispatch-table-is-current` exists to catch, and
    // that check is per-tree, so each tree's table must match a regen over its
    // OWN hooks. Mirrors gen/hook-dispatch.mts, which resolves it the same way.
    const templateHooksDir = path.join(
      REPO_ROOT,
      'template/base/universal/.claude/hooks/vowen',
    )
    // Also through the lock: a pre-fix dogfood mirror propagated 0444 onto
    // these template artifacts, and the lift is a no-op when writable.
    writeGeneratedOutput(
      path.join(templateDispatchDir, 'dispatch-table.generated.mts'),
      generateDispatchTableSource(templateHooksDir),
    )
    writeGeneratedOutput(
      path.join(
        REPO_ROOT,
        'template/base/universal/.claude/hooks/vowen/_shared/dispatch-manifest.generated.json',
      ),
      generateDispatchManifestSource(templateHooksDir),
    )
  }

  if (!existsSync(ROLLDOWN_BIN)) {
    logger.error(
      `rolldown binary not found at ${path.relative(REPO_ROOT, ROLLDOWN_BIN)}.\n` +
        `  Run \`pnpm install\` from the repo root first.`,
    )
    process.exitCode = 2
    return
  }
  // Rolldown rewrites the bundle itself and cannot lift a mirror lock an
  // earlier cascade left on it, so the lock comes off around the spawn and goes
  // back on after. A generated output is still a mirror: leaving it writable
  // means the filesystem stops refusing a hand edit to a file nobody should be
  // editing by hand.
  const result = withMirrorLockLiftedSync(
    outputPath,
    () =>
      spawnSync(ROLLDOWN_BIN, ['-c', ROLLDOWN_CONFIG], {
        cwd: REPO_ROOT,
        // Windows: node_modules/.bin/rolldown has no extension, so a direct spawn
        // ENOENTs — a shell resolves it to rolldown.CMD via PATHEXT. POSIX keeps
        // the direct spawn (shell:false) so nothing changes on macOS/Linux.
        shell: isWin32(),
        stdio: scriptStdio('inherit'),
      }),
    // rolldown writes the pack itself, so a mid-build re-lock surfaces as a
    // non-zero child status rather than an EACCES thrown in this process.
    { retryWhen: r => r.status !== 0 },
  )
  const outcome = classifyBundleBuild({
    exitStatus: result.status,
    outputExists: existsSync(outputPath),
  })
  if (!outcome.ok) {
    if (outcome.failureReason === 'spawn-failed') {
      logger.error(`rolldown build failed (exit ${String(result.status)}).`)
      process.exitCode = result.status || 1
    } else {
      logger.error(`rolldown finished but ${outputPath} is missing.`)
      process.exitCode = 1
    }
    return
  }
  retireGeneratedOutput(outputPath)
  logger.log(`Built ${path.relative(REPO_ROOT, outputPath)}.`)
  buildShippedPack()
}

/**
 * Keel-only second build: the pack the RELEASE BUNDLE ships, built from
 * `template/base/universal`'s own hook tree.
 *
 * The live pack above carries the keel's hooks, conditional-layer ones
 * included, because the keel declares the traits that entitle it to them.
 * The bundle ships `template/base/universal` to every member, so the shipped
 * pack has to come from the unconditional set instead — copying the live pack
 * embedded a hook a member never receives. A member that DOES declare the trait
 * rebuilds locally, where the composed layers put the hook in place, which is
 * the same resolution the dispatch table uses.
 *
 * No-ops outside the keel: a member has no `template/base/universal`.
 */
export function buildShippedPack(): void {
  const templateHooksRoot = sharedTemplateBaseClaudeHooksKeelPath(REPO_ROOT)
  if (!existsSync(templateHooksRoot)) {
    return
  }
  const configuredOutput = getEnvValue('KEEL_SHIPPED_HOOK_BUNDLE_OUT')
  const out = configuredOutput
    ? path.resolve(REPO_ROOT, configuredOutput)
    : path.join(
        templateHooksRoot,
        path.relative(KEEL_HOOKS_DIR, HOOK_BUNDLE_PATH),
      )
  // Lifted AND restored: rolldown writes the file itself rather than going
  // through writeGeneratedOutput, so a bare liftMirrorLockSync left the
  // artifact writable after every build. Three of them stayed unlocked that
  // way, which is a mirror the filesystem no longer refuses an edit to.
  const result = withMirrorLockLiftedSync(
    out,
    () =>
      spawnSync(ROLLDOWN_BIN, ['-c', ROLLDOWN_CONFIG], {
        cwd: REPO_ROOT,
        // Bundle the unconditional hook set into the requested output.
        env: {
          ...process.env,
          KEEL_HOOKS_ROOT: templateHooksRoot,
          KEEL_HOOK_BUNDLE_OUT: out,
        },
        shell: isWin32(),
        stdio: scriptStdio('inherit'),
      }),
    // rolldown writes the pack itself, so a mid-build re-lock surfaces as a
    // non-zero child status rather than an EACCES thrown in this process.
    { retryWhen: r => r.status !== 0 },
  )
  const outcome = classifyBundleBuild({
    exitStatus: result.status,
    outputExists: existsSync(out),
  })
  if (!outcome.ok) {
    logger.error(
      `rolldown could not build the shipped pack from template/base/universal (exit ${String(result.status)}).\n` +
        `  Where: ${path.relative(REPO_ROOT, out)}\n` +
        '  Saw: no usable output; wanted: a pack built from the unconditional hook set.\n' +
        '  Fix: run `node scripts/vowen/gen/hook-dispatch.mts` so the template table is current, then retry.',
    )
    process.exitCode = result.status || 1
    return
  }
  retireGeneratedOutput(out)
  logger.log(`Built ${path.relative(REPO_ROOT, out)} (shipped pack).`)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'regenerate the hook dispatch table and rolldown-bundle the keel hooks into _dist/keel-pack.generated.cjs',
  heavyJob: 'build',
  help: `Usage: node scripts/vowen/build/hook-bundle.mts [flags]

  --check  fail (exit 2) if the dispatch table is stale; does not rebuild`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
