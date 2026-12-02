import { existsSync, readFileSync, statSync } from 'node:fs'

import { isLockstepAdapterResult } from './schema.mts'
import {
  lockstepVerificationIsCurrent,
  lockstepVerificationReportPath,
} from '../candidate/verify.mts'
import type { LockstepVerificationReport } from '../candidate/verify.mts'
import type { VersionPinRow } from '../schema.mts'

export function assertLockstepVerification(
  root: string,
  row: VersionPinRow,
  baselineSha: string | undefined,
  candidateSha: string,
): void {
  if (!row.verification) {
    return
  }
  try {
    const filename = lockstepVerificationReportPath(root, row.id)
    if (existsSync(`${filename}.lock`)) {
      throw new Error('Verification is still running')
    }
    if (statSync(filename).size > 8 * 1024 * 1024) {
      throw new Error('Oversized verification report')
    }
    const bytes = readFileSync(filename)
    const report = JSON.parse(
      bytes.toString('utf8'),
    ) as LockstepVerificationReport
    if (
      !report ||
      report.plan?.id !== row.id ||
      report.plan.baselineSha !== baselineSha ||
      report.plan.policy !== row.upgrade_policy ||
      !isLockstepAdapterResult(report.result) ||
      !lockstepVerificationIsCurrent(
        root,
        report,
        row.verification,
        candidateSha,
      )
    ) {
      throw new Error('Stale or unsuccessful verification report')
    }
  } catch (cause) {
    throw new Error(
      `Cannot accept lockstep candidate. Where: ${row.id}. Wanted a passing verification report for unchanged inputs. Fix: run lockstep --id ${row.id} --verify and resolve failed or unknown results.`,
      { cause },
    )
  }
}
