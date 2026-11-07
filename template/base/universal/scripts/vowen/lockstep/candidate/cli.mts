import process from 'node:process'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '@fleet/lib-stable/json/format'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { planLockstepCandidate } from './plan.mts'
import { verifyLockstepCandidate } from './verify.mts'
import { summarizeLockstepVerification } from './assist.mts'
import type { LockstepCandidatePlan } from './plan.mts'
import type { LockstepVerificationReport } from './verify.mts'
import type { Row } from '../schema.mts'
import type { Manifest } from '../types.mts'
import type { LockstepSelection } from '../selection.mts'

const logger = getDefaultLogger()

export async function runLockstepCandidateFlow(
  root: string,
  rows: ReadonlyArray<{ row: Row }>,
  manifest: Manifest,
  selection: LockstepSelection,
  config: { json: boolean },
): Promise<void> {
  const plans: LockstepCandidatePlan[] = []
  const reports: LockstepVerificationReport[] = []
  const errors: Array<{ id: string; message: string }> = []
  for (const { row } of rows) {
    if (row.kind !== 'version-pin') {
      continue
    }
    try {
      const plan = planLockstepCandidate(root, row, manifest, {
        offline: selection.offline,
      })
      plans.push(plan)
      if (selection.mode === 'verify') {
        if (!row.verification) {
          errors.push({
            id: row.id,
            message:
              'Candidate behavior is unknown: this row has no verification adapter.',
          })
        } else {
          reports.push(
            await verifyLockstepCandidate(root, plan, row.verification),
          )
        }
      }
    } catch (error) {
      errors.push({ id: row.id, message: errorMessage(error) })
    }
  }
  if (plans.length === 0 && errors.length === 0) {
    errors.push({
      id: selection.id ?? '',
      message: 'Selection contains no version-pin rows.',
    })
  }
  const assistance =
    selection.mode === 'verify'
      ? await summarizeLockstepVerification(root, reports)
      : undefined
  emitLockstepCandidateResults({
    plans,
    reports,
    errors,
    assistance,
    json: config.json,
  })
  process.exitCode =
    errors.length > 0
      ? 1
      : reports.some(report => report.status !== 'passed') ||
          plans.some(
            plan =>
              !plan.eligible ||
              (selection.mode === 'plan' &&
                plan.baselineSha !== plan.candidateSha),
          )
        ? 2
        : 0
}

export function emitLockstepCandidateResults(config: {
  plans: LockstepCandidatePlan[]
  reports: LockstepVerificationReport[]
  errors: Array<{ id: string; message: string }>
  assistance: unknown
  json: boolean
}): void {
  const { plans, reports, errors, assistance, json } = config
  const result = { plans, reports, errors, assistance }
  if (json) {
    logger.write(stringifyWithFormatting(result, getDefaultFormatting()))
  } else {
    for (let i = 0, { length } = plans; i < length; i += 1) {
      const plan = plans[i]!
      logger.log(
        `${plan.id}: ${plan.candidateTag} ${plan.candidateSha} (${plan.eligible ? 'eligible' : 'blocked'})`,
      )
    }
    for (let i = 0, { length } = reports; i < length; i += 1) {
      const report = reports[i]!
      logger.log(`${report.plan.id}: verification ${report.status}`)
    }
    for (let i = 0, { length } = errors; i < length; i += 1) {
      const error = errors[i]!
      logger.error(`${error.id}: ${error.message}`)
    }
  }
}
