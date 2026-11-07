import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import type { AggregateCoverage } from '../util/coverage-merge.mts'
import type { LaneCoverageTotals } from './line-totals.mts'

export interface CoverageAggregateSections {
  execution?: AggregateCoverage | undefined
  cumulativeCoverage?: LaneCoverageTotals | undefined
  types?:
    | {
        status: string
        engine: string
        strict: boolean
        exitCode: number
        covered?: number | undefined
        total?: number | undefined
        percent?: number | undefined
      }
    | undefined
}

export function writeCoverageAggregateReport(
  reportDir: string,
  sections: CoverageAggregateSections,
  { merge = false }: { merge?: boolean | undefined } = {},
): void {
  const reportPath = path.join(reportDir, 'coverage-aggregate.json')
  let previous: unknown
  if (merge && existsSync(reportPath)) {
    previous = JSON.parse(readFileSync(reportPath, 'utf8'))
    if (!isPlainObject(previous)) {
      throw new Error(
        'Coverage aggregate artifact is malformed. Rerun complete coverage before publishing cumulative counts.',
      )
    }
  }
  mkdirSync(reportDir, { recursive: true })
  writeThroughMirrorLock(
    reportPath,
    JSON.stringify({
      ...(isPlainObject(previous) ? previous : {}),
      ...sections,
    }),
  )
}
