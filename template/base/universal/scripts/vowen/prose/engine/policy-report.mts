import { KEEL_WRITING_POLICY } from '../policy/util.mts'
import { validateWritingPolicy } from '../policy/validate.mts'
import { serializeProseJson } from './json.mts'

export interface ProsePolicyReport {
  readonly findings: ReturnType<typeof validateWritingPolicy>
  readonly policy: typeof KEEL_WRITING_POLICY
}

export function createProsePolicyReport(): ProsePolicyReport {
  return Object.freeze({
    findings: validateWritingPolicy(KEEL_WRITING_POLICY),
    policy: KEEL_WRITING_POLICY,
  })
}

export function serializeProsePolicyReport(report: ProsePolicyReport): string {
  return `${serializeProseJson(report)}\n`
}
