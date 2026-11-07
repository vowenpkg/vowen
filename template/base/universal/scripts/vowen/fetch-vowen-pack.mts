#!/usr/bin/env node
/**
 * @file Phase-2 consumer of the keel pack. Members run this to pull
 *   byte-identical scaffolding from the published pack instead of a per-file
 *   cascade. Verifies EVERY file's SHA-256 against the manifest, and only then
 *   places the files into the repo — a single mismatch fails the whole fetch
 *   closed (nothing is written), so a tampered/partial artifact can never land.
 *   The fetch itself is DELEGATED to the dep-0 seed at
 *   `scripts/repo/bootstrap/vowen.mjs`, which every member ships. That seed
 *   owns how a pack is reached and pulls it anonymously from GHCR, so this
 *   script needs no token: the pack package is public even though the repo that
 *   produces it is not. Verification and placement are this script's job. USAGE
 *   — `node scripts/vowen/fetch-vowen-pack.mts --ref <source-sha> [--repo
 *   <owner/repo>] [--dest <dir>] [--allow-non-member --reason
 *   <why>]`. `--ref` is the full source commit SHA. Default repo
 *   example-org/vowen, default dest the repo root. MEMBERSHIP GATE —
 *   the destination (default repo root or `--dest`) must be a keel-roster
 *   member (origin remote resolved against
 *   `.claude/skills/vowen/cascading-commits/lib/vowen-repos.json`) before any
 *   file is placed. A non-member destination refuses; the audited escape hatch
 *   is `--allow-non-member --reason "<why>"` — the reason is required and
 *   logged.
 */

import { getScriptArgs } from './process/script-output.mts'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs as parseNodeArgs } from 'node:util'

import { hash } from '@fleet/lib-stable/crypto/hash'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { getScriptLogger } from './process/script-output.mts'

import { spawn } from '@fleet/lib-stable/process/spawn/child'

import {
  hasKeelCanonicalEndSentinel,
  isKeelCanonicalSpliceFile,
  spliceKeelCanonicalContent,
} from './fs/vowen-canonical-splice.mts'
import {
  gateWriteDest,
  parseNonMemberOverride,
} from './member/vowen-membership.mts'
import { isMainModule } from './process/is-main-module.mts'
import { loadPackFetcher, loadPackPlacement } from './pack/fetcher.mts'
import {
  withMirrorLockLiftedSync,
  writeThroughMirrorLock,
} from './fs/mirror-lock.mts'
import { runMain } from './process/main/run.mts'
import type { ScriptMeta } from './process/main/run.mts'

const logger = getScriptLogger()

const DEFAULT_REPO = 'example-org/vowen'
const MANIFEST_NAME = 'publish-bundle-manifest.json'

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
)

export interface FetchConfig {
  allowNonMember: boolean
  /**
   * A local pack tarball to use instead of fetching. Its manifest is read from
   * beside it. Mirrors the seed's own `--bundle` mode: it lets an operator
   * validate a pack before it is published, and lets the CLI be exercised
   * without a registry.
   */
  bundle: string | undefined
  dest: string
  reason: string | undefined
  ref: string | undefined
  repo: string
}

export function parseArgs(argv: readonly string[]): FetchConfig {
  const { values } = parseNodeArgs({
    args: [...argv],
    options: {
      'allow-non-member': { type: 'boolean' },
      bundle: { type: 'string' },
      dest: { type: 'string' },
      reason: { type: 'string' },
      ref: { type: 'string' },
      repo: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  })
  const override = parseNonMemberOverride(argv)
  return {
    __proto__: null,
    allowNonMember: override.allowNonMember,
    bundle: values.bundle,
    dest: values.dest ?? repoRoot,
    reason: override.reason,
    ref: values.ref,
    repo: values.repo ?? DEFAULT_REPO,
  } as FetchConfig
}

// The manifest the producer (make-publish-bundle.mts) writes alongside the
// tarball: a flat map of repo-relative path → sha256 hex, plus the tombstoned
// paths a past bundle shipped that have since moved/retired and the shipped
// GENERATED outputs that must never be git-tracked.
export interface BundleManifest {
  readonly files: Record<string, string>
  readonly generatedPaths?: readonly string[] | undefined
  readonly movedPaths?: ReadonlyArray<{ from: string; to: string }> | undefined
  readonly removedPaths?: readonly string[] | undefined
  readonly templateSha: string
  readonly version: string
}

async function run(command: string, args: readonly string[]): Promise<void> {
  await spawn(command, args as string[], { stdioString: true })
}

// Recursively list files under `dir`, returned relative to `base`.
export function walkFiles(dir: string, base: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkFiles(abs, base))
    } else if (entry.isFile()) {
      out.push(path.relative(base, abs))
    }
  }
  return out
}

// Compare every manifest entry against the extracted file's actual SHA-256.
// Returns the list of problems, missing or mismatched — empty means verified.
export function verifyFiles(
  filesDir: string,
  manifest: BundleManifest,
): string[] {
  const problems: string[] = []
  const relList = Object.keys(manifest.files)
  for (let i = 0, { length } = relList; i < length; i += 1) {
    const rel = relList[i]!
    const abs = path.join(filesDir, rel)
    if (!existsSync(abs)) {
      problems.push(`missing from bundle: ${rel}`)
      continue
    }
    const actual = hash('sha256', readFileSync(abs), 'hex')
    if (actual !== manifest.files[rel]) {
      problems.push(`sha256 mismatch: ${rel}`)
    }
  }
  return problems
}

// Place verified bundle files into the repo. Sentinel-scoped ONLY for the
// DESIGNATED segment files (KEEL_CANONICAL_SPLICE_FILES — today
// `.config/vowen/oxlintrc.json`): the bundle bytes replace everything through
// the keel-canonical end sentinel, and the repo-local tail after it survives
// byte-for-byte. The lint runner re-emits that tail as CLI ignore args, so a
// whole-file copy there silently unmasks hundreds of findings — the recurring
// keel-registry incident. Every other file is a plain byte copy — the PATH
// gate is load-bearing: content-only gating spliced ANY placed file that
// merely mentioned the sentinel token, stitching stale member tails onto
// fresh bundle heads (the v1.0.14 fetcher-chimera incident, seeded by this
// very comment carrying the raw token). A designated file landing for the
// first time also byte-copies.
export function placeFiles(
  filesDir: string,
  rels: readonly string[],
  destDir: string,
): void {
  for (let i = 0, { length } = rels; i < length; i += 1) {
    const rel = rels[i]!
    const src = path.join(filesDir, rel)
    const dest = path.join(destDir, rel)
    mkdirSync(path.dirname(dest), { recursive: true })
    if (isKeelCanonicalSpliceFile(rel) && existsSync(dest)) {
      const srcContent = readFileSync(src, 'utf8')
      if (hasKeelCanonicalEndSentinel(srcContent)) {
        writeThroughMirrorLock(
          dest,
          spliceKeelCanonicalContent(srcContent, readFileSync(dest, 'utf8')),
        )
        continue
      }
    }
    // Already inside withMirrorLockLiftedSync's lock-lifted callback, the
    // sanctioned lift-for-copy shape.
    // oxlint-disable-next-line keel/prefer-mirror-lock-write -- already
    withMirrorLockLiftedSync(dest, () => cpSync(src, dest))
  }
}

// Untrack the manifest's GENERATED outputs (`generatedPaths`) after
// placement, mirroring the bootstrap installer's untrackGeneratedOutputs: the
// bundle SHIPS these files, placement keeps them on disk, while the keel
// gitignore block ignores them and `generated-outputs-are-untracked` forbids
// TRACKING them. A member that historically committed one (the root MCP
// projections `opencode.json` + `.kimi-code/mcp.json`, `keel-pack.generated.cjs` et al.)
// heals on the next fetch: the file stays on disk but leaves the index.
// Non-fatal by design; a non-git dest or an already-clean index is a no-op
// (`--ignore-unmatch`). Returns the count of declared paths submitted for
// untracking (0 when skipped or failed).
export async function untrackGeneratedOutputs(
  destDir: string,
  manifest: BundleManifest,
): Promise<number> {
  const generatedPaths = manifest.generatedPaths
  if (!generatedPaths || generatedPaths.length === 0) {
    return 0
  }
  // `.git` is a dir in a normal checkout and a FILE in a worktree/submodule;
  // existsSync covers both. A non-git dest has no index to heal.
  if (!existsSync(path.join(destDir, '.git'))) {
    return 0
  }
  try {
    await spawn(
      'git',
      [
        'rm',
        '--cached',
        '--quiet',
        '--ignore-unmatch',
        '--',
        ...generatedPaths,
      ],
      { cwd: destDir, stdioString: true },
    )
  } catch (e) {
    logger.warn(
      `Untracking generated outputs failed (non-fatal): ${errorMessage(e)}`,
    )
    return 0
  }
  return generatedPaths.length
}

// Apply the manifest's per-repo-owned file MOVES (movedPaths) — the rename
/**
 * Regenerate the harness alias projections in `dest`.
 *
 * Spawned rather than imported: this script runs in a thin member that may have
 * no workspace install, so a static import of the generators would fail the
 * whole fetch on a missing dependency.
 */
export async function rebuildHarnessAliases(dest: string): Promise<void> {
  try {
    await spawn(process.execPath, ['scripts/vowen/prepare.mts'], { cwd: dest })
  } catch {
    logger.log(
      'fetch-keel-pack: harness aliases not rebuilt; run `pnpm install` to project them.',
    )
  }
}

export async function main(): Promise<number> {
  const opts = parseArgs(getScriptArgs())
  if (!opts.ref) {
    logger.error('Missing --ref. Pass the full source commit SHA to fetch.')
    return 1
  }

  // Membership gate — refuse a non-member destination before anything is
  // downloaded or placed.
  const gate = gateWriteDest({
    destDir: opts.dest,
    override: { allowNonMember: opts.allowNonMember, reason: opts.reason },
    toolName: 'fetch-keel-pack',
  })
  if (!gate.allowed) {
    logger.error(gate.message)
    return 1
  }
  if (gate.note !== undefined) {
    logger.warn(gate.note)
  }

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'keel-pack-'))
  try {
    // 1. Fetch the pack. DELEGATED to the dep-0 fetcher rather than reimplemented
    //    here: it is the one component that knows how to reach the pack, it pulls
    //    anonymously from GHCR, and it already ships in every member.
    let fetched
    if (opts.bundle) {
      // Local pack: no fetch at all. The manifest sits beside the tarball, the
      // same layout the producer writes.
      logger.log(`Using local bundle ${opts.bundle}…`)
      fetched = {
        manifest: path.join(path.dirname(opts.bundle), MANIFEST_NAME),
        tarball: opts.bundle,
      }
    } else {
      logger.log(`Fetching bundle ${opts.ref} from ${opts.repo}…`)
      try {
        const fetchPack = await loadPackFetcher(repoRoot)
        fetched = await fetchPack({
          ref: opts.ref,
          repo: opts.repo,
          tmp,
        })
      } catch (e) {
        logger.error(
          `Fetch failed for ${opts.repo}@${opts.ref}: ${errorMessage(e)}. ` +
            'Check the pack tag exists in GHCR and the package is public.',
        )
        return 1
      }
    }

    // 2. Read the manifest the fetcher placed.
    const manifestPath = fetched.manifest
    if (!existsSync(manifestPath)) {
      logger.error(`Pack ${opts.ref} carried no ${MANIFEST_NAME}.`)
      return 1
    }
    const manifest = JSON.parse(
      readFileSync(manifestPath, 'utf8'),
    ) as BundleManifest

    // 3. Extract the tarball → tmp/extracted/files/<repo-relative-path>.
    // The fetcher returns an absolute path, so it is used as given rather than
    // rejoined against tmp. Its existence is still checked here: the seed throws
    // when it cannot produce the tarball, and this layer stays fail-closed rather
    // than trusting that, because tarring a missing file is a confusing error
    // where a named one is available.
    if (!existsSync(fetched.tarball)) {
      logger.error(`Pack ${opts.ref} carried no tarball at ${fetched.tarball}.`)
      return 1
    }
    const extractDir = path.join(tmp, 'extracted')
    mkdirSync(extractDir, { recursive: true })
    await run('tar', ['-xzf', fetched.tarball, '-C', extractDir])
    const filesDir = path.join(extractDir, 'files')
    if (!existsSync(filesDir)) {
      logger.error(
        `Bundle ${opts.ref} has no files/ directory — unexpected layout.`,
      )
      return 1
    }

    // 4. Verify EVERY file's SHA-256 before placing anything, fail closed.
    const problems = verifyFiles(filesDir, manifest)
    if (problems.length > 0) {
      logger.error(
        `Bundle verification FAILED for ${opts.ref} (${problems.length} ` +
          `problem(s)); nothing written. First few:\n  ${problems.slice(0, 5).join('\n  ')}`,
      )
      return 1
    }

    const count = Object.keys(manifest.files).length
    logger.log(
      `${count} file(s) verified for ${opts.ref} (template ` +
        `${manifest.templateSha}). Writing into ${opts.dest}.`,
    )

    // 5. Place the verified files into the repo, then drop any tombstoned
    // paths (moved/retired payload) still present — the deletion half of a
    // keel move, so a refresh is a true sync.
    placeFiles(filesDir, Object.keys(manifest.files), opts.dest)
    await untrackGeneratedOutputs(opts.dest, manifest)
    // The seed's repair steps, not reimplemented here. A bundle refresh must be
    // a true convergence, and two copies of a convergence rule is how they stop
    // agreeing about what a retired path is.
    const placement = await loadPackPlacement(repoRoot)
    const moved = placement.applyMovedPaths(opts.dest, manifest)
    const tombstoned = placement.removeTombstonedPaths(opts.dest, manifest)
    const movedNote = moved > 0 ? `, moved ${moved} relocated path(s)` : ''
    const tombstonedNote =
      tombstoned > 0 ? `, removed ${tombstoned} tombstoned path(s)` : ''
    // 6. Rebuild the per-repo harness aliases. The pack delivers the SOURCES —
    // CLAUDE.md, .mcp.json, .claude/skills — and every non-Claude surface is a
    // projection of them: AGENTS.md, opencode.json, .codex/, .cursor/, and the
    // flat .agents/skills/ mirror. A fetch that placed new sources and left the
    // old projections beside them ships a repo whose Codex and OpenCode views
    // disagree with its Claude view.
    //
    // Spawned, and non-fatal. The generators need the workspace install that a
    // freshly-fetched thin member may not have yet, and a missing projection is
    // a convenience lost, never a reason to fail a verified placement.
    await rebuildHarnessAliases(opts.dest)
    logger.log(
      `Placed ${count} verified file(s)${movedNote}${tombstonedNote} from ${opts.ref} (template ${manifest.templateSha}).`,
    )
    return 0
  } finally {
    safeDeleteSync(tmp)
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'fetch a keel release bundle, verify every SHA-256, and place the files',
  help: `Usage: node scripts/vowen/fetch-vowen-pack.mts --ref <source-sha> [flags]
  --ref <source-sha>  full source commit SHA to fetch
  --repo <owner/repo> source repo (default example-org/vowen)
  --dest <dir>        destination directory (default the repo root)
  --allow-non-member  place into a non-roster destination (requires --reason)
  --reason <why>      audited reason for --allow-non-member`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
