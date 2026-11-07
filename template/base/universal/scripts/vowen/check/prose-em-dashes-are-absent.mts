#!/usr/bin/env node
/*
 * @file `check --all` gate: prose in tracked markdown carries NO em-dash. Not
 *   "no chains" — none at all. Every U+2014 in prose is a finding.
 *
 *   Why none. The dash-parenthetical shape reads as machine prose, and on an
 *   outbound GitHub surface (a PR body, an issue comment, a release note) even
 *   one is an agent tell. The earlier gate allowed a single dash and only
 *   failed a pair, which left every doc one edit away from a chain and left
 *   the tell itself legal. The owner's call: one is already too many.
 *
 *   This is the gate-time twin of the `em-dash` pattern in
 *   `.claude/hooks/vowen/anti-prose-guard/patterns.mts`. That hook catches a
 *   dash the moment an agent writes one; this catches a dash that reached the
 *   tree some other way, so the rule holds for a human edit and a cascaded
 *   file too.
 *
 *   ONE fix, and it is mechanical: replace the em-dash with a plain hyphen and
 *   leave the spacing alone, so ` — ` becomes ` - ` and `3—5` becomes `3-5`.
 *   `--fix` applies it, and it clears every finding the gate reports.
 *
 *   The detector, the caret renderer, and the fixer all live in
 *   `scripts/vowen/prose/em-dash.mts`. This file owns the walk and the verdict.
 *
 *   The corpus is clean: every file gates, and one em-dash fails the run.
 *
 *   Escape hatch: `<!-- prose-em-dash: allow -->` on the line, or
 *   `<!-- prose-em-dash: allow-file -->` anywhere in the file.
 *
 *   Scope: tracked `*.md`, minus fixtures dirs and generated CHANGELOGs, the
 *   same surface its aside sibling gates. Code fences, inline spans, and HTML
 *   comments are stripped before matching. An HTML comment carries a machine
 *   marker rather than prose, so a dash inside `<!-- enforcement: … -->` is
 *   not a finding, and neither is a `| — |` empty-value table cell. The code
 *   exemption is load-bearing: `.claude/hooks/vowen/_shared/verdict.mts`
 *   documents the verdict line the hooks actually emit, dash included, inside
 *   a code span, and rewriting it would change hook OUTPUT rather than prose.
 *
 *   Usage: node scripts/vowen/check/prose-em-dashes-are-absent.mts [--fix] [--quiet]
 */

import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { REPO_ROOT } from '../paths.mts'
import {
  reportSkippedMirrors,
  writeUnlessMirrored,
} from '../fs/cascaded-mirrors.mts'
import { isMainModule } from '../process/is-main-module.mts'
import {
  EM_DASH_ALLOW_LINE,
  EM_DASH_FIX,
  fixEmDashes,
  renderFinding,
  scanEmDashes,
} from '../prose/em-dash.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { collectMarkdownFiles } from './prose-parenthetical-asides-are-absent.mts'

const logger = getScriptLogger()

export interface EmDashScanResult {
  // Report blocks, already rendered, for every gating finding.
  readonly report: string[]
}

/**
 * Scan `files` for em-dashes, rendering a report block per finding.
 */
export function scanFilesForEmDashes(
  repoRoot: string,
  files: readonly string[],
): EmDashScanResult {
  const report: string[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const rel = files[i]!
    let content: string
    try {
      content = readFileSync(path.join(repoRoot, rel), 'utf8')
    } catch {
      continue
    }
    const findings = scanEmDashes(content)
    if (!findings.length) {
      continue
    }
    for (let j = 0, { length: flen } = findings; j < flen; j += 1) {
      report.push(...renderFinding(rel, findings[j]!))
    }
  }
  return { report }
}

/**
 * Every em-dash across the repo's tracked markdown. Empty report when clean.
 */
export function findEmDashes(repoRoot: string): EmDashScanResult {
  return scanFilesForEmDashes(repoRoot, collectMarkdownFiles(repoRoot))
}

function runFix(scope: readonly string[]): void {
  let files = 0
  let lines = 0
  const unwritable: string[] = []
  for (let i = 0, { length } = scope; i < length; i += 1) {
    const rel = scope[i]!
    const abs = path.join(REPO_ROOT, rel)
    let content: string
    try {
      content = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    const result = fixEmDashes(content)
    if (result.changed) {
      if (!writeUnlessMirrored(abs, result.content)) {
        unwritable.push(rel)
        continue
      }
      files += 1
      lines += result.changed
    }
  }
  logger.info(
    `[prose-em-dashes-are-absent] --fix hyphenated ${lines} line(s) across ${files} file(s).`,
  )
  reportSkippedMirrors('prose-em-dashes-are-absent', unwritable)
}

function reportFindings(report: readonly string[]): void {
  logger.fail('[prose-em-dashes-are-absent] markdown prose carries em-dashes:')
  for (let i = 0, { length } = report; i < length; i += 1) {
    logger.error(report[i]!)
  }
  logger.error(`  One em-dash is one too many. For each: ${EM_DASH_FIX}.`)
  logger.error('  Run with --fix to apply every one of them.')
  logger.error(`  Keep one intentional dash with '${EM_DASH_ALLOW_LINE}'.`)
}

export function main(): number {
  // Non-flag args scope the scan to explicit paths; otherwise the whole tracked
  // markdown tree gates.
  const paths = getScriptArgs().filter(a => !a.startsWith('-'))
  const scope = paths.length
    ? paths.toSorted()
    : collectMarkdownFiles(REPO_ROOT)
  if (process.argv.includes('--fix')) {
    runFix(scope)
  }
  const result = scanFilesForEmDashes(REPO_ROOT, scope)
  if (result.report.length) {
    reportFindings(result.report)
    process.exitCode = 1
    return 1
  }
  if (!process.argv.includes('--quiet')) {
    debugNs(
      'keel:check',
      '[prose-em-dashes-are-absent] markdown prose is em-dash free.',
    )
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'check that markdown prose carries no em-dash at all',
  help: `Usage: node scripts/vowen/check/prose-em-dashes-are-absent.mts [paths...] [flags]
  [paths...]   scope the scan to these files (default: the tracked markdown tree)
  --fix        swap every prose em-dash for a plain hyphen in place
  --quiet      suppress the success line`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
