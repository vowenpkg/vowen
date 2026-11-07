#!/usr/bin/env node
// Claude Code PreToolUse hook — private-package-name-guard.
//
// Blocks a `package.json` write that gives a `private: true` package a
// publishable-looking identity. `private-packages-are-unpublishable` already
// catches this, but at the GATE — by which point the name is in the manifest,
// possibly in a lockfile, and possibly referenced by a sibling. Renaming then
// costs a reference sweep. Renaming at the edit costs one keystroke.
//
// Three ways a private package reads as publishable, all blocked here:
//   - a SCOPE (`@acme/tests`), which squats a namespace the repo may not own
//   - a name that does not match its own directory
//   - a version other than `0.0.0`, which invites release reasoning about
//     something that never ships
//
// The name is the package's OWN directory, never its path. A path-derived name
// renames on every move, so relocating a directory would rewrite every
// dependent manifest and the lockfile for a change that moved no code.
//
// Bypass: `Allow private-package-name bypass`.

import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { gitOut } from '../_shared/git-branch.mts'

import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { verdictLine } from '../_shared/verdict.mts'

import type { GuardResult } from '../_shared/guard.mts'

const PRIVATE_VERSION = '0.0.0'

/**
 * The name a private package at `manifestPath` must carry, or undefined for a
 * repo-root manifest, whose name is the repo's own identity.
 */
export function expectedLocalName(
  manifestPath: string,
  isRepoRoot: (dir: string) => boolean = dirIsRepoRoot,
): string | undefined {
  const dir = path.posix.dirname(normalizePath(manifestPath))
  if (dir === '' || dir === '.') {
    return undefined
  }
  if (isRepoRoot(dir)) {
    return undefined
  }
  const ownDir = normalizePath(dir).split('/').filter(Boolean).at(-1) ?? ''
  return ownDir || undefined
}

/**
 * Whether `dir` is a checkout's top level.
 *
 * Asks git rather than probing for a `.git` entry: git is the authority on what
 * a toplevel is, and it answers correctly for a linked worktree, whose `.git`
 * is a FILE rather than a directory. Injected in specs so the decision stays
 * testable without a real repo.
 */
export function dirIsRepoRoot(dir: string): boolean {
  // `git rev-parse --show-toplevel` DIRECTLY rather than the shared
  // resolveRepoRoot: that helper falls back to returning its input when git
  // cannot answer, so comparing the two would read every unresolvable path as
  // a root and disarm the guard everywhere. Requiring a real answer that
  // equals `dir` fails SAFE — an unknown path is treated as a sub-package and
  // still has to justify its name.
  const top = gitOut(dir, ['rev-parse', '--show-toplevel'])
  return !!top && normalizePath(top) === normalizePath(dir)
}

export interface PrivateNameFinding {
  readonly expected: string | undefined
  readonly reason: 'invalid-name' | 'scoped' | 'version' | 'wrong-name'
  readonly saw: string
}

export function isValidPrivatePackageName(name: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{0,213}$/.test(name)
}

/**
 * The finding for a manifest's proposed content, or undefined when it is fine.
 * Pure over the parsed manifest so the decision is testable without a file.
 */
export function findPrivateNameProblem(
  manifestPath: string,
  manifest: {
    name?: unknown | undefined
    private?: unknown | undefined
    version?: unknown | undefined
  },
): PrivateNameFinding | undefined {
  if (manifest.private !== true) {
    return undefined
  }
  const name = typeof manifest.name === 'string' ? manifest.name : ''
  if (!name) {
    return undefined
  }
  const expected = expectedLocalName(manifestPath)
  if (name.startsWith('@')) {
    return { expected, reason: 'scoped', saw: name }
  }
  if (!isValidPrivatePackageName(name)) {
    return { expected, reason: 'invalid-name', saw: name }
  }
  // A root manifest has no directory to name itself after, so only its version
  // is judged here. The check owns the fuller root story.
  if (expected !== undefined && name !== expected) {
    return { expected, reason: 'wrong-name', saw: name }
  }
  const version = typeof manifest.version === 'string' ? manifest.version : ''
  if (version && version !== PRIVATE_VERSION) {
    return { expected, reason: 'version', saw: version }
  }
  return undefined
}

/**
 * The block text for a finding.
 */
export function message(
  manifestPath: string,
  finding: PrivateNameFinding,
): string {
  const why =
    finding.reason === 'invalid-name'
      ? 'npm cannot use this directory name as a package name'
      : finding.reason === 'version'
        ? 'a package that never publishes has no release to be that version of'
        : finding.reason === 'scoped'
          ? 'a scope squats a namespace the repo may not own'
          : 'the name is the package OWN directory, never its path'
  const want =
    finding.reason === 'invalid-name'
      ? 'rename the directory to a valid npm package name'
      : finding.reason === 'version'
        ? PRIVATE_VERSION
        : (finding.expected ?? '(the repo name, for a root manifest)')
  return verdictLine(
    'block',
    'private-package-name-guard',
    `a private package is wearing a publishable identity - ${why}\n  ${manifestPath}\n  saw: ${finding.saw}\n  want: ${want}`,
  )
}

export const check = editGuard((filePath, content): GuardResult => {
  if (path.basename(normalizePath(filePath)) !== 'package.json' || !content) {
    return undefined
  }
  let manifest: Record<string, unknown>
  try {
    manifest = JSON.parse(content) as Record<string, unknown>
  } catch {
    // Malformed JSON is another guard's finding, never this one's.
    return undefined
  }
  const finding = findPrivateNameProblem(filePath, manifest)
  return finding ? block(message(filePath, finding)) : undefined
})

export const hook = defineHook({
  bypass: ['private-package-name'],
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
