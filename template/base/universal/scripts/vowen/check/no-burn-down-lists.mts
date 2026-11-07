#!/usr/bin/env node
/*
 * @file `check --all` gate: no check ships a burn-down list.
 *
 *   A burn-down list is a constant naming the files that break the rule the
 *   check otherwise enforces, kept so a new rule can land before its backlog is
 *   clean. It inverts the cost of the rule: the check reports green, so nobody
 *   feels the debt, while every later reader has to work out whether a listed
 *   entry is a permanent exception or an unfinished migration.
 *
 *   Detected by NAME, not by shape. A `readonly string[]` of paths is an
 *   ordinary lookup table in most checks; what marks a burn-down list is an
 *   author calling it one. That keeps the gate free of false positives on
 *   legitimate data, and it is honest about what it can see: an author who
 *   renames the constant to hide it has written a different lie, which review
 *   catches.
 *
 *   A blessed set is NOT a burn-down list and is deliberately not flagged. A
 *   set of names the rule permits forever is part of the rule. The difference
 *   is permanence, and the name carries it.
 *
 *   There is no `--fix`. Emptying a burn-down list means doing the migration it
 *   was deferring, which is judgment, not a rewrite.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { gitSync } from '../git/exec.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Identifier spellings that declare a deferral backlog.
 *
 * `ALLOWLIST` and `EXEMPT` are absent on purpose: both name sets that a rule
 * may legitimately permit forever.
 */
// The prefix repeats: `HELPER_NAME_BURN_DOWN` carries two segments before the
// marker, and a single optional segment matched none of it.
// Named DEFERRAL rather than BURN_DOWN so the detector does not match its own
// declaration and report the file that enforces the rule.
const DEFERRAL_NAME_RE =
  /\b(?:[A-Z][A-Z0-9]*_)*(?:BURNDOWN|BURN_DOWN|KNOWN_VIOLATIONS|PENDING_MIGRATION|TODO_LIST)(?:_[A-Z0-9]+)*\b/

// Leading indent, an optional `export `, one binding keyword, then the space
// before the name.
const DECLARATION_RE =
  /^\s*(?:export\s+)?(?:const|enum|interface|let|type|var)\s/

/**
 * One offending declaration: where it is and what it is called.
 */
export interface BurnDownFinding {
  readonly file: string
  readonly line: number
  readonly name: string
}

/**
 * Every burn-down declaration in `source`, by line.
 *
 * Matches a declaration, never a mention: a doc comment explaining why burn-
 * down lists are banned must not trip the gate that bans them.
 */
export function findBurnDownDeclarations(
  source: string,
  file: string,
): BurnDownFinding[] {
  const findings: BurnDownFinding[] = []
  const lines = source.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    // Leading indent, an optional `export `, one binding keyword, then the
    // space before the name. Anchored at line start so a mention inside prose
    // or a string never reads as a declaration.
    if (!DECLARATION_RE.test(line)) {
      continue
    }
    const matched = DEFERRAL_NAME_RE.exec(line)
    if (matched) {
      findings.push({ file, line: i + 1, name: matched[0] })
    }
  }
  return findings
}

/**
 * The tracked check sources this gate reads.
 */
export function checkSourcePaths(
  options?: { repoRoot?: string | undefined } | undefined,
): string[] {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const repoRoot = opts.repoRoot ?? REPO_ROOT
  const result = gitSync(
    ['ls-files', '--', '**/check/*.mts', '**/checks/*.mts'],
    {
      cwd: repoRoot,
      maxBuffer: 64 * 1024 * 1024,
    },
  )
  // `gitSync` answers a SpawnSyncReturns, never a string: stringifying the
  // result itself yields "[object Object]", which splits into one bogus entry
  // and reports every tree clean.
  return String(result.stdout ?? '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(entry => normalizePath(entry))
}

export async function main(): Promise<number> {
  const files = checkSourcePaths()
  const findings: BurnDownFinding[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    let source = ''
    try {
      source = readFileSync(path.join(REPO_ROOT, file), 'utf8')
    } catch {
      continue
    }
    findings.push(...findBurnDownDeclarations(source, file))
  }
  if (findings.length > 0) {
    logger.error(
      `[no-burn-down-lists] ${String(findings.length)} burn-down list(s) still tracked.`,
    )
    for (let i = 0, { length } = findings; i < length; i += 1) {
      const finding = findings[i]!
      logger.error(`  ${finding.file}:${finding.line} ${finding.name}`)
    }
    logger.error(
      'Wanted: no deferral backlog in the tree. Fix the listed violations, then delete the list AND the code that reads it.',
    )
    return 1
  }
  logger.log('[no-burn-down-lists] no burn-down lists tracked.')
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'check that no check ships a burn-down list deferring its own violations',
  help: `Usage: node scripts/vowen/check/no-burn-down-lists.mts

A burn-down list defers a rule's backlog into a constant. Finish the migration
and delete the list; a rule that cannot land clean is a rule to narrow, or to
hold until its violations are fixed.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
