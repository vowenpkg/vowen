#!/usr/bin/env node
/**
 * @file Code-is-Law gate: flag any `AI_HANDLED_RULES` entry in
 *   `.vowen/scripts/ai-lint-fix/rule-guidance.mts` that is already covered by a
 *   deterministic Oxlint autofixer (`fixable: 'code' | 'whitespace'`) or an
 *   `ast-grep` `fix:` rule under `.config/ast-grep/rules/*.yml`, unless the
 *   rule explicitly documents its non-deterministic residue in
 *   `PARTIAL_AUTOFIX_RESIDUE` (and its Oxlint rule actually has report-only
 *   paths). Usage: node
 *   .vowen/scripts/check/ai-handled-rules-are-not-autofixable.mts [--quiet]
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  AI_HANDLED_RULES,
  PARTIAL_AUTOFIX_RESIDUE,
} from '../ai-lint-fix/rule-guidance.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { debugNs } from './debug.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// Known ast-grep rule id -> vowen oxlint rule id equivalences when the ids differ.
const AST_GREP_RULE_ALIASES: Readonly<Record<string, string>> = {
  __proto__: null,
  'prefer-node-protocol': 'vowen/prefer-node-builtin-imports',
} as unknown as Readonly<Record<string, string>>

export interface AutofixOverlapViolation {
  readonly reason: string
  readonly ruleId: string
}

/**
 * Parse `.config/ast-grep/rules/*.yml` and return the set of vowen rule ids
 * covered by an `ast-grep` rule carrying a deterministic `fix:` field.
 */
export function loadAstGrepFixableRules(
  repoRoot: string,
): ReadonlyMap<string, string> {
  const dir = path.join(repoRoot, '.config/ast-grep/rules')
  const out = new Map<string, string>()
  if (!existsSync(dir)) {
    return out
  }
  const files = readdirSync(dir)
    .filter(name => name.endsWith('.yml') || name.endsWith('.yaml'))
    .toSorted()
  for (let i = 0, { length } = files; i < length; i += 1) {
    const file = files[i]!
    const text = readFileSync(path.join(dir, file), 'utf8')
    const idMatch = /^id:\s*['"]?([a-z0-9-]+)['"]?\s*$/m.exec(text)
    const hasFix = /^fix:\s*\S/m.test(text)
    if (!idMatch || !hasFix) {
      continue
    }
    const id = idMatch[1]!
    const mapped = AST_GREP_RULE_ALIASES[id] ?? `vowen/${id}`
    out.set(mapped, `.config/ast-grep/rules/${file}`)
  }
  return out
}

/**
 * Inspect `.config/oxlint-plugin/vowen/<bare>/index.mts` to see if the Oxlint
 * rule declares `fixable: 'code'` or `fixable: 'whitespace'`.
 */
export function oxlintRuleIsFixable(repoRoot: string, ruleId: string): boolean {
  if (!ruleId.startsWith('vowen/')) {
    return false
  }
  const bare = ruleId.slice('vowen/'.length)
  const indexPath = path.join(
    repoRoot,
    '.config/oxlint-plugin/vowen',
    bare,
    'index.mts',
  )
  if (!existsSync(indexPath)) {
    return false
  }
  const source = readFileSync(indexPath, 'utf8')
  // Match a real object property line (`fixable: 'code'` / `'whitespace'`),
  // never a comment discussing why a rule is NOT fixable.
  return /^\s*fixable\s*:\s*['"](?:code|whitespace)['"]/m.test(source)
}

export function findAutofixOverlapViolations(
  repoRoot = REPO_ROOT,
  aiHandledRules: ReadonlySet<string> = AI_HANDLED_RULES,
  partialResidue: Readonly<Record<string, string>> = PARTIAL_AUTOFIX_RESIDUE,
): AutofixOverlapViolation[] {
  const violations: AutofixOverlapViolation[] = []
  const astGrepRules = loadAstGrepFixableRules(repoRoot)

  for (const ruleId of [...aiHandledRules].toSorted()) {
    const astGrepFile = astGrepRules.get(ruleId)
    if (astGrepFile) {
      violations.push({
        reason: `covered by deterministic ast-grep fix rule (${astGrepFile}) — remove from AI_HANDLED_RULES`,
        ruleId,
      })
      continue
    }
    if (oxlintRuleIsFixable(repoRoot, ruleId)) {
      const residueReason = partialResidue[ruleId]
      if (typeof residueReason !== 'string' || !residueReason.trim()) {
        violations.push({
          reason:
            'Oxlint rule already declares deterministic `fixable` — remove from AI_HANDLED_RULES or document its non-deterministic residue in PARTIAL_AUTOFIX_RESIDUE',
          ruleId,
        })
      }
    }
  }

  // Flag stale PARTIAL_AUTOFIX_RESIDUE entries whose rule is no longer in
  // AI_HANDLED_RULES or no longer fixable.
  for (const ruleId of Object.keys(partialResidue).toSorted()) {
    if (!aiHandledRules.has(ruleId)) {
      violations.push({
        reason:
          'listed in PARTIAL_AUTOFIX_RESIDUE but absent from AI_HANDLED_RULES — remove stale entry',
        ruleId,
      })
    } else if (!oxlintRuleIsFixable(repoRoot, ruleId)) {
      violations.push({
        reason:
          'listed in PARTIAL_AUTOFIX_RESIDUE but Oxlint rule does not declare `fixable` — remove stale entry',
        ruleId,
      })
    }
  }

  return violations
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const violations = findAutofixOverlapViolations(REPO_ROOT)
  if (violations.length > 0) {
    logger.error(
      `AI_HANDLED_RULES overlap with deterministic autofixers (${violations.length}):`,
    )
    for (let i = 0, { length } = violations; i < length; i += 1) {
      const v = violations[i]!
      logger.error(`  ${v.ruleId} — ${v.reason}`)
    }
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'vowen:check',
      'No AI_HANDLED_RULES entry duplicates a fully deterministic Oxlint or ast-grep autofixer.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'flags any AI_HANDLED_RULES entry already covered by a deterministic Oxlint autofixer or ast-grep fix rule',
  help: `Usage: node .vowen/scripts/check/ai-handled-rules-are-not-autofixable.mts [--quiet]`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
