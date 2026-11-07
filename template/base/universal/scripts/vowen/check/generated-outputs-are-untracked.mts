#!/usr/bin/env node
/*
 * @file `check --all` gate: git-TRACKED files never include a build OUTPUT. The
 *   only committed generated artifacts are the dep-0 seeds (`keel.mjs`,
 *   `.npmrc`) — dogfooded, on repo-critical paths, and run before any fetch or
 *   generate step could place them (chicken-and-egg). Everything else the keel
 *   generates — the hook bundle, dispatch tables, the oxlint plugin bundle, the
 *   snapshot artifacts — is built or fetched, never committed to 16 repos.
 *
 *   Sibling of `ignored-files-are-untracked.mts`, which catches "gitignored yet
 *   tracked." This one closes the gap that one CANNOT see: a build output that
 *   is tracked because nobody added it to the ignore block yet. It knows a path
 *   is an output structurally — from `paths.mts` (the single owner of every
 *   build-output path), never a re-listed copy of the gitignore patterns — so a
 *   NEW output under `_dist/` is caught the moment it is tracked.
 *
 *   Two structural signals (both derived from `paths.mts`, both member-safe —
 *   `paths.mts` cascades; the gitignore-block source does not):
 *     - `_dist/` is EXCLUSIVELY build output: no tracked file may live under it.
 *     - the named generated files in mixed dirs (`_shared/dispatch-table*.mts`,
 *       `keel-pack.excluded.generated.cjs`, `_shared/dispatch-manifest.generated.json`,
 *       `_shared/validators.generated.mts`, the oxlint `.mjs`) may never be
 *       tracked.
 *
 *   Bundle-placed generated outputs — keel-pack.generated.cjs, the dispatch table + manifest,
 *   the release manifest's `generatedPaths` — EXIST ON DISK in every member:
 *   the release bundle ships them, the keel gitignore block ignores them, and
 *   the installer untracks any historically committed copy. On-disk presence is
 *   fine; only TRACKING one is a violation. The three surfaces — producer,
 *   gitignore block, this check — agree by construction, and a keel
 *   regression test asserts the trio against STAGED_GENERATED_ARTIFACTS.
 *
 *   Runs per-tree (keel + every member). Fails open when git is
 *   unavailable. Exit: 0 — clean / no git; 1 — a build output is tracked.
 *
 *   Usage: node scripts/vowen/check/generated-outputs-are-untracked.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import path from 'node:path'
import process from 'node:process'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import {
  ATA_VALIDATORS_PATH,
  DISPATCH_MANIFEST_PATH,
  DISPATCH_TABLE_EXCLUDED_PATH,
  DISPATCH_TABLE_PATH,
  DISPATCH_TABLE_SNAPSHOT_PATH,
  DIST_DIR,
  EXCLUDED_BUNDLE_PATH,
  HOOK_BUNDLE_PATH,
  HOOK_VALIDATORS_PATH,
  OXLINT_PLUGIN_BUNDLE_PATH,
  REPO_ROOT,
  SNAPSHOT_BUNDLE_PATH,
} from '../paths.mts'
import { isGeneratedArtifactName } from '../constants/generated-globs.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// The ONLY generated artifacts allowed to be tracked: the dep-0 seeds. Both run
// before any fetch/generate could place them, so committing them is forced by
// the chicken-and-egg, not an oversight. Matched by path tail (mirror-agnostic).
// This is the single hand-maintained list; the generated set is derived below.
export const SANCTIONED_TRACKED_SEEDS: readonly string[] = [
  'scripts/repo/bootstrap/vowen.mjs',
  '.npmrc',
  // The hook bundles, for the same chicken-and-egg reason in a different
  // shape. template/base/universal/.gitignore ignores the bundle so a MEMBER does not
  // track the copy it fetches, and that file governs its own subtree, so it
  // ignores the canonical source too. An ignored template file is not
  // cascaded, so untracking these pins the live tree to whatever bundle it
  // already had while template moves on - permanent drift, and pre-push then
  // refuses every push in the repo. Measured: untracking them made the next
  // push impossible. A `!` negation cannot help, since that gitignore
  // cascades to members AS theirs and would un-ignore the copy the rule
  // exists to exclude. dispatch-artifacts-are-rebuilt keeps the committed
  // bytes honest by rebuilding and comparing.
  '.claude/hooks/vowen/_dist/keel-pack.generated.cjs',
  '.claude/hooks/vowen/_dist/keel-pack.snapshot.generated.cjs',
]

/**
 * The repo-root-relative tail of an absolute `paths.mts` constant, normalized
 * to `/`. Matching tracked paths by tail, not exact, is mirror-agnostic: it
 * catches the live copy AND the `template/base/universal/` mirror without
 * listing both.
 */
export function outputTail(absPath: string): string {
  return normalizePath(path.relative(REPO_ROOT, absPath))
}

export interface GeneratedTrackingConfig {
  readonly outputDirTails: readonly string[]
  readonly outputFileTails: readonly string[]
  readonly seedTails: readonly string[]
}

/**
 * Pure verdict: which tracked paths are build outputs that must not be tracked.
 * A path violates if it lives under an output DIR tail or equals an output FILE
 * tail, tail-match tolerates any mirror prefix, and is not a sanctioned seed.
 */
export function collectGeneratedTrackingViolations(
  trackedPaths: readonly string[],
  config: GeneratedTrackingConfig,
): string[] {
  const { outputDirTails, outputFileTails, seedTails } = config
  const violations: string[] = []
  for (const raw of trackedPaths) {
    const p = normalizePath(raw)
    if (seedTails.some(seed => p === seed || p.endsWith(`/${seed}`))) {
      continue
    }
    const underDir = outputDirTails.some(
      dir => p.includes(`/${dir}/`) || p.startsWith(`${dir}/`),
    )
    const isFile = outputFileTails.some(
      file => p === file || p.endsWith(`/${file}`),
    )
    if (underDir || isFile) {
      violations.push(p)
    }
  }
  return violations.toSorted()
}

export function collectGeneratedNamingViolations(
  outputPaths: readonly string[],
): string[] {
  return outputPaths
    .filter(output => {
      const basename = path.posix.basename(normalizePath(output))
      return (
        basename.startsWith('.generated.') || !isGeneratedArtifactName(basename)
      )
    })
    .toSorted()
}

export function generatedNamedOutputs(): string[] {
  return [
    HOOK_BUNDLE_PATH,
    SNAPSHOT_BUNDLE_PATH,
    EXCLUDED_BUNDLE_PATH,
    DISPATCH_TABLE_PATH,
    DISPATCH_TABLE_SNAPSHOT_PATH,
    DISPATCH_TABLE_EXCLUDED_PATH,
    DISPATCH_MANIFEST_PATH,
    HOOK_VALIDATORS_PATH,
    OXLINT_PLUGIN_BUNDLE_PATH,
    ATA_VALIDATORS_PATH,
  ]
}

async function trackedFiles(): Promise<string[] | undefined> {
  try {
    const result = (await spawn('git', ['ls-files'], {
      cwd: REPO_ROOT,
      stdio: 'pipe',
      stdioString: true,
    })) as { stdout?: string | undefined }
    return String(result?.stdout ?? '')
      .split(/\r?\n/)
      .filter(line => line !== '')
  } catch {
    return undefined
  }
}

async function main(): Promise<void> {
  const namingViolations = collectGeneratedNamingViolations(
    generatedNamedOutputs(),
  )
  if (namingViolations.length > 0) {
    logger.fail(
      `GENERATED_ARTIFACT_NAME: invalid generated output names at ${namingViolations.join(', ')}; wanted <name>.generated.<extension>. Fix the canonical producer paths and all readers.`,
    )
    process.exitCode = 1
    return
  }
  const tracked = await trackedFiles()
  if (tracked === undefined) {
    // git unavailable — vacuous, never a false-green failure on a non-git tree.
    process.exitCode = 0
    return
  }
  const violations = collectGeneratedTrackingViolations(tracked, {
    outputDirTails: [outputTail(DIST_DIR)],
    outputFileTails: [
      DISPATCH_TABLE_PATH,
      DISPATCH_TABLE_SNAPSHOT_PATH,
      DISPATCH_TABLE_EXCLUDED_PATH,
      EXCLUDED_BUNDLE_PATH,
      DISPATCH_MANIFEST_PATH,
      HOOK_VALIDATORS_PATH,
      OXLINT_PLUGIN_BUNDLE_PATH,
      ATA_VALIDATORS_PATH,
    ].map(outputTail),
    seedTails: SANCTIONED_TRACKED_SEEDS,
  })
  if (violations.length === 0) {
    if (!process.argv.includes('--quiet')) {
      logger.log('generated-outputs-are-untracked: no build output is tracked.')
    }
    process.exitCode = 0
    return
  }
  logger.fail(
    `generated-outputs-are-untracked: ${violations.length} build output(s) are git-tracked:`,
  )
  for (let i = 0, { length } = violations; i < length; i += 1) {
    logger.fail(`  ${violations[i]!}`)
  }
  logger.fail(
    '  What:  a generated build output is committed; only the dep-0 seeds (keel.mjs, .npmrc) may be tracked.\n' +
      '  Fix:   `git rm --cached <path>` and add its pattern to the keel gitignore block\n' +
      '         (scripts/repo/commit-cascade/checks/gitignore-keel-block.mts), then re-cascade.\n' +
      '         A new dep-0 seed goes in SANCTIONED_TRACKED_SEEDS with a justification.',
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe: 'verifies no git-tracked file is a generated build output',
  help: `Usage: node scripts/vowen/check/generated-outputs-are-untracked.mts [flags]

  --quiet  suppress the success message`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
