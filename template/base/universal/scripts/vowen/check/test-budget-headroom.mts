import { readFileSync } from 'node:fs'
import process from 'node:process'
import { parseArgs } from 'node:util'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { parseDuration } from '../test/budget/balance/options.mts'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { assessTestBudgetHeadroom } from '../test/budget/headroom.mts'
import type { TestBudgetHeadroomAssessment } from '../test/budget/headroom.mts'

const logger = getDefaultLogger()

export function parseTestBudgetHeadroomArgs(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      budget: { type: 'string' },
      json: { type: 'boolean', default: false },
      report: { type: 'string', short: 'r' },
    },
  })
  const budgetMs = parseDuration(values.budget, '--budget')
  if (!values.report || !Number.isFinite(budgetMs) || budgetMs <= 0) {
    throw new Error('Provide --report and a positive --budget duration.')
  }
  return {
    __proto__: null,
    budgetMs,
    json: values.json,
    report: values.report,
  }
}

export function formatTestBudgetHeadroom(
  result: TestBudgetHeadroomAssessment,
): string {
  const lines = [
    `test-budget-headroom: ${result.status}`,
    `Command wall time: ${JSON.stringify(result.command)}. Budget: ${result.budgetMs}ms.`,
  ]
  const stats = result.statistics
  if (stats) {
    lines.push(
      `Runs: ${stats.sampleCount}. Mean: ${stats.meanMs.toFixed(2)}ms. Sample SD: ${stats.sampleStandardDeviationMs.toFixed(2)}ms. Maximum: ${stats.observedMaxMs.toFixed(2)}ms.`,
      `Conservative one-sided 95% next-run bound: ${stats.predictionUpperMs.toFixed(2)}ms. Budget minus bound: ${stats.marginMs.toFixed(2)}ms. Critical value: ${stats.conservativeCriticalValue}.`,
    )
    if (stats.observedMaxMs >= result.budgetMs) {
      lines.push('An observed run reached or exceeded this budget.')
    }
  }
  lines.push(...result.issues, ...result.assumptions)
  return lines.join('\n')
}

export function main(options: { args?: string[] | undefined } = {}): number {
  const args = options.args ?? process.argv.slice(2)
  try {
    const parsedOptions = parseTestBudgetHeadroomArgs(args)
    const report: unknown = JSON.parse(
      readFileSync(parsedOptions.report, 'utf8'),
    )
    const result = assessTestBudgetHeadroom(report, parsedOptions.budgetMs)
    logger.log(
      parsedOptions.json
        ? stringifyWithFormatting(
            { ...result },
            getDefaultFormatting(),
          ).trimEnd()
        : formatTestBudgetHeadroom(result),
    )
    return result.exitCode
  } catch (error) {
    logger.error(
      `test-budget-headroom: insufficient-evidence. ${errorMessage(error)}`,
    )
    return 2
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'estimates test budget headroom from complete comparable unprofiled command runs',
  help: `Usage: pnpm run check:test-budget-headroom --report <report.json> --budget <duration> [--json]

--report, -r <path>  Profiling helper report.json, not a Vitest results file.
--budget <duration>  Command wall-time budget with u/us, ms, s, m, or h units.
--json              Structured assessment instead of a human summary.
Example: pnpm run check:test-budget-headroom -r /tmp/report.json --budget 10s

Requires at least ten successful unprofiled runs with unchanged complete source identity.
The budget applies to the whole supplied command, including launcher, build, and reporting.
This diagnostic cannot certify a narrower lane gate. Independence, approximate normality,
stable cache policy, machine, and load remain assumptions rather than verified properties.
Exit 0: estimated headroom. Exit 1: measured risk. Exit 2: insufficient evidence.
No test command, timeout, lane, or coverage threshold is changed.`,
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
