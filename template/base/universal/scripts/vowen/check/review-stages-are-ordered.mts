#!/usr/bin/env node
/**
 * @file Checks the declared stage order for the consolidated review workflow.
 */
import { getScriptLogger } from '../process/script-output.mts'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { joinAnd } from '@fleet/lib-stable/arrays/join'

import { REVIEW_PIPELINE_STAGES } from '../ai/review/run.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()
const EXPECTED_STAGES = ['jev', 'finder', 'verifier', 'rebuttal']

export function reviewStageViolations(stages: readonly string[]): string[] {
  return EXPECTED_STAGES.filter((stage, index) => stages[index] !== stage)
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const stages = REVIEW_PIPELINE_STAGES
  const violations = reviewStageViolations(stages)
  if (violations.length === 0) {
    if (!quiet) {
      debugNs(
        'keel:check',
        'JEV, finder, verifier, and rebuttal stages are ordered.',
      )
    }
    process.exitCode = 0
    return
  }
  logger.error(
    [
      `review-stages-are-ordered: required stages are out of order or missing: ${joinAnd(violations)}.`,
      `  stages seen: ${stages.join(' → ')}`,
      '  fix: preserve JEV → finder → verifier → rebuttal order in REVIEW_PIPELINE_STAGES.',
    ].join('\n'),
  )
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe: 'check review gate, finder, verifier, and rebuttal stage order',
  help: 'Usage: node scripts/vowen/check/review-stages-are-ordered.mts [--quiet]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
