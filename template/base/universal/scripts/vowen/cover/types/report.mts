import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { writeCoverageAggregateReport } from '../aggregate-report.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import type { AggregateCoverage } from '../../util/coverage-merge.mts'

const logger = getDefaultLogger()

export interface TypeCoverageResult {
  exitCode: number
  stdout: string
  stderr: string
}

function parseTypeCoverageMeasurement(output: string) {
  // Captures typed identifiers, total identifiers, and the percentage from `(typed / total) percent%`.
  const match = /\((\d+)\s*\/\s*(\d+)\)\s*(\d+(?:\.\d+)?)%/.exec(
    normalizePath(output),
  )
  if (!match) {
    return undefined
  }
  const covered = Number(match[1])
  const total = Number(match[2])
  const percent = Number(match[3])
  const valid =
    Number.isSafeInteger(covered) &&
    Number.isSafeInteger(total) &&
    covered <= total &&
    Number.isFinite(percent) &&
    percent >= 0 &&
    percent <= 100
  return valid ? { covered, total, percent } : undefined
}

export function recordTypeCoverageResult(config: {
  result: TypeCoverageResult
  reportDir: string
  aggregate?: AggregateCoverage | undefined
}): { exitCode: number; percent: number | undefined } {
  const { result, reportDir } = config
  const output = `${result.stdout}\n${result.stderr}`.trim()
  const measurement = parseTypeCoverageMeasurement(output)
  const valid = measurement !== undefined
  const percent = measurement?.percent
  const exitCode = result.exitCode || (valid ? 0 : 1)
  mkdirSync(reportDir, { recursive: true })
  const reportPath = path.join(reportDir, 'type-coverage.json')
  writeFileSync(
    reportPath,
    JSON.stringify({
      status: exitCode === 0 ? 'passed' : 'failed',
      engine: 'typescript-7-native',
      strict: false,
      exitCode,
      ...measurement,
      output,
    }),
  )
  if (config.aggregate) {
    writeCoverageAggregateReport(reportDir, {
      execution: config.aggregate,
      types: {
        status: exitCode === 0 ? 'passed' : 'failed',
        engine: 'typescript-7-native',
        strict: false,
        exitCode,
        ...measurement,
      },
    })
  }
  if (exitCode !== 0) {
    logger.error(
      `Type coverage failed. Where: ${reportPath}. ` +
        `Saw: exit ${result.exitCode}, ${valid ? 'valid' : 'missing or invalid'} measurement; wanted: exit 0 and a valid percentage. ` +
        `Fix: resolve the type coverage diagnostic and rerun coverage.\n${output}`,
    )
  }
  return { exitCode, percent }
}
