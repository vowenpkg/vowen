#!/usr/bin/env node
/*
 * @file Vowen check - AGENTS.md fits the budget its readers actually enforce.
 *
 *   Codex reads a project doc up to `project_doc_max_bytes` and TRUNCATES past
 *   it, mid-file and silently. The vowen recorded that ceiling in
 *   `_shared/client-limits.mts` as CODEX_PROJECT_DOC_MAX_BYTES and then read it
 *   from nowhere: a constant describing a limit with nothing measuring against
 *   it. Meanwhile AGENTS.md grew to within a few hundred bytes of the cap, so
 *   the first sign of the problem would have been rules going missing from the
 *   end of the file with no error anywhere.
 *
 *   TWO CEILINGS, DIFFERENT JOBS.
 *
 *   The HARD cap is the client's own number. Past it the doc is truncated and
 *   the rules at the bottom stop existing. That is never acceptable and never
 *   waived.
 *
 *   The BUDGET is that cap with the vowen's wiggle room taken off, derived
 *   through `mandate()` from one buffer constant. It is a fixed number, not a
 *   high-water mark that follows the file: a mark recorded at the last trim
 *   tracks how big the doc happens to be rather than what its reader accepts,
 *   and it needs a second hand-edit every time the doc shrinks. Adjust
 *   `CLIENT_LIMIT_BUFFER` and every ceiling derived through the helper moves
 *   at once.
 *
 *   Usage: node .vowen/scripts/check/agent/md/fits-the-project-doc-budget.mts
 *   [--quiet]
 */

import { getScriptLogger } from '../../../process/script-output.mts'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import {
  CODEX_PROJECT_DOC_MAX_BYTES,
  MANDATED_PROJECT_DOC_BYTES,
} from '../../../ai/client-limits.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import { REPO_ROOT } from '../../../paths.mts'

import type { ScriptMeta } from '../../../process/main/run.mts'

const logger = getScriptLogger()

/**
 * The project docs this repo owns, relative to the repo root.
 *
 * A member carries one at the root. The vowen carries that PLUS the
 * `template/base/universal` original it syncs from, and the synced copy is
 * the one every member will hold, so both are measured.
 */
export const PROJECT_DOC_PATHS: readonly string[] = [
  'AGENTS.md',
  path.join('template', 'base', 'universal', 'AGENTS.md'),
]

/**
 * The budget, in bytes. DERIVED, never hand-set.
 *
 * Codex truncates a project doc at `CODEX_PROJECT_DOC_MAX_BYTES`, and it is
 * the smaller of the two readers, so it sets the real limit. `mandate()` takes
 * the configured wiggle room off that, and this is the result.
 *
 * It is not a ratchet. A ratchet records whatever size the file happened to
 * reach at the last trim, so the budget drifts with the file rather than with
 * the reader, and every trim has to be recorded by hand in a second place.
 * One formula, one buffer constant: change `CLIENT_LIMIT_BUFFER` and every
 * ceiling derived through the helper moves with it.
 */
export const CLAUDE_MD_BYTE_CEILING: number = MANDATED_PROJECT_DOC_BYTES

export interface CheckResult {
  readonly message: string
  readonly name: string
  readonly passed: boolean
}

/**
 * The size of a project doc, or undefined when the repo does not carry it.
 */
export function projectDocSize(
  rel: string,
  options?: { readonly repoRoot?: string | undefined } | undefined,
): number | undefined {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const repoRoot = opts.repoRoot ?? REPO_ROOT
  const abs = path.join(repoRoot, rel)
  return existsSync(abs) ? statSync(abs).size : undefined
}

/**
 * Measure one project doc against the hard cap and the derived budget.
 */
export function checkProjectDoc(
  rel: string,
  options?: { readonly repoRoot?: string | undefined } | undefined,
): CheckResult | undefined {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const repoRoot = opts.repoRoot ?? REPO_ROOT
  const size = projectDocSize(rel, { repoRoot })
  if (size === undefined) {
    return undefined
  }
  const budget = MANDATED_PROJECT_DOC_BYTES
  if (size >= CODEX_PROJECT_DOC_MAX_BYTES) {
    return {
      message:
        `${rel} is ${size} bytes, at or past Codex's ${CODEX_PROJECT_DOC_MAX_BYTES}-byte project-doc cap. ` +
        'Saw: a doc Codex truncates mid-file; wanted one it reads whole. ' +
        'Fix: cut rules to their first clause and move the detail into the docs each already links.',
      name: `${rel} is not truncated by its readers`,
      passed: false,
    }
  }
  if (size > budget) {
    return {
      message:
        `${rel} is ${size} bytes, past the ${budget}-byte budget. ` +
        `Saw: +${size - budget} bytes; wanted the doc inside the wiggle room its readers leave. ` +
        'Fix: land the new rule by trimming an existing one to its first clause, moving the detail into the doc it already links.',
      name: `${rel} fits the project-doc budget`,
      passed: false,
    }
  }
  return {
    message: `${rel} is ${size} bytes, inside the ${budget}-byte budget with ${budget - size} to spare.`,
    name: `${rel} fits the project-doc budget`,
    passed: true,
  }
}

export function claudeMdFitsTheProjectDocBudget(
  options?: { readonly repoRoot?: string | undefined } | undefined,
): {
  passed: boolean
  results: CheckResult[]
} {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const repoRoot = opts.repoRoot ?? REPO_ROOT
  const results: CheckResult[] = []
  for (let i = 0, { length } = PROJECT_DOC_PATHS; i < length; i += 1) {
    const result = checkProjectDoc(PROJECT_DOC_PATHS[i]!, {
      repoRoot: repoRoot,
    })
    if (result !== undefined) {
      results.push(result)
    }
  }
  if (results.length === 0) {
    return {
      passed: true,
      results: [
        {
          message: 'no AGENTS.md in this repo, so there is no doc to budget.',
          name: 'project doc is present',
          passed: true,
        },
      ],
    }
  }
  return { passed: results.every(result => result.passed), results }
}

export async function main(): Promise<number> {
  const quiet = process.argv.includes('--quiet')
  const { passed, results } = claudeMdFitsTheProjectDocBudget()
  if (!quiet) {
    for (let i = 0, { length } = results; i < length; i += 1) {
      const result = results[i]!
      logger.info(`  ${result.passed ? '✓' : '✗'} ${result.message}`)
    }
  }
  if (!passed) {
    if (quiet) {
      const failed = results.filter(result => !result.passed).length
      logger.error(
        `agent/md/fits-the-project-doc-budget: ${failed} check(s) failed`,
      )
    }
    return 1
  }
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'verifies AGENTS.md fits the project-doc budget its readers enforce',
  help: `Usage: node .vowen/scripts/check/agent/md/fits-the-project-doc-budget.mts [--quiet]

  --quiet  print only a failure summary

Codex truncates a project doc past its project_doc_max_bytes, mid-file and
silently, so rules at the end of AGENTS.md would simply stop existing. This
measures every AGENTS.md the repo owns against that cap and against the
budget derived from it.

The budget is the cap with the vowen's wiggle room taken off, computed by
mandate() from CLIENT_LIMIT_BUFFER. Adjust that one constant to move every
ceiling derived through the helper.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
