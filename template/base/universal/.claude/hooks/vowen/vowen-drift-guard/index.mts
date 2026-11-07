#!/usr/bin/env node
import { sharedTemplateBasePath } from '../../../../scripts/vowen/paths/util.mts'
// Claude Code PreToolUse hook — keel-drift-guard.
//
// @dispatch-snapshot-exclude — NOT bundled into the V8 hook-dispatch snapshot.
//   `loadDeps()` imports the keel's own uncascaded manifest by absolute
//   path at runtime, which a snapshot-booted process cannot do: it registers
//   no dynamic-import callback, so the call throws
//   ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING. `loadDeps` treats any failure as
//   "not a keel checkout" and returns undefined, so under the snapshot
//   this guard was inert everywhere rather than only in members. The runtime
//   import is the point of the hook, so it is excluded rather than rewritten.
//
// @file The write-time twin of
//   scripts/vowen/check/keel-controlled-files-are-classified.mts. Blocks an
//   Edit / MultiEdit / Write to a ROOT COPY of a byte-controlled keel path
//   (mirror / optional) that WOULD drift from its resolved template source, so a
//   keel-controlled file is edited only in `template/base/universal` then re-cascaded
//   — never hand-patched at the root (the silent-drift class that shipped a stale
//   release-github.yml / publish-npm.yml). It never fires on a path under
//   `template/`, the canonical source, on an already-matching edit, on an
//   EXPECTED / PRESET / native-handler path, content varies per repo, or in a
//   member (no `template/base/universal` → this is no-keel-fork-guard's job).
//
// Keel-only in effect: the classification manifest + cascade resolver live
// under `scripts/repo/`, not cascaded, imported at runtime and guarded — a
// member fails open (allow).
//
// fix: edit `template/base/universal/<path>`, then re-cascade
//      (`node scripts/repo/sync.mts`).
//      Detail: docs/vowen/agents.md/keel-controlled-drift.md.

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { isKeelTarget } from '../_shared/vowen-context.mts'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { NATIVE_HANDLER_FILES } from '../_shared/native-handler-files.mts'
import { resolveEditedText } from '../_shared/payload.mts'
import { toCopyLink } from '../../../../scripts/vowen/cli/terminal-link.mts'

/**
 * Injected classification + resolution dependencies (pure predicate below
 * stays testable, the `check` wires the real cascade engine at runtime).
 */
export interface KeelDriftDeps {
  // True when `relPosix` is byte-controlled (under a mirror / optional entry).
  readonly isByteControlled: (relPosix: string) => boolean
  // True when `relPosix` is EXPECTED / PRESET / native-handler, content varies.
  readonly isExcluded: (relPosix: string) => boolean
  // The resolved template winner content for `relPosix` (base + kind +
  // overrides), or undefined when no layer provides it for this repo.
  readonly resolveWinnerContent: (relPosix: string) => string | undefined
}

/**
 * True when editing `filePath` (a root copy under `repoRoot`) to `content`
 * would drift it from its resolved template source. Pure: the manifest +
 * resolver are injected via `deps`. Never fires for a path under `template/`
 * the source, an excluded (per-repo-varying) path, a path with no resolvable
 * winner, or an edit whose post-edit text already matches the winner.
 */
export function isKeelControlledDrift(
  filePath: string,
  content: string | undefined,
  repoRoot: string,
  deps: KeelDriftDeps,
): boolean {
  const norm = normalizePath(filePath)
  const rootNorm = normalizePath(repoRoot)
  if (norm !== rootNorm && !norm.startsWith(`${rootNorm}/`)) {
    return false
  }
  const rel = norm.slice(rootNorm.length + 1)
  // A path UNDER template/ is the canonical SOURCE, never a root copy.
  if (rel === 'template' || rel.startsWith('template/')) {
    return false
  }
  if (!deps.isByteControlled(rel) || deps.isExcluded(rel)) {
    return false
  }
  const winner = deps.resolveWinnerContent(rel)
  // No resolvable canonical source, or an undeterminable post-edit text — fail
  // open, can't prove drift.
  if (winner === undefined || content === undefined) {
    return false
  }
  return content !== winner
}

// The keel root for `filePath`: the nearest ancestor carrying
// `template/base/universal`. undefined when there is none (a member / non-keel repo).
function findKeelRoot(filePath: string): string | undefined {
  let dir = path.dirname(path.resolve(filePath))
  const { root } = path.parse(dir)
  for (;;) {
    if (existsSync(sharedTemplateBasePath(dir))) {
      return dir
    }
    if (dir === root) {
      return undefined
    }
    const parent = path.dirname(dir)
    if (parent === dir) {
      return undefined
    }
    dir = parent
  }
}

function readFileSafe(abs: string): string | undefined {
  try {
    return readFileSync(abs, 'utf8')
  } catch {
    return undefined
  }
}

// Build the real deps from the keel-only cascade engine. scripts/repo/ is
// not cascaded, so the import is runtime + guarded; any failure (a member, a
// half-installed tree) fails open by returning undefined.
async function loadDeps(
  repoRoot: string,
): Promise<KeelDriftDeps | undefined> {
  const manifestPath = path.join(
    repoRoot,
    'scripts/repo/commit-cascade/manifest.mts',
  )
  if (!existsSync(manifestPath)) {
    return undefined
  }
  try {
    const manifest = (await import(pathToFileURL(manifestPath).href)) as {
      IDENTICAL_FILES: readonly string[]
      OPTIONAL_IDENTICAL_FILES: readonly string[]
      PRESET_FILES: readonly string[]
      EXPECTED_FILES: readonly string[]
    }
    const layers = (await import(
      pathToFileURL(
        path.join(repoRoot, 'scripts/repo/commit-cascade/template-layers.mts'),
      ).href
    )) as {
      resolveTemplateSource: (
        relPath: string,
        options: unknown,
      ) => { winner: string | undefined }
      layerAbsPath: (layer: string, relPath: string) => string
    }
    const config = (await import(
      pathToFileURL(
        path.join(
          repoRoot,
          'scripts/repo/commit-cascade/keel-config.mts',
        ),
      ).href
    )) as { composeOptionsFor: (targetDir: string) => unknown }
    const composeOpts = config.composeOptionsFor(repoRoot)
    const byteControlled = [
      ...manifest.IDENTICAL_FILES,
      ...manifest.OPTIONAL_IDENTICAL_FILES,
    ]
    const excluded = new Set<string>([
      ...manifest.EXPECTED_FILES,
      ...manifest.PRESET_FILES,
      ...NATIVE_HANDLER_FILES,
    ])
    return {
      isByteControlled: rel =>
        byteControlled.some(
          entry => rel === entry || rel.startsWith(`${entry}/`),
        ),
      isExcluded: rel => excluded.has(rel),
      resolveWinnerContent: rel => {
        const resolution = layers.resolveTemplateSource(rel, composeOpts)
        return resolution.winner === undefined
          ? undefined
          : readFileSafe(layers.layerAbsPath(resolution.winner, rel))
      },
    }
  } catch {
    return undefined
  }
}

export const check = editGuard(async (filePath, _content, payload) => {
  // Convention guard — stand down outside a keel repo (also gated by the
  // defineHook scope) where the operator can't even self-authorize a bypass.
  if (!isKeelTarget(payload)) {
    return undefined
  }
  const repoRoot = findKeelRoot(filePath)
  if (!repoRoot) {
    // Not the keel (no template/base/universal). A member hand-editing a cascaded
    // file is no-keel-fork-guard's concern, not this guard's.
    return undefined
  }
  const deps = await loadDeps(repoRoot)
  if (!deps) {
    return undefined
  }
  // Compare the FULL post-edit text (Write content, or the on-disk file with the
  // Edit / MultiEdit folded in) so an Edit fragment never false-positives.
  const postEditText = resolveEditedText(payload)
  if (!isKeelControlledDrift(filePath, postEditText, repoRoot, deps)) {
    return undefined
  }
  const rel = normalizePath(filePath).slice(normalizePath(repoRoot).length + 1)
  return block(
    `keel-drift-guard: edit template/base/universal/${rel}; run ${toCopyLink('pnpm run dogfood')}.`,
  )
})

export const hook = defineHook({
  bypass: ['keel-drift'],
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'MultiEdit', 'Write'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
