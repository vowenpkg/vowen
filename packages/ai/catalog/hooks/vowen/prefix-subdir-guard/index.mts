#!/usr/bin/env node
/**
 * @file Claude Code PreToolUse hook — prefix-subdir-guard. Blocks Write
 *   operations that create a new hyphen-prefixed file (`dir/foo-bar.ext`) when
 *   it should live in a subdirectory (`dir/foo/bar.ext`):
 *
 *   1. Existing subdir collision: `dir/foo/` already exists as a directory.
 *   2. Bare sibling + hyphenated file: `dir/foo.<ext>` already exists alongside
 *      the new `dir/foo-bar.<ext>` (2nd file).
 *   3. Flat prefix cluster: `dir/` already has >= 2 other distinct `foo-*.<ext>`
 *      stems (creating the 3rd file in the cluster). Compound extensions
 *      (`.test.mts`, `.spec.mts`, `.d.mts`, `.config.mts`, etc.) are stripped
 *      to a single stem so `foo-bar.mjs` + `foo-bar.d.mts` count as one logical
 *      file. Generic verb/polarity prefixes (`no-`, `prefer-`, `get-`, etc.)
 *      are ignored unless `dir/<prefix>/` already exists. Bypass phrase: `Allow
 *      prefix-subdir bypass`.
 */

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { normalizePath } from '../_shared/normalize-path.mts'
import { bypassPhrasePresent } from '../_shared/transcript.mts'

const BYPASS_PHRASE = 'Allow prefix-subdir bypass'

const COMPOUND_SUFFIX_RE =
  /\.(?:test|spec|d|config|stories|bench|types|generated)\.[^.]+$/u

const GENERIC_VERB_PREFIXES = new Set([
  'add',
  'assert',
  'build',
  'check',
  'create',
  'ensure',
  'find',
  'format',
  'get',
  'has',
  'index',
  'init',
  'is',
  'load',
  'make',
  'no',
  'parse',
  'prefer',
  'read',
  'require',
  'resolve',
  'run',
  'set',
  'sort',
  'test',
  'use',
  'validate',
  'verify',
  'write',
])

const EXEMPT_PATH_SEGMENTS = [
  '/.github/workflows/',
  '/.vowen/scripts/check/',
  '/.config/markdownlint-rules/',
  '/.config/oxlint-plugin/vowen/',
  '/packages/ai/catalog/agents/',
  '/packages/ai/catalog/commands/',
  '/packages/ai/catalog/hooks/vowen/',
  '/packages/pasta/packages/',
  '/test/generated/',
  '/test/snapshots/',
  '/fixtures/',
] as const

export interface PrefixSubdirFinding {
  readonly prefix: string
  readonly reason: 'bare-sibling' | 'existing-subdir' | 'flat-cluster'
  readonly siblings: readonly string[]
  readonly suggestedPath: string
}

/**
 * Strip compound suffixes (`.test.mts`, `.d.mts`, etc.) and the final extension
 * so sibling pairs like `foo-bar.mjs` + `foo-bar.d.mts` share one logical stem.
 */
export function logicalStem(filename: string): string {
  const withoutCompound = filename.replace(COMPOUND_SUFFIX_RE, '')
  if (withoutCompound !== filename) {
    return withoutCompound.toLowerCase()
  }
  const dot = filename.lastIndexOf('.')
  return (dot > 0 ? filename.slice(0, dot) : filename).toLowerCase()
}

/**
 * True when `filePath` lives under a directory whose flat naming is required by
 * an external spec or repo convention (workflows, checks, fixtures, etc.).
 */
export function isExemptFlatPath(filePath: string): boolean {
  const normalized = `/${normalizePath(filePath).replace(/^\/+/u, '')}`
  return EXEMPT_PATH_SEGMENTS.some(segment => normalized.includes(segment))
}

/**
 * Extract candidate hyphen prefixes for a stem, longest first.
 * For `tls-trust-bootstrap`, returns `['tls-trust', 'tls']`.
 */
export function candidatePrefixes(stem: string): string[] {
  const parts = stem.split('-').filter(Boolean)
  if (parts.length < 2) {
    return []
  }
  const prefixes: string[] = []
  for (let i = parts.length - 1; i >= 1; i -= 1) {
    prefixes.push(parts.slice(0, i).join('-'))
  }
  return prefixes
}

function buildSuggestedPath(dir: string, base: string, prefix: string): string {
  const remainder = base.slice(prefix.length + 1)
  return path.join(dir, prefix, remainder)
}

/**
 * Inspect a proposed new file path against existing siblings/subdirs in its
 * parent directory. Returns a finding if the file should live under
 * `dir/<prefix>/`, or `undefined` when the flat path is acceptable.
 */
export function inspectPrefixSubdir(
  filePath: string,
  options?: {
    readonly dirEntries?:
      | readonly { readonly isDir: boolean; readonly name: string }[]
      | undefined
    readonly fileExists?: boolean | undefined
  },
): PrefixSubdirFinding | undefined {
  if (!filePath || isExemptFlatPath(filePath)) {
    return undefined
  }
  const exists = options?.fileExists ?? existsSync(filePath)
  if (exists) {
    return undefined
  }

  const dir = path.dirname(filePath)
  const base = path.basename(filePath)
  const stem = logicalStem(base)
  const prefixes = candidatePrefixes(stem)
  if (prefixes.length === 0) {
    return undefined
  }

  let entries = options?.dirEntries
  if (entries === undefined) {
    if (!existsSync(dir)) {
      return undefined
    }
    try {
      entries = readdirSync(dir, { withFileTypes: true }).map(entry => ({
        isDir: entry.isDirectory(),
        name: entry.name,
      }))
    } catch {
      return undefined
    }
  }

  const subdirs = new Set(
    entries.filter(e => e.isDir).map(e => e.name.toLowerCase()),
  )
  // Rule 1: existing subdir matches prefix (e.g. `vpg/` exists when writing `vpg-action.mts`).
  for (const prefix of prefixes) {
    if (subdirs.has(prefix)) {
      return {
        prefix,
        reason: 'existing-subdir',
        siblings: [],
        suggestedPath: buildSuggestedPath(dir, base, prefix),
      }
    }
  }

  const fileStems = new Set(
    entries
      .filter(e => !e.isDir)
      .map(e => logicalStem(e.name))
      .filter(s => s && s !== stem),
  )

  for (const prefix of prefixes) {
    if (GENERIC_VERB_PREFIXES.has(prefix)) {
      continue
    }
    const bareMatch = fileStems.has(prefix)
    const hyphenMatches = [...fileStems]
      .filter(s => s.startsWith(`${prefix}-`))
      .toSorted()
    // Rule 2: bare `foo.*` exists alongside new `foo-bar.*`.
    if (bareMatch) {
      return {
        prefix,
        reason: 'bare-sibling',
        siblings: [prefix, ...hyphenMatches],
        suggestedPath: buildSuggestedPath(dir, base, prefix),
      }
    }
    // Rule 3: >= 2 existing `foo-*` siblings -> creating the 3rd in a flat cluster.
    if (hyphenMatches.length >= 2) {
      return {
        prefix,
        reason: 'flat-cluster',
        siblings: hyphenMatches,
        suggestedPath: buildSuggestedPath(dir, base, prefix),
      }
    }
  }

  return undefined
}

export const check = editGuard((filePath, _content, payload) => {
  const finding = inspectPrefixSubdir(filePath)
  if (!finding) {
    return undefined
  }
  if (bypassPhrasePresent(payload.transcript_path, BYPASS_PHRASE)) {
    return undefined
  }
  const detail =
    finding.reason === 'existing-subdir'
      ? `subdir \`${finding.prefix}/\` already exists in ${path.dirname(filePath)}`
      : `flat \`${finding.prefix}-*\` cluster (${finding.siblings.join(', ')})`
  return block(
    [
      `prefix-subdir-guard: ${detail} — group \`${finding.prefix}-*\` files under \`${finding.prefix}/\`.`,
      `where: ${filePath}`,
      `fix: write to ${finding.suggestedPath} instead (and move existing siblings if needed).`,
      BYPASS_PHRASE,
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['prefix-subdir'],
  bypassMode: 'manual',
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Write'],
  scope: 'convention',
  type: 'guard',
})
void runHook(hook, import.meta.url)
