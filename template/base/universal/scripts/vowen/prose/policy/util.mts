import { WRITING_POLICY_RULES } from './rules/index.mts'
import { WRITING_POLICY_SOURCES } from './sources.mts'

import type { WritingPolicy, WritingPolicyRule } from './types.mts'

export const KEEL_WRITING_POLICY_VERSION = '1.0.0'

export const KEEL_WRITING_POLICY = Object.freeze({
  id: 'keel-writing-policy',
  name: 'Keel writing policy',
  version: KEEL_WRITING_POLICY_VERSION,
  rules: WRITING_POLICY_RULES,
  sources: WRITING_POLICY_SOURCES,
} satisfies WritingPolicy)

const RULE_BY_ID = new Map(
  KEEL_WRITING_POLICY.rules.map(rule => [rule.id, rule] as const),
)

export function writingPolicyRuleById(
  id: string,
): WritingPolicyRule | undefined {
  return RULE_BY_ID.get(id)
}
