#!/usr/bin/env node
import { debugNs } from '@fleet/lib-stable/debug/output'
import { sharedGithubWorkflowsPath } from '../paths/util.mts'
/*
 * @file Path-hygiene gate. Mantra: 1 path, 1 reference. A path is constructed
 *   exactly once; everywhere else references the constructed value. Whole-repo
 *   scan complementing the per-edit `.claude/hooks/path-guard` hook. The hook
 *   stops new violations from landing; this gate finds the existing ones and
 *   blocks merges that introduce more. Helper modules under check/paths/:
 *
 *   - exempt.mts — file-path patterns the gate skips
 *   - walk.mts — recursive file walker with SKIP_DIRS
 *   - allowlist.mts — keel.json `pathsAllowlist` loader + matcher
 *   - scan-code.mts — Rule A + B (.mts / .cts)
 *   - scan-workflow.mts — Rules C, D, H (.github/workflows/*.yml)
 *   - scan-script.mts — Rules G, H (Makefile / Dockerfile / shell)
 *   - cache-ownership.mts — Rule H, repository cache ownership
 *   - rules.mts — Rule F, cross-file shape repetition
 *   - state.mts — shared findings array + push/get helpers
 *   - types.mts — Finding + AllowlistEntry interfaces Rules enforced (full prose
 *     lives in each scanner module): A — Multi-stage path constructed inline. B
 *     — Cross-package path traversal into a sibling's build output. C —
 *     Hand-built workflow path outside a "Compute paths" step. D —
 *     Comment-encoded fully-qualified path. F — Same path shape constructed in
 *     2+ files. G — Hand-built paths in Makefiles, Dockerfiles, shell scripts.
 *     H — Repository cache entries without a keel or repo owner.
 *     Allowlist: `pathsAllowlist` in `.config/repo/keel.json`. Each
 *     entry needs a `reason` so the list stays audit-able. Patterns are
 *     deliberately narrow — entries should be specific, not blanket. Usage:
 *     node scripts/vowen/check/paths-are-canonical.mts # default: report + fail node
 *     scripts/vowen/check/paths-are-canonical.mts --explain # long-form explanation node
 *     scripts/vowen/check/paths-are-canonical.mts --json # machine-readable node
 *     scripts/vowen/check/paths-are-canonical.mts --quiet # silent on clean Exit codes: 0 —
 *     clean, no findings, or every finding is allowlisted, 1 — findings present
 *     2 — gate itself crashed
 */

import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import {
  isAllowlisted,
  loadAllowlist,
  snippetHash,
} from './paths/allowlist.mts'
import { isExempt } from './paths/exempt.mts'
import { checkRuleF } from './paths/rules.mts'
import { scanCodeFile } from './paths/scan-code.mts'
import { scanScriptFile } from './paths/scan-script.mts'
import { scanWorkflowFile } from './paths/scan-workflow.mts'
import { getFindings } from './paths/state.mts'
import { walk } from './paths/walk.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { Finding } from './paths/types.mts'

// Plain stderr/stdout output — no @fleet/lib-stable dependency so
// the gate is self-contained and works in keel-lib itself (which
// would otherwise import itself). Exported so the unit suite can drive each
// output arm directly.
export const logger = {
  // oxlint-disable-next-line keel/no-direct-stream-write -- local logger
  error: (msg: string) => process.stderr.write(msg + '\n'),
  // oxlint-disable-next-line keel/no-direct-stream-write -- local logger
  log: (msg: string) => process.stdout.write(msg + '\n'),
  // oxlint-disable-next-line keel/no-direct-stream-write -- local logger
  step: (msg: string) => process.stdout.write(`→ ${msg}\n`),
  // oxlint-disable-next-line keel/no-direct-stream-write -- local logger
  substep: (msg: string) => process.stdout.write(`  ${msg}\n`),
  // Can't import lib's logger because this gate runs in keel-lib itself.
  // oxlint-disable-next-line keel/no-direct-stream-write, keel/no-status-emoji -- local logger
  success: (msg: string) => process.stdout.write(`✔ ${msg}\n`),
}

const args = parseArgs({
  options: {
    explain: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    quiet: { type: 'boolean', default: false },
    'show-hashes': { type: 'boolean', default: false },
  },
  strict: false,
})

const ALLOWLIST = loadAllowlist(REPO_ROOT)

/**
 * Run every scanner over the repo, then promote cross-file Rule-A repeats to
 * Rule F. Findings accumulate in the shared state module.
 */
export function collectPathFindings(): void {
  // Scan code files (Rule A + B).
  for (const rel of walk(
    REPO_ROOT,
    REPO_ROOT,
    p => p.endsWith('.mts') || p.endsWith('.cts'),
  )) {
    if (isExempt(rel)) {
      continue
    }
    scanCodeFile(REPO_ROOT, rel)
  }
  // Scan workflows (Rule C + D).
  const workflowDir = sharedGithubWorkflowsPath(REPO_ROOT)
  if (existsSync(workflowDir)) {
    for (const rel of walk(REPO_ROOT, workflowDir, p => p.endsWith('.yml'))) {
      if (isExempt(rel)) {
        continue
      }
      scanWorkflowFile(REPO_ROOT, rel)
    }
  }
  // Scan scripts/Makefiles/Dockerfiles, Rule G.
  for (const rel of walk(REPO_ROOT, REPO_ROOT, p => {
    const base = path.basename(p)
    return (
      base === 'Makefile' ||
      base.endsWith('.mk') ||
      base.endsWith('.Dockerfile') ||
      base === 'Dockerfile' ||
      base.endsWith('.glibc') ||
      base.endsWith('.musl') ||
      (base.endsWith('.sh') && !p.includes('test/'))
    )
  })) {
    if (isExempt(rel)) {
      continue
    }
    scanScriptFile(REPO_ROOT, rel)
  }
  // Promote cross-file Rule-A repeats to Rule F.
  checkRuleF()
}

/**
 * Render the verdict for a completed scan and return the process exit code.
 * `findings` is every finding; `blocking` is the subset the allowlist did not
 * excuse.
 */
export function reportPathFindings(
  findings: readonly Finding[],
  blocking: readonly Finding[],
): number {
  if (args.values.json) {
    // JSON reports must reach stdout without logger prefixes or filtering.
    // oxlint-disable-next-line keel/no-direct-stream-write -- JSON output
    process.stdout.write(
      stringifyWithFormatting(
        { findings: blocking, allowlisted: findings.length - blocking.length },
        getDefaultFormatting(),
      ),
    )
    return blocking.length === 0 ? 0 : 1
  }

  if (blocking.length === 0) {
    if (!args.values.quiet) {
      debugNs('keel:check', 'Path-hygiene check passed (1 path, 1 reference)')
      if (findings.length > 0) {
        logger.substep(`${findings.length} finding(s) allowlisted`)
      }
    }
    return 0
  }

  logger.error(`Path-hygiene check FAILED — ${blocking.length} finding(s)`)
  logger.log('')
  logger.log('Mantra: 1 path, 1 reference')
  logger.log('')
  for (let i = 0, { length } = blocking; i < length; i += 1) {
    const f = blocking[i]!
    logger.log(`  [${f.rule}] ${f.file}:${f.line}`)
    logger.log(`      ${f.snippet}`)
    logger.log(`      → ${f.message}`)
    if (args.values['show-hashes']) {
      logger.log(`      snippet_hash: ${snippetHash(f.snippet)}`)
    }
    if (args.values.explain) {
      logger.log(`      Fix: ${f.fix}`)
    }
    logger.log('')
  }
  if (!args.values.explain) {
    logger.log('Run with --explain to see fix suggestions per finding.')
    logger.log(
      'Add intentional exceptions to `pathsAllowlist` in .config/repo/keel.json with a `reason` field.',
    )
    logger.log(
      'Run with --show-hashes to print the snippet_hash for each finding (drift-resistant allowlisting).',
    )
  }
  return 1
}

export const main = (): number => {
  collectPathFindings()
  const findings = getFindings()
  // Filter against allowlist.
  const blocking = findings.filter(f => !isAllowlisted(f, ALLOWLIST))
  return reportPathFindings(findings, blocking)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks path hygiene — every path is constructed exactly once and referenced everywhere else',
  help: `Usage: node scripts/vowen/check/paths-are-canonical.mts [flags]

  --explain      long-form fix suggestion per finding
  --json         machine-readable findings
  --quiet        silent on clean
  --show-hashes  print each finding's snippet hash (for allowlist entries)`,
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
