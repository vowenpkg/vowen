#!/usr/bin/env node
// Claude Code PreToolUse hook — paths-mts-inherit-guard.
//
// Mantra: 1 path, 1 reference (per-package).
//
// `scripts/paths.mts` is the canonical per-package paths module —
// like `package.json`, every package gets its own. Sub-packages
// inherit from the nearest ancestor's paths.mts via:
//
//   export * from '<rel>/paths.mts'
//
// The hook blocks Edit/Write tool calls that would land a sub-package
// `paths.mts` (or `paths.cts`) whose final content lacks the
// `export *` re-export from an ancestor.
//
// What counts as a "sub-package paths.mts":
//   - File path matches `<something>/scripts/paths.{mts,cts}` or the segmented
//     `scripts/repo/**/paths.{mts,cts}` layout
//   - There exists an ancestor `scripts/paths.{mts,cts}` higher in
//     the directory tree, and not the same file.
//
// What counts as proper inheritance:
//   - The final content contains a line matching
//     `^export \* from ['"][^'"]*paths\.m?ts['"]`
//     where the target is a path that resolves to an ancestor's
//     paths.mts. The hook checks the textual `export *` line; it
//     doesn't resolve the target to verify the ancestor exists
//     on disk (the ancestor may also be a fresh Edit in the same
//     diff — we trust the consumer's intent).
//
// Repo-root .vowen/scripts/paths.mts is exempt — there's no ancestor to
// inherit from. We detect "is repo root" by checking whether any
// parent dir between the file and the filesystem root contains
// another scripts/paths.{mts,cts}.
//
// Bypass: `Allow paths-mts-inherit bypass` typed verbatim by the
// user in a recent conversation turn.
//
// Fails open on every error (exit 0 + log) so a buggy hook can't
// brick the session.
//
// Reads a Claude Code PreToolUse JSON payload from stdin:
//   { "tool_name": "Edit" | "Write" | "MultiEdit",
//     "tool_input": { "file_path": "...", "new_string"?: "...",
//                     "content"?: "..." },
//     "transcript_path": "/.../session.jsonl" }
//
// Exits:
//   0 — allowed (not a sub-package paths.mts, repo-root paths.mts,
//       inheritance present, or bypass phrase recent).
//   2 — blocked (with stderr explanation + the inheritance pattern
//       the maintainer should paste).
//   2 — blocked when an in-scope inheritance analysis cannot complete.

import { existsSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '../_shared/normalize-path.mts'

import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { compactPathDiagnostic } from '../_shared/path-diagnostic.mts'
import { resolveEditedText } from '../_shared/payload.mts'
import { pathsInheritanceTargets } from '../_shared/ast/paths-inheritance.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'

import type { GuardResult } from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'

const BYPASS_PHRASE = 'Allow paths-mts-inherit bypass'

// Match any path that ends with `/paths.mts` or `/paths.cts`, whether at the
// start of the string or after a directory separator.
const PATHS_MTS_RE = /(?:^|\/)paths\.(?:cts|mts)$/
// Ancestor paths.mts can live at `scripts/paths.{mts,cts}` (per-package
// convention) OR `.vowen/scripts/paths.{mts,cts}` (the repo-root canonical
// module after the scripts/{vowen,repo} segmentation moved it under vowen/).
// Probe both, in directory-depth order, so the walk finds the nearest ancestor
// whether or not a given repo has been segmented yet.
const ANCESTOR_REL_CANDIDATES: readonly string[] = [
  'scripts/paths.mts',
  'scripts/paths.cts',
  '.vowen/scripts/paths.mts',
  '.vowen/scripts/paths.cts',
]

/**
 * Walk up from `filePath` looking for an ancestor paths module —
 * `scripts/paths.{mts,cts}` or `.vowen/scripts/paths.{mts,cts}` (the post-
 * segmentation repo-root location). Returns the absolute path of the nearest
 * one, or `undefined` if there's no ancestor (i.e. this IS the repo-root
 * paths.mts).
 *
 * Stops at the first ancestor found OR at the filesystem root.
 */
export function findAncestorPathsMts(filePath: string): string | undefined {
  const resolvedSelf = path.resolve(filePath)
  const fileDir = path.dirname(resolvedSelf)
  // Skip the current file's own dir — we want a STRICT ancestor.
  let cur = path.dirname(fileDir)
  const root = path.parse(cur).root
  while (cur && cur !== root) {
    for (let i = 0, { length } = ANCESTOR_REL_CANDIDATES; i < length; i += 1) {
      const candidate = path.join(cur, ANCESTOR_REL_CANDIDATES[i]!)
      if (existsSync(candidate) && candidate !== resolvedSelf) {
        return candidate
      }
    }
    const parent = path.dirname(cur)
    /* c8 ignore start - unreachable on POSIX: while condition already excludes root */
    if (parent === cur) {
      break
    }
    /* c8 ignore stop */
    cur = parent
  }
  return undefined
}

function inheritsExactly(
  filePath: string,
  source: string,
  ancestor: string,
): boolean {
  const targets = pathsInheritanceTargets(filePath, source)
  if (!targets) {
    return false
  }
  return targets.length === 1 && targets[0] === path.resolve(ancestor)
}

function inheritanceBlock(filePath: string, ancestor: string, saw: string) {
  const relAncestor = normalizePath(
    path.relative(path.dirname(filePath), ancestor),
  )
  return block(
    [
      `paths-mts-inherit-guard: inheritance is invalid. where: ${compactPathDiagnostic(filePath)}`,
      `saw: ${compactPathDiagnostic(saw)}; wanted ${compactPathDiagnostic(normalizePath(ancestor))}.`,
      `fix: first line \`export * from '${compactPathDiagnostic(relAncestor)}'\`, then add overrides below. Bypass: ${BYPASS_PHRASE}.`,
    ].join('\n'),
  )
}

export function checkPathsInheritanceEdit(
  filePath: string,
  content: string | undefined,
  payload: ToolCallPayload,
): GuardResult {
  const normalizedFilePath = normalizePath(filePath)
  if (!PATHS_MTS_RE.test(normalizedFilePath)) {
    return undefined
  }

  // Match package script owners and segmented scripts/repo owners.
  if (
    !/(?:^|\/)scripts\/(?:repo\/(?:.+\/)?)?paths\.(?:cts|mts)$/.test(
      normalizedFilePath,
    )
  ) {
    return undefined
  }

  const ancestor = findAncestorPathsMts(filePath)
  if (!ancestor) {
    return undefined
  }

  if (
    bypassPhrasePresent(payload.transcript_path, BYPASS_PHRASE, {
      optionalSuffix: true,
    })
  ) {
    return undefined
  }

  const resolved = resolveEditedText(payload)
  if (resolved !== undefined) {
    if (inheritsExactly(filePath, resolved, ancestor)) {
      return undefined
    }
    return inheritanceBlock(
      filePath,
      ancestor,
      'the complete edited file did not resolve one export to the nearest ancestor',
    )
  }

  return inheritanceBlock(
    filePath,
    ancestor,
    content === undefined
      ? 'the supported edit had no reconstructable resulting content'
      : 'the edited fragment did not reconstruct the resulting file',
  )
}

export const hook = defineHook({
  bypass: ['paths-mts-inherit'],
  bypassMode: 'manual',
  bypassOptional: true,
  check: editGuard((filePath, content, payload) => {
    try {
      return checkPathsInheritanceEdit(filePath, content, payload)
    } catch (error) {
      return block(
        [
          `paths-mts-inherit-guard: inheritance analysis failed. where: ${compactPathDiagnostic(filePath)}`,
          `saw: ${compactPathDiagnostic(String(error))}; wanted a completed nearest-ancestor analysis.`,
          'fix: repair the paths inheritance analyzer, then retry the edit.',
        ].join('\n'),
      )
    }
  }),
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  scope: 'convention',
  type: 'guard',
})
void runHook(hook, import.meta.url)
