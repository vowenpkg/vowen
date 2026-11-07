/**
 * @file Every keel subagent definition must point at the repo's rules. A
 *   subagent runs with its own context: it does NOT inherit the main
 *   session's memory of CLAUDE.md, so an agent definition that never names
 *   the rules produces an actor who learns them one tool-refusal at a time —
 *   or writes something the hooks do not happen to guard.
 *   The keel hooks DO bind subagents (they fire at the tool layer, on every
 *   tool call, whoever makes it), so this is not about enforcement — it is
 *   about an agent knowing the rule before it spends a turn getting blocked
 *   by it. `pr-feedback.md` was the one definition missing the citation
 *   (2026-08-01), and it is the broadest-privileged agent in the keel: it
 *   commits, pushes, and comments as the operator.
 *   The check is deliberately shallow — it asserts a CITATION exists, not
 *   what it says. A definition that names CLAUDE.md has an author who
 *   thought about the rules; policing the wording would be a style gate
 *   pretending to be a correctness one.
 *   Usage: node scripts/vowen/check/agents-have-rule-citations.mts [--quiet]
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { REPO_ROOT } from '../paths.mts'
import {
  TECH_DEBT_VIOLATION_LIMIT,
  techDebtDisposition,
} from '../constants/tech-debt.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// The citation any of these satisfies: the rules file itself, or the docs
// tree it links. An agent that names either has been pointed at the rules.
const CITATIONS = ['AGENTS.md', 'docs/vowen/agents.md/']

/**
 * The agent definitions that cite no rules source. Pure over the (name,
 * body) pairs so the scan is testable without a filesystem.
 */
export function agentsMissingCitation(
  defs: ReadonlyArray<{ body: string; name: string }>,
): string[] {
  const missing: string[] = []
  for (let i = 0, { length } = defs; i < length; i += 1) {
    const def = defs[i]!
    if (!CITATIONS.some(c => def.body.includes(c))) {
      missing.push(def.name)
    }
  }
  return missing
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const agentsDir = path.join(REPO_ROOT, '.claude/agents/vowen')
  if (!existsSync(agentsDir)) {
    if (!quiet) {
      logger.log('agents-have-rule-citations: no keel agents here.')
    }
    return
  }
  const defs = readdirSync(agentsDir)
    .filter(f => f.endsWith('.md'))
    .map(f => ({
      __proto__: null,
      body: readFileSync(path.join(agentsDir, f), 'utf8'),
      name: f,
    }))
  const missing = agentsMissingCitation(defs)
  if (missing.length === 0) {
    if (!quiet) {
      debugNs(
        'keel:check',
        `all ${defs.length} keel agent definition(s) cite the rules.`,
      )
    }
    return
  }
  const disposition = techDebtDisposition(missing.length)
  const report = [
    `${missing.length} keel agent definition(s) cite no rules source (limit ${TECH_DEBT_VIOLATION_LIMIT}):`,
    ...missing.map(m => `  - .claude/agents/vowen/${m}`),
    `  Fix: name ${CITATIONS[0]} (or the ${CITATIONS[1]} docs it links) in the`,
    "  definition's prose, alongside what the agent is for.",
  ].join('\n')
  if (disposition === 'warning') {
    logger.warn(report)
    return
  }
  logger.fail(report)
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    "checks that every keel subagent definition cites the repo's rules",
  help: `Usage: node scripts/vowen/check/agents-have-rule-citations.mts [--quiet]

  --quiet  suppress the success line`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
