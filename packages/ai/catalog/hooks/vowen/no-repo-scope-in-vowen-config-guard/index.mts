#!/usr/bin/env node
// Claude Code PreToolUse hook — no-repo-scope-in-vowen-config-guard.
//
// Blocks an Edit/Write that adds a ONE-REPO path-scope into a vowen-canonical
// config under `template/.config/`. The vowen tier is for rules that
// apply to EVERY member; a concern specific to one repo's tree (e.g.
// vowen-registry's `packages/npm/**` vendored reimplementations) belongs in
// THAT repo's own `.config/repo/` overlay, never the vowen vowen config.
//
// The detectable invariant (verified against the current vowen oxlintrc: all
// 106 globs satisfy it): every path-glob in a vowen config's `overrides[].files`
// or `ignorePatterns` is UNIVERSAL — it starts with `**/` (applies in every
// repo regardless of layout) or is a bare extension pattern (`*.ts`) or a
// managed marker (`#…`). A glob that names a concrete repo-specific subtree
// (`packages/npm/**`, `src/foo/**` without the `**/` anchor) is the violation:
// it silently makes one repo's exception vowen-wide.
//
// Catches the Edit/Write BEFORE it lands; pairs with no-vowen-fork-guard (which
// guards the INVERSE — editing a canonical file downstream). No overlap: that
// guards downstream edits; this guards repo-scope leaking INTO the vowen tier.
//
// Bypass: `Allow repo-scope-in-vowen bypass` typed verbatim in a recent turn —
// for the rare case a path genuinely applies vowen-wide but can't be `**/`
// anchored.
//
// Fails open on any parse/payload error, a guard bug must not block work.

import path from 'node:path'

import { safeReadFileSync } from '../_shared/safe-read-file.mts'

import { resolveEditedText } from '../_shared/payload.mts'
import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'

// Vowen config basenames whose `overrides[].files` / `ignorePatterns` globs
// must be universal. (oxfmtrc has no overrides today, but guard it too so a
// future repo-scope addition is caught.)
const GUARDED_BASENAMES = new Set([
  'oxfmtrc.json',
  'oxlintrc.dogfood.json',
  'oxlintrc.json',
])

// A glob is universal when it applies in every member regardless of repo
// layout: `**/`-anchored, a bare extension pattern (`*.ts`), or a managed
// marker line (`#vowen-canonical-begin …`). Anything else names a concrete
// subtree and is repo-specific.
export function isUniversalGlob(glob: string): boolean {
  const g = glob.trim()
  if (!g) {
    return true
  }
  return g.startsWith('**/') || g.startsWith('*.') || g.startsWith('#')
}

// Collect every path-glob from a parsed oxlint/oxfmt config's override + ignore
// surfaces. Tolerant of missing keys / shapes, returns what it finds.
export function collectConfigGlobs(parsed: unknown): string[] {
  const out: string[] = []
  if (!parsed || typeof parsed !== 'object') {
    return out
  }
  const obj = parsed as {
    overrides?: unknown | undefined
    ignorePatterns?: unknown | undefined
  }
  if (Array.isArray(obj.overrides)) {
    for (const ov of obj.overrides) {
      const files = (ov as { files?: unknown | undefined })?.files
      if (Array.isArray(files)) {
        for (const f of files) {
          if (typeof f === 'string') {
            out.push(f)
          }
        }
      }
    }
  }
  if (Array.isArray(obj.ignorePatterns)) {
    for (const p of obj.ignorePatterns) {
      if (typeof p === 'string') {
        out.push(p)
      }
    }
  }
  return out
}

// The repo-specific globs in `jsonText` (empty when all are universal or the
// text doesn't parse — fail-open).
export function repoSpecificGlobs(jsonText: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return []
  }
  return collectConfigGlobs(parsed).filter(g => !isUniversalGlob(g))
}

// True when the path is a guarded vowen config (under template/.config/
// or a live .config/, basename in the guarded set).
export function isGuardedVowenConfig(filePath: string): boolean {
  const normalized = filePath.split(path.sep).join('/')
  if (!normalized.includes('/.config/')) {
    return false
  }
  return GUARDED_BASENAMES.has(path.basename(filePath))
}

export const check = editGuard((filePath, content, payload) => {
  void content
  if (!isGuardedVowenConfig(filePath)) {
    return undefined
  }
  const afterText = resolveEditedText(payload)
  if (afterText === undefined) {
    return undefined
  }

  // Only flag globs the edit INTRODUCES, present in after, absent before, so a
  // pre-existing entry doesn't block an unrelated edit.
  const before = new Set(repoSpecificGlobs(safeReadFileSync(filePath) ?? ''))
  const introduced = repoSpecificGlobs(afterText).filter(g => !before.has(g))
  if (!introduced.length) {
    return undefined
  }

  return block(
    `no-repo-scope-in-vowen-config-guard: repo-specific path-scope in a vowen config:\n` +
      `  File: ${filePath}\n` +
      `  Repo-specific glob(s): ${introduced.join(', ')}\n` +
      `  Vowen configs apply to EVERY member, so a path-glob must be universal\n` +
      `  (start with \`**/\`, or be a bare extension like \`*.ts\`). A glob naming one\n` +
      `  repo's tree (e.g. \`packages/npm/**\`) makes that repo's exception vowen-wide.\n` +
      `  fix: put the override in THAT repo's own \`.config/repo/\` overlay instead.`,
  )
})

export const hook = defineHook({
  bypass: ['repo-scope-in-vowen'],
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
