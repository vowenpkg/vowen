#!/usr/bin/env node
import { sharedTemplateBasePath } from '../paths/util.mts'
/*
 * @file Gate: a collection literal is declared in exactly one file.
 *
 *   Two modules holding the same array of strings is the DRY violation
 *   docs/vowen/agents.md/single-source-of-truth.md forbids, and the copies do
 *   not stay equal: one gets the new entry, the other keeps shipping the old
 *   list, and a green gate hides the gap. `KINDS` lived in both
 *   check/agent/dirs-are-segmented.mts and the claude-segmentation-guard hook,
 *   each with its own copy of the same rationale comment; `DEPENDENCY_FIELDS`
 *   was five declarations under four names.
 *
 *   Detection is content-keyed, not name-keyed: the same entries under
 *   different names (`DEP_FIELDS` vs `DEPENDENCY_FIELDS` vs `DEP_SECTIONS`) is
 *   the same collection and the case most likely to drift, since a reader
 *   searching one name never finds the others.
 *
 *   The producer scans canonical templates and repo sources, not generated
 *   cascade mirrors. Members scan their installed source tree.
 *
 *   Literals under MIN_ITEMS entries are skipped: three strings coincide by
 *   accident often enough that flagging them buries the real findings.
 *
 *   Usage: node scripts/vowen/check/collections-are-single-sourced.mts [--json]
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { debugNs } from '@fleet/lib-stable/debug/output'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'
import { isCascadeMirrorPath } from '../fs/cascade-mirror-scope.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getDefaultLogger()

/**
 * Below this, a shared list is as likely coincidence as duplication.
 */
export const MIN_ITEMS = 4

/**
 * Directory names never scanned: the mirror tree, build output, vendored code,
 * and the per-session worktrees.
 */
export const SKIP_DIRS: readonly string[] = [
  '.git',
  '_dist',
  'build',
  'coverage',
  'node_modules',
  'template',
  'upstream',
  'worktrees',
]

/**
 * One collection literal found in a source file.
 */
export interface CollectionDecl {
  readonly file: string
  readonly items: readonly string[]
  readonly name: string
}

// `const NAME = [ 'a', 'b' ]`, with an optional `export` and type annotation.
// Deliberately shallow: a literal spanning a nested structure is not the
// hand-maintained flat list this gate is about.
const COLLECTION_RE =
  /(?:export\s+)?const\s+([A-Z][A-Z\d_]*)\s*(?::[^=]*)?=\s*\[([^\]]*)\]/g
const STRING_RE = /'([^']+)'/g

/**
 * Every flat string-array constant in `source`. Pure.
 */
export function extractCollections(
  source: string,
  file: string,
): CollectionDecl[] {
  const out: CollectionDecl[] = []
  for (const match of source.matchAll(COLLECTION_RE)) {
    if (!/^\s*(?:'[^']+'\s*,\s*)*'[^']+'\s*,?\s*$/.test(match[2]!)) {
      continue
    }
    const items = [...match[2]!.matchAll(STRING_RE)].map(m => m[1]!)
    if (items.length >= MIN_ITEMS) {
      out.push({ file, items, name: match[1]! })
    }
  }
  return out
}

/**
 * The content key a collection groups by: deduped, sorted entries. Two lists
 * with the same key are the same collection whatever they are named.
 */
export function collectionKey(items: readonly string[]): string {
  return [...new Set(items)].toSorted().join('|')
}

/**
 * Groups of declarations sharing a content key across two or more FILES,
 * keyed by that content key. Sorted by key for a stable report. Pure.
 */
export function findDuplicateGroups(
  decls: readonly CollectionDecl[],
): Map<string, CollectionDecl[]> {
  const byKey = new Map<string, CollectionDecl[]>()
  for (let i = 0, { length } = decls; i < length; i += 1) {
    const decl = decls[i]!
    const key = collectionKey(decl.items)
    const bucket = byKey.get(key)
    if (bucket) {
      bucket.push(decl)
    } else {
      byKey.set(key, [decl])
    }
  }
  const out = new Map<string, CollectionDecl[]>()
  const keys = [...byKey.keys()].toSorted()
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    const bucket = byKey.get(key)!
    if (new Set(bucket.map(d => d.file)).size >= 2) {
      out.set(key, bucket)
    }
  }
  return out
}

/**
 * Every `.mts` under `dir`, skipping SKIP_DIRS. Returns repo-relative paths.
 */
export function listSourceFiles(repoRoot: string, dir: string): string[] {
  const out: string[] = []
  const isProducer = existsSync(sharedTemplateBasePath(repoRoot))
  const walk = (abs: string): void => {
    let entries: string[]
    try {
      entries = readdirSync(abs)
    } catch {
      return
    }
    for (let i = 0, { length } = entries; i < length; i += 1) {
      const entry = entries[i]!
      if (SKIP_DIRS.includes(entry)) {
        continue
      }
      const child = path.join(abs, entry)
      if (isProducer && isCascadeMirrorPath(path.relative(repoRoot, child))) {
        continue
      }
      let isDir = false
      try {
        isDir = statSync(child).isDirectory()
      } catch {
        continue
      }
      if (isDir) {
        walk(child)
      } else if (entry.endsWith('.mts')) {
        out.push(path.relative(repoRoot, child))
      }
    }
  }
  walk(path.join(repoRoot, dir))
  return out.toSorted()
}

/**
 * The trees scanned. Both hold hand-maintained keel source; `template/` is
 * excluded by SKIP_DIRS because it mirrors them byte for byte.
 */
export const SCANNED_TREES: readonly string[] = ['.claude/hooks', 'scripts']

function main(): number {
  const decls: CollectionDecl[] = []
  const trees = [...SCANNED_TREES]
  if (existsSync(sharedTemplateBasePath(REPO_ROOT))) {
    trees.push(
      'template/base/universal/.claude/hooks',
      'template/base/universal/scripts',
    )
  }
  for (let i = 0, { length } = trees; i < length; i += 1) {
    for (const rel of listSourceFiles(REPO_ROOT, trees[i]!)) {
      try {
        decls.push(
          ...extractCollections(
            readFileSync(path.join(REPO_ROOT, rel), 'utf8'),
            rel,
          ),
        )
      } catch {
        // Unreadable source — the lint gate owns that failure.
      }
    }
  }
  const groups = findDuplicateGroups(decls)
  const fresh = [...groups.values()]
  if (process.argv.includes('--json')) {
    // JSON reports must reach stdout without logger prefixes or filtering.
    // oxlint-disable-next-line keel/no-direct-stream-write -- JSON output
    process.stdout.write(
      stringifyWithFormatting({ fresh }, getDefaultFormatting()),
    )
    return fresh.length === 0 ? 0 : 1
  }
  if (fresh.length === 0) {
    debugNs(
      'keel:check',
      '[collections-are-single-sourced] every collection has one home.',
    )
    return 0
  }
  for (let i = 0, { length } = fresh.length ? fresh : []; i < length; i += 1) {
    const bucket = fresh[i]!
    logger.fail(
      [
        `[collections-are-single-sourced] the same ${bucket[0]!.items.length}-entry list is declared in ${new Set(bucket.map(d => d.file)).size} files:`,
        ...bucket.map(d => `    ${d.name} — ${d.file}`),
        '  Copies drift: one gains the new entry, the other keeps shipping the old',
        '  list. Move it to ONE module and import it',
        '  (docs/vowen/agents.md/single-source-of-truth.md).',
      ].join('\n'),
    )
  }
  return 1
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks that a collection literal is declared in exactly one file',
  help: 'Usage: node scripts/vowen/check/collections-are-single-sourced.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => {
    process.exitCode = main()
  }, SCRIPT_META)
}
