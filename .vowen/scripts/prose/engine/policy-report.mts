import { VOWEN_WRITING_POLICY } from '../policy/util.mts'
import { validateWritingPolicy } from '../policy/validate.mts'
import { serializeProseJson } from './json.mts'

export interface ProsePolicyReport {
  readonly findings: ReturnType<typeof validateWritingPolicy>
  readonly policy: typeof VOWEN_WRITING_POLICY
}

export function createProsePolicyReport(): ProsePolicyReport {
  return Object.freeze({
    findings: validateWritingPolicy(VOWEN_WRITING_POLICY),
    policy: VOWEN_WRITING_POLICY,
  })
}

export function serializeProsePolicyReport(report: ProsePolicyReport): string {
  return `${serializeProseJson(report)}\n`
}
